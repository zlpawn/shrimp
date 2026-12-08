import { exportCookies, visitForCookies } from "./cookie-export.mjs";
import { createMultiUrlPollLoop } from "./poll-loop.mjs";
import { createCommandQueue } from "./command-queue.mjs";
import { shouldStopNetworkCapture } from "./background-lifecycle.mjs";
import { heartbeatTarget, registerTarget } from "./bridge-sync.mjs";
import {
  assertClaimParams,
  assertActiveTask,
  decideNewTabAction,
  shouldReuseActiveTask,
} from "./task-policy.mjs";
import {
  createEmptyTaskState,
  toBridgeTaskSummary,
  validateTaskState,
  upsertActiveTask,
  clearActiveTask,
  appendCreatedTabIds,
} from "./task-state.mjs";
import {
  pickTaskColor,
  listChromeIds,
  ensureTaskWindow,
  ensureTaskGroup,
  moveTabToTaskGroup,
  createOrNavigateTaskTab,
  ensureRecoverableTaskResources,
  resolveChromeTaskTab,
  navigateTaskTab,
  closeTaskTab,
  closeTaskPlaceholder,
  findOrCreateDedicatedTaskTab,
  ungroupTaskGroup,
  cleanupTaskTabsOnEnd,
} from "./task-chrome.mjs";
import {
  assertWaitParams,
  contentMatches,
  summarizeContent,
  normalizePressKey,
  pressKeyEventInit,
  cdpKeyEventParams,
  evalOutcome,
  evalShouldFallback,
  wrapEvalScript,
} from "./page-drive.mjs";
import { createCdpSessionManager } from "./cdp-session.mjs";
import { filterNetworkEntries, toNetworkSummary } from "./network-capture.mjs";
import { normalizeTarget } from "./element-target.mjs";
import { lanternError } from "./errors.mjs";
const DEFAULT_BRIDGE_URLS = ["http://127.0.0.1:19526", "http://127.0.0.1:19527"];
const DEFAULT_BRIDGE_URL = "http://127.0.0.1:19526";
const DEFAULT_GATEWAY_URL = "http://127.0.0.1:8787";
const HEARTBEAT_INTERVAL_MS = 25_000;
const POLL_WAIT_MS = 25_000;
const OFFLINE_BACKOFF_MS = 3_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const TASK_STATE_KEY = "leoLanternTaskState";
const DEDICATED_WINDOW_KEY = "leoLanternDedicatedWindowId";
let taskState = createEmptyTaskState();

async function loadDedicatedWindowId() {
  try {
    const stored = await chrome.storage.session.get(DEDICATED_WINDOW_KEY);
    const id = Number(stored?.[DEDICATED_WINDOW_KEY]);
    if (!Number.isFinite(id) || id <= 0) return null;
    await chrome.windows.get(id);
    return id;
  } catch {
    return null;
  }
}

async function saveDedicatedWindowId(windowId) {
  const id = Number(windowId);
  if (!Number.isFinite(id) || id <= 0) {
    await chrome.storage.session.remove?.(DEDICATED_WINDOW_KEY).catch?.(() => {});
    return null;
  }
  await chrome.storage.session.set({ [DEDICATED_WINDOW_KEY]: id });
  return id;
}

async function loadTaskState() {
  const stored = await chrome.storage.session.get(TASK_STATE_KEY);
  const raw = stored?.[TASK_STATE_KEY];
  const chromeIds = await listChromeIds();
  taskState = validateTaskState(raw || createEmptyTaskState(), chromeIds);
  await chrome.storage.session.set({ [TASK_STATE_KEY]: taskState });
  return taskState;
}

async function saveTaskState(next) {
  taskState = next;
  await chrome.storage.session.set({ [TASK_STATE_KEY]: taskState });
  return taskState;
}

function currentTaskSummary() {
  return toBridgeTaskSummary(taskState);
}

async function withTaskSummary(result = {}) {
  return {
    ...result,
    task: currentTaskSummary(),
  };
}

async function requireTaskTabId(params = {}) {
  if (taskState?.activeTask) {
    try {
      const task = assertActiveTask(taskState);
      const resolved = await resolveChromeTaskTab({
        task,
        explicitTabId: params.tabId ?? null,
      });
      if (
        resolved.task.windowId !== task.windowId ||
        resolved.task.groupId !== task.groupId ||
        resolved.task.claimedTabId !== task.claimedTabId
      ) {
        await saveTaskState({ ...taskState, activeTask: resolved.task });
      }
      return resolved.tabId;
    } catch (taskErr) {
      if (params.tabId != null) throw taskErr;
      taskState = createEmptyTaskState();
      await saveTaskState(taskState);
    }
  }

  if (params.tabId != null) {
    const tabId = Number(params.tabId);
    if (Number.isFinite(tabId) && tabId > 0) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab?.id) return tab.id;
      } catch {}
    }
    throw lanternError("tab_not_found", `Tab ${params.tabId} was not found`);
  }

  try {
    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTabs.length && activeTabs[0].id) {
      return activeTabs[0].id;
    }
    const anyActive = await chrome.tabs.query({ active: true });
    if (anyActive.length && anyActive[0].id) {
      return anyActive[0].id;
    }
  } catch {}

  throw lanternError("no_active_task", "No active task. Run task.start first.");
}

function getNetworkSession() {
  return taskState.activeTask?.extensions?.network || null;
}

async function saveNetworkSession(session) {
  const task = assertActiveTask(taskState);
  await saveTaskState(
    upsertActiveTask(taskState, {
      extensions: {
        ...(task.extensions || {}),
        network: session,
      },
    })
  );
}

let pageHookTabId = null;

async function startPageHookCapture(tabId) {
  const numericTabId = Number(tabId);
  await chrome.scripting.executeScript({
    target: { tabId: numericTabId },
    world: "MAIN",
    func: () => {
      globalThis.__leoLanternNetHook = { active: true, seq: 0, entries: [], limit: 500 };
      if (globalThis.__leoLanternNetHookInstalled) return;
      globalThis.__leoLanternNetHookInstalled = true;
      const pushEntry = (entry) => {
        const buf = globalThis.__leoLanternNetHook;
        if (!buf?.active) return;
        if (buf.entries.length >= buf.limit) buf.entries.shift();
        buf.entries.push(entry);
      };
      const origFetch = globalThis.fetch;
      if (typeof origFetch === "function") {
        globalThis.fetch = async function (...args) {
          const req = args[0];
          const init = args[1] || {};
          const url = typeof req === "string" ? req : req?.url || String(req || "");
          const method = String(init.method || (typeof req === "object" && req?.method) || "GET").toUpperCase();
          const buf = globalThis.__leoLanternNetHook;
          const requestId = buf ? `hook_${++buf.seq}` : `hook_${Date.now()}`;
          const timestamp = Date.now() / 1000;
          try {
            const resp = await origFetch.apply(this, args);
            pushEntry({
              requestId,
              method,
              url,
              status: resp.status,
              mimeType: resp.headers?.get?.("content-type") || null,
              type: "Fetch",
              timestamp,
            });
            return resp;
          } catch (err) {
            pushEntry({ requestId, method, url, status: 0, mimeType: null, type: "Fetch", timestamp });
            throw err;
          }
        };
      }
      const OrigXHR = globalThis.XMLHttpRequest;
      if (OrigXHR?.prototype) {
        const origOpen = OrigXHR.prototype.open;
        const origSend = OrigXHR.prototype.send;
        OrigXHR.prototype.open = function (method, url, ...rest) {
          this.__leoHookMeta = { method: String(method || "GET").toUpperCase(), url: String(url || "") };
          return origOpen.apply(this, [method, url, ...rest]);
        };
        OrigXHR.prototype.send = function (...args) {
          const meta = this.__leoHookMeta;
          if (meta && globalThis.__leoLanternNetHook?.active) {
            const buf = globalThis.__leoLanternNetHook;
            const requestId = `hook_${++buf.seq}`;
            const timestamp = Date.now() / 1000;
            this.addEventListener(
              "loadend",
              () => {
                let mimeType = null;
                try {
                  mimeType = this.getResponseHeader?.("content-type") || null;
                } catch {}
                pushEntry({
                  requestId,
                  method: meta.method,
                  url: this.responseURL || meta.url,
                  status: Number(this.status) || 0,
                  mimeType,
                  type: "XHR",
                  timestamp,
                });
              },
              { once: true }
            );
          }
          return origSend.apply(this, args);
        };
      }
    },
  });
  pageHookTabId = numericTabId;
  return { tabId: numericTabId, startedAt: Date.now() };
}

async function readPageHookCapture(tabId, grep = "", stop = false) {
  const numericTabId = Number(pageHookTabId);
  if (tabId !== null && tabId !== undefined && Number(tabId) !== numericTabId) {
    throw lanternError("capture_tab_mismatch", `Network capture belongs to tab ${numericTabId}, not tab ${tabId}`);
  }
  const res = await chrome.scripting.executeScript({
    target: { tabId: numericTabId },
    world: "MAIN",
    func: (shouldStop) => {
      const hook = globalThis.__leoLanternNetHook;
      const raw = Array.isArray(hook?.entries) ? [...hook.entries] : [];
      if (shouldStop && hook) hook.active = false;
      return raw;
    },
    args: [Boolean(stop)],
  });
  const rawEntries = res?.[0]?.result || [];
  const entries = filterNetworkEntries(rawEntries, grep).map(toNetworkSummary);
  if (stop) pageHookTabId = null;
  return { tabId: numericTabId, entryCount: rawEntries.length, entries };
}

const cdpSession = createCdpSessionManager({
  debuggerApi: chrome.debugger,
  validateTab: (tabId) => requireTaskTabId({ tabId }),
  persist: (session) => saveNetworkSession(session),
});

// Persistent CDP debugger session manager (keeps attachment warm across commands)
const attachedDebuggers = new Set();
const debuggerAttachedAt = new Map();
const debuggerIdleTimers = new Map();
const DEBUGGER_IDLE_TIMEOUT_MS = 2_000;

function touchDebuggerIdle(tabId, timeoutMs = DEBUGGER_IDLE_TIMEOUT_MS) {
  const numericTabId = Number(tabId);
  if (debuggerIdleTimers.has(numericTabId)) {
    clearTimeout(debuggerIdleTimers.get(numericTabId));
  }
  const timer = setTimeout(() => {
    debuggerIdleTimers.delete(numericTabId);
    detachDebuggerSafe(numericTabId).catch(() => {});
  }, timeoutMs);
  if (typeof timer?.unref === "function") timer.unref();
  debuggerIdleTimers.set(numericTabId, timer);
}

async function ensureDebuggerAttached(tabId) {
  const numericTabId = Number(tabId);
  touchDebuggerIdle(numericTabId);
  if (attachedDebuggers.has(numericTabId)) {
    return { newlyAttached: false };
  }
  try {
    await withTimeout(chrome.debugger.attach({ tabId: numericTabId }, "1.3"), 2000, "CDP attach timeout");
    attachedDebuggers.add(numericTabId);
    debuggerAttachedAt.set(numericTabId, Date.now());
    return { newlyAttached: true };
  } catch (err) {
    const msg = String(err?.message || "");
    if (msg.includes("already attached") || msg.includes("Another debugger")) {
      attachedDebuggers.add(numericTabId);
      if (!debuggerAttachedAt.has(numericTabId)) debuggerAttachedAt.set(numericTabId, Date.now());
      return { newlyAttached: false };
    }
    throw err;
  }
}

// Chromium drops or ignores CDP Input events when a tab's window is occluded/minimized
// or the tab is inactive. Bring it forward first, and wait for the debugger infobar
// viewport resize to settle (~350ms after attach) so bottom-pinned rects don't shift by ~56px.
async function prepareTabForCdpInput(tabId) {
  const numericTabId = Number(tabId);
  await ensureDebuggerAttached(numericTabId);
  touchDebuggerIdle(numericTabId, 5000);
  try {
    const tab = await chrome.tabs.get(numericTabId);
    if (tab && !tab.active) {
      await chrome.tabs.update(numericTabId, { active: true });
    }
    if (tab?.windowId != null) {
      const win = await chrome.windows.get(tab.windowId).catch(() => null);
      if (win?.state === "minimized") {
        await chrome.windows.update(tab.windowId, { state: "normal", focused: true });
      }
    }
  } catch {}
  await withTimeout(
    chrome.debugger.sendCommand({ tabId: numericTabId }, "Page.bringToFront"),
    2000,
    "CDP Page.bringToFront timeout"
  ).catch(() => {});
  const attachedAge = Date.now() - (debuggerAttachedAt.get(numericTabId) || 0);
  const settleWait = attachedAge < 350 ? Math.max(40, 350 - attachedAge) : 40;
  await sleep(settleWait);
}

async function detachDebuggerSafe(tabId) {
  const numericTabId = Number(tabId);
  if (debuggerIdleTimers.has(numericTabId)) {
    clearTimeout(debuggerIdleTimers.get(numericTabId));
    debuggerIdleTimers.delete(numericTabId);
  }
  attachedDebuggers.delete(numericTabId);
  debuggerAttachedAt.delete(numericTabId);
  const networkSession = getNetworkSession();
  if (networkSession?.tabId === numericTabId && networkSession?.stoppedAt == null) {
    return;
  }
  try {
    await withTimeout(chrome.debugger.detach({ tabId: numericTabId }), 2000);
  } catch {}
}

async function detachAllDebuggers() {
  for (const timer of debuggerIdleTimers.values()) {
    clearTimeout(timer);
  }
  debuggerIdleTimers.clear();
  const tabs = Array.from(attachedDebuggers);
  attachedDebuggers.clear();
  const networkSession = getNetworkSession();
  await Promise.allSettled(
    tabs
      .filter((tabId) => !(networkSession?.tabId === tabId && networkSession?.stoppedAt == null))
      .map((tabId) => withTimeout(chrome.debugger.detach({ tabId }), 2000).catch(() => {}))
  );
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  cdpSession.handleNetworkEvent(source, method, params);
});

chrome.debugger.onDetach.addListener((source) => {
  if (source?.tabId != null) {
    const tid = Number(source.tabId);
    attachedDebuggers.delete(tid);
    if (debuggerIdleTimers.has(tid)) {
      clearTimeout(debuggerIdleTimers.get(tid));
      debuggerIdleTimers.delete(tid);
    }
  }
  cdpSession.handleDetach(source).catch(() => undefined);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const tid = Number(tabId);
  attachedDebuggers.delete(tid);
  if (pageHookTabId === tid) pageHookTabId = null;
  if (debuggerIdleTimers.has(tid)) {
    clearTimeout(debuggerIdleTimers.get(tid));
    debuggerIdleTimers.delete(tid);
  }
});

async function getTargetUrls() {
  const result = await chrome.storage.local.get(["gatewayUrl", "bridgeUrl"]);
  const urls = new Set();
  if (result.bridgeUrl) {
    urls.add(result.bridgeUrl);
  } else {
    for (const url of DEFAULT_BRIDGE_URLS) {
      urls.add(url);
    }
  }
  const gatewayUrl = result.gatewayUrl || DEFAULT_GATEWAY_URL;
  if (gatewayUrl && !urls.has(gatewayUrl)) {
    urls.add(gatewayUrl);
  }
  return Array.from(urls);
}

chrome.storage?.onChanged?.addListener?.((changes, area) => {
  if (area === "local" && (changes.bridgeUrl || changes.gatewayUrl)) {
    startPollLoop();
  }
});

async function getActiveTabId(preferredTabId) {
  if (preferredTabId) return Number(preferredTabId);
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tabs && tabs[0]) return tabs[0].id;
  const anyTabs = await chrome.tabs.query({ active: true });
  if (anyTabs && anyTabs[0]) return anyTabs[0].id;
  const allTabs = await chrome.tabs.query({});
  if (allTabs && allTabs[0]) return allTabs[0].id;
  throw new Error("No browser tabs found");
}

async function registerTo(url) {
  const result = await registerTarget(url, {
    id: chrome.runtime.id,
    name: "Leo cookie.txt Locally",
    version: chrome.runtime.getManifest().version,
    capabilities: ["cookies", "tabs", "dom", "cdp", "tasks"],
    task: currentTaskSummary(),
  });
  return result.online;
}

async function sendHeartbeats() {
  const urls = await getTargetUrls();
  const version = chrome.runtime.getManifest?.()?.version || "1.4.2";
  for (const url of urls) {
    await heartbeatTarget(url, {
      id: chrome.runtime.id,
      name: "Leo cookie.txt Locally",
      version,
      task: currentTaskSummary(),
      lastCommandSuccessAt: commandQueue.getLastCommandSuccessAt?.() || null,
    });
  }
}

async function pollForCommand(url, waitMs, signal) {
  try {
    const pollResp = await fetch(`${url}/ext/poll?waitMs=${waitMs}`, { signal });
    if (pollResp.ok) {
      const data = await pollResp.json();
      return { online: true, cmd: data.cmd || (Array.isArray(data.tasks) ? data.tasks[0] : null) || null };
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }

  try {
    const claimResp = await fetch(`${url}/v1/extension-tasks/claim`, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        extension_id: chrome.runtime.id,
        capabilities: ["cookies", "tabs", "dom", "cdp", "tasks"],
        limit: 1,
      }),
    });
    if (claimResp.ok) {
      const data = await claimResp.json();
      return { online: true, cmd: data.tasks && data.tasks[0] ? data.tasks[0] : null };
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }

  return { online: false, cmd: null };
}

const pollLoop = createMultiUrlPollLoop({
  pollForCommand,
  runTask: (url, cmd) => commandQueue.submit(url, cmd),
  sleep,
  waitMs: POLL_WAIT_MS,
  offlineBackoffMs: OFFLINE_BACKOFF_MS,
});

async function startPollLoop() {
  const urls = await getTargetUrls();
  pollLoop.reconcile(urls);
}

async function reportResult(url, taskId, envelope) {
  const { ok, result, error } = envelope;
  const payload = {
    id: taskId,
    ok,
    result,
    error,
    cookies: result?.cookies || (Array.isArray(result) ? result : undefined),
    extension_id: chrome.runtime.id,
    task: result?.task !== undefined ? result.task : currentTaskSummary(),
  };

  try {
    const resp = await fetch(`${url}/ext/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (resp.ok) return;
  } catch {}

  // Try gateway task complete/fail endpoints
  try {
    const action = ok ? "complete" : "fail";
    await fetch(`${url}/v1/extension-tasks/${encodeURIComponent(taskId)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
  } catch {}
}

function withTimeout(promise, ms, message = "Operation timed out") {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(lanternError("command_timeout", message)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

const commandQueue = createCommandQueue({
  execute: (task) => executeTask(task),
  report: (url, taskId, envelope) => reportResult(url, taskId, envelope),
  defaultTimeoutMs: 15_000,
});

async function executeDocumentTargetTask(type, params = {}) {
  const tabId = await requireTaskTabId(params);
  const target = type === "dom.state" ? null : normalizeTarget(params);
  const fillValue = type === "dom.fill" ? String(params.value ?? "") : null;
  const res = await withTimeout(
    chrome.scripting.executeScript({
      target: { tabId },
      world: "ISOLATED",
      func: async (mode, normalizedTarget, value, rawParams) => {
        try {
          const api = await import(chrome.runtime.getURL("/element-target.mjs"));
          const interaction = await import(chrome.runtime.getURL("/interaction.mjs"));
          const registry = api.ensureDocumentRegistry(globalThis);
          if (mode === "state") return api.collectState(document, registry);
          if (mode === "find") return api.findTargetSnapshot(document, registry, normalizedTarget);
          if (mode === "click") {
            const clickRes = interaction.clickTarget(document, registry, normalizedTarget, { deferClick: true });
            let point = null;
            let clickToken = null;
            try {
              const el = registry.refs.get(clickRes.ref)?.weak?.deref?.() || registry.refs.get(clickRes.ref)?.node || null;
              if (el) {
                el.scrollIntoView?.({ block: "center", inline: "center", behavior: "instant" });
                const rect = el.getBoundingClientRect();
                point = {
                  x: Math.round(rect.left + Math.max(1, rect.width / 2)),
                  y: Math.round(rect.top + Math.max(1, rect.height / 2)),
                };
                clickToken = "lantern_clk_" + Math.random().toString(36).slice(2, 10);
                el.setAttribute("data-lantern-click-token", clickToken);
              }
            } catch {}
            return { ...clickRes, _point: point, _clickToken: clickToken };
          }
          if (mode === "fill") {
            const fillRes = interaction.fillTarget(document, registry, normalizedTarget, value, { deferFill: true, blur: Boolean(rawParams?.blur) });
            let fillToken = null;
            try {
              const el = registry.refs.get(fillRes.ref)?.weak?.deref?.() || registry.refs.get(fillRes.ref)?.node || null;
              if (el) {
                fillToken = "lantern_fill_" + Math.random().toString(36).slice(2, 10);
                el.setAttribute("data-lantern-fill-token", fillToken);
              }
            } catch {}
            return { ...fillRes, _fillToken: fillToken };
          }
          return interaction.fillTarget(document, registry, normalizedTarget, value);
        } catch (err) {
          return {
            ok: false,
            clicked: false,
            code: err?.code || (err?.reason === "ambiguous_match" ? "ambiguous_match" : "target_error"),
            reason: err?.reason || (err?.code === "selector_ambiguous" || err?.code === "semantic_ambiguous" ? "ambiguous_match" : undefined),
            matches_n: err?.matches_n,
            candidates: err?.candidates,
            error: err?.message || String(err),
          };
        }
      },
      args: [
        type === "dom.state" ? "state" : type === "dom.find" ? "find" : type === "dom.click" ? "click" : "fill",
        target,
        fillValue,
        params,
      ],
    }),
    8000,
    `Target script execution timed out on tab ${tabId}`
  );

  const result = res?.[0]?.result;
  if (!result) {
    throw lanternError("target_error", "No execution result from tab");
  }
  if (result.ok === false || result.error) {
    throw lanternError(result.code || "target_error", result.error || "Action failed", {
      reason: result.reason,
      matches_n: result.matches_n,
      candidates: result.candidates,
      clicked: false,
    });
  }
  if (result instanceof Error) throw result;

  const clickToken = result._clickToken;
  delete result._clickToken;
  const pt = result._point;
  delete result._point;
  const fillToken = result._fillToken;
  delete result._fillToken;

  // 1. dom.click: High-fidelity Scripting dispatch first (Zero Debugger infobar), CDP physical fallback
  if (type === "dom.click") {
    const forceCdp = Boolean(params.cdp || params.forceCdp);
    let clickSucceeded = false;
    let clickMethod = "scripting";

    if (clickToken && !forceCdp) {
      try {
        const scriptRes = await withTimeout(
          chrome.scripting.executeScript({
            target: { tabId },
            world: "MAIN",
            func: (token, point) => {
              const el = document.querySelector(`[data-lantern-click-token="${token}"]`);
              if (!el) return { ok: false, reason: "token_element_not_found" };
              el.removeAttribute("data-lantern-click-token");
              try { el.focus?.(); } catch {}
              const x = point?.x ?? 0;
              const y = point?.y ?? 0;
              const common = {
                bubbles: true,
                cancelable: true,
                view: window,
                clientX: x,
                clientY: y,
                screenX: x,
                screenY: y,
              };
              try {
                el.dispatchEvent(new PointerEvent("pointerover", { ...common, pointerId: 1, pointerType: "mouse" }));
                el.dispatchEvent(new PointerEvent("pointerenter", { ...common, pointerId: 1, pointerType: "mouse" }));
              } catch {}
              try {
                el.dispatchEvent(new PointerEvent("pointerdown", { ...common, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true }));
              } catch {}
              try {
                el.dispatchEvent(new MouseEvent("mousedown", { ...common, button: 0, buttons: 1 }));
              } catch {}
              try {
                el.dispatchEvent(new PointerEvent("pointerup", { ...common, button: 0, buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true }));
              } catch {}
              try {
                el.dispatchEvent(new MouseEvent("mouseup", { ...common, button: 0, buttons: 0 }));
              } catch {}
              let domClicked = false;
              if (typeof el.click === "function") {
                try { el.click(); domClicked = true; } catch {}
              }
              if (!domClicked) {
                try {
                  el.dispatchEvent(new MouseEvent("click", { ...common, button: 0, buttons: 0 }));
                  domClicked = true;
                } catch {}
              }
              return { ok: true, clicked: domClicked, method: "scripting" };
            },
            args: [clickToken, pt],
          }),
          3000,
          "Click event dispatch in page timed out"
        );
        if (scriptRes?.[0]?.result?.ok) {
          clickSucceeded = true;
          clickMethod = "scripting";
        }
      } catch (scriptErr) {
        console.warn("[leo-lantern] Script click dispatch failed, falling back to CDP:", scriptErr?.message || scriptErr);
        clickSucceeded = false;
      }
    }

    // Fallback path: Native CDP Input Mouse Event (trusted browser events) if scripting was bypassed or failed
    if (!clickSucceeded && pt && pt.x != null && pt.y != null) {
      try {
        await prepareTabForCdpInput(tabId);
        // Re-read viewport coordinates after bringing tab to front (e.g. debugger bar or scroll adjustment)
        let clickPt = pt;
        if (clickToken) {
          // Hidden tabs (e.g. the dedicated Agent window sitting behind the user's window)
          // never fire requestAnimationFrame, which used to hang this step until the CLI's
          // 25s command timeout. Race each frame wait against a short timer and bound the
          // whole script so the click always proceeds.
          const readStablePoint = async () => {
            const res = await withTimeout(
              chrome.scripting.executeScript({
                target: { tabId },
                world: "ISOLATED",
                func: (token) => new Promise((resolve) => {
                  const nextFrame = () => new Promise((done) => {
                    const timer = setTimeout(done, 120);
                    requestAnimationFrame(() => { clearTimeout(timer); done(); });
                  });
                  nextFrame().then(nextFrame).then(() => {
                    const el = document.querySelector(`[data-lantern-click-token="${token}"]`);
                    if (!el) return resolve(null);
                    el.scrollIntoView?.({ block: "center", inline: "center", behavior: "instant" });
                    const r = el.getBoundingClientRect();
                    resolve({ x: Math.round(r.left + Math.max(1, r.width / 2)), y: Math.round(r.top + Math.max(1, r.height / 2)) });
                  });
                }),
                args: [clickToken],
              }),
              1500,
              "Stable click point read timed out"
            ).catch(() => null);
            return res?.[0]?.result || null;
          };
          let p1 = await readStablePoint();
          if (p1) {
            await sleep(70);
            const p2 = await readStablePoint();
            clickPt = p2 || p1;
          }
        }
        await withTimeout(
          chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: clickPt.x,
            y: clickPt.y,
            buttons: 0,
          }),
          2000,
          "CDP mouseMoved timeout"
        ).catch(() => {});
        await sleep(15);
        await withTimeout(
          chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: clickPt.x,
            y: clickPt.y,
            button: "left",
            buttons: 1,
            clickCount: 1,
          }),
          2000,
          "CDP mousePressed timeout"
        );
        await sleep(30);
        await withTimeout(
          chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: clickPt.x,
            y: clickPt.y,
            button: "left",
            buttons: 0,
            clickCount: 1,
          }),
          2000,
          "CDP mouseReleased timeout"
        );
        clickSucceeded = true;
        clickMethod = "cdp";
        touchDebuggerIdle(tabId, 2000);
      } catch (cdpErr) {
        console.warn("[leo-lantern] CDP click fallback failed:", cdpErr?.message || cdpErr);
        attachedDebuggers.delete(Number(tabId));
        clickSucceeded = false;
      }
    }

    // Clean up temporary click token attribute if still present
    if (clickToken) {
      chrome.scripting.executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: (token) => {
          const el = document.querySelector(`[data-lantern-click-token="${token}"]`);
          el?.removeAttribute("data-lantern-click-token");
        },
        args: [clickToken],
      }).catch(() => {});
    }

    result.clicked = clickSucceeded;
    result.method = clickMethod;
    result.cdp = clickMethod === "cdp";
  }

  // 2. dom.fill: High-fidelity Scripting fill with verification first, CDP input fallback
  if (type === "dom.fill") {
    const forceCdp = Boolean(params.cdp || params.forceCdp);
    let fillSucceeded = false;
    let fillMethod = "scripting";

    if (!forceCdp) {
      try {
        const scriptRes = await withTimeout(
          chrome.scripting.executeScript({
            target: { tabId },
            world: "MAIN",
            func: (val, token, doBlur) => {
              const el = (token ? document.querySelector(`[data-lantern-fill-token="${token}"]`) : null) || document.activeElement;
              if (!el) return { ok: false, reason: "element_not_found" };
              el.removeAttribute("data-lantern-fill-token");
              try { el.focus?.(); } catch {}
              const tag = el.tagName.toLowerCase();
              const editable = el.getAttribute("contenteditable") === "true";
              if (editable) {
                el.textContent = val;
              } else {
                try {
                  const proto = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                  const set = Object.getOwnPropertyDescriptor(proto, "value")?.set;
                  if (set) set.call(el, val);
                  else el.value = val;
                } catch {
                  el.value = val;
                }
              }
              if (el._valueTracker?.setValue) {
                el._valueTracker.setValue("");
              }
              try {
                el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: val }));
                el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }));
              } catch {
                el.dispatchEvent(new Event("input", { bubbles: true }));
              }
              el.dispatchEvent(new Event("change", { bubbles: true }));
              if (doBlur) {
                el.dispatchEvent(new Event("blur", { bubbles: true }));
                el.blur?.();
              }

              // Verification: Read-back check to ensure value was accepted
              const actual = editable ? el.textContent : el.value;
              const verified = (actual === val) || (!val && !actual);
              return { ok: true, actual, verified: Boolean(verified), method: "scripting" };
            },
            args: [fillValue, fillToken, Boolean(params.blur)],
          }),
          3000,
          "Script fill execution timeout"
        );
        const fillOutcome = scriptRes?.[0]?.result;
        if (fillOutcome?.ok && fillOutcome?.verified) {
          fillSucceeded = true;
          fillMethod = "scripting";
          result.verified = true;
          result.actual = fillOutcome.actual;
        }
      } catch (scriptErr) {
        console.warn("[leo-lantern] Script fill failed, falling back to CDP:", scriptErr?.message || scriptErr);
        fillSucceeded = false;
      }
    }

    // Fallback path: Native CDP Input text events if scripting was bypassed or failed verification
    if (!fillSucceeded) {
      try {
        await prepareTabForCdpInput(tabId);
        if (fillValue === "") {
          await withTimeout(
            chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
              type: "rawKeyDown",
              key: "Backspace",
              code: "Backspace",
              windowsVirtualKeyCode: 8,
              nativeVirtualKeyCode: 8,
            }),
            2000,
            "CDP Backspace timeout"
          );
          await withTimeout(
            chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
              type: "keyUp",
              key: "Backspace",
              code: "Backspace",
              windowsVirtualKeyCode: 8,
              nativeVirtualKeyCode: 8,
            }),
            2000,
            "CDP Backspace timeout"
          );
        } else {
          await withTimeout(
            chrome.debugger.sendCommand({ tabId }, "Input.insertText", {
              text: fillValue,
            }),
            3000,
            "CDP insertText timeout"
          );
        }

        if (params.blur) {
          await sleep(30);
          await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
            type: "rawKeyDown",
            key: "Tab",
            code: "Tab",
            windowsVirtualKeyCode: 9,
            nativeVirtualKeyCode: 9,
          });
          await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "Tab",
            code: "Tab",
            windowsVirtualKeyCode: 9,
            nativeVirtualKeyCode: 9,
          });
        }
        fillSucceeded = true;
        fillMethod = "cdp";
        result.verified = true;
        result.actual = fillValue;
        touchDebuggerIdle(tabId, 2000);
      } catch (cdpErr) {
        console.warn("[leo-lantern] CDP insertText fallback failed:", cdpErr?.message || cdpErr);
        attachedDebuggers.delete(Number(tabId));
        fillSucceeded = false;
      }
    }

    // Clean up temporary fill token
    if (fillToken) {
      chrome.scripting.executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: (token) => {
          const el = document.querySelector(`[data-lantern-fill-token="${token}"]`);
          el?.removeAttribute("data-lantern-fill-token");
        },
        args: [fillToken],
      }).catch(() => {});
    }

    result.cdp = fillMethod === "cdp";
    result.method = fillMethod;
  }

  return result;
}

async function executeTask(task) {
  const type = task.type;
  const params = task.params || task.payload || {};
  let result = null;

    if (type === "cookies.export" || type === "cookies.get") {
      result = await exportCookies(chrome, params);
    } else if (type === "cookies.visit") {
      result = await visitForCookies(chrome, params);
    } else if (type === "tabs.list") {
      const tabs = await chrome.tabs.query({});
      result = tabs.map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url,
        active: t.active,
        windowId: t.windowId,
      }));
    } else if (type === "task.start") {
      const sameWindow = params.sameWindow !== undefined ? Boolean(params.sameWindow) : false;
      const focus = Boolean(params.focus);
      const forceNewWindow = Boolean(params.forceNewWindow);
      const color = pickTaskColor(params.color);
      const title = params.title || (taskState.activeTask?.title) || "AI 任务";

      let isTaskValid = false;
      if (taskState?.activeTask?.windowId) {
        try {
          await chrome.windows.get(taskState.activeTask.windowId);
          isTaskValid = true;
        } catch {
          isTaskValid = false;
        }
      }

      const wasReused =
        shouldReuseActiveTask(taskState, { sameWindow }) &&
        isTaskValid &&
        !params.forceNew &&
        !params.reset &&
        !forceNewWindow;
      if (wasReused) {
        const patch = {};
        if (params.title) patch.title = params.title;
        if (params.color) patch.color = color;
        const patched = upsertActiveTask(taskState, patch);
        const recovered = await ensureRecoverableTaskResources(
          patched.activeTask,
          { focus },
          chrome
        );
        if (!recovered.sameWindow && recovered.windowId != null) {
          await saveDedicatedWindowId(recovered.windowId);
        }
        await saveTaskState({ ...patched, activeTask: recovered });
      } else {
        if (taskState.activeTask?.groupId != null) {
          await ungroupTaskGroup(taskState.activeTask.groupId);
        }
        await saveTaskState(createEmptyTaskState());
        const candidateWindowId =
          !sameWindow && !forceNewWindow ? await loadDedicatedWindowId() : null;
        const reusedDedicatedWindow = candidateWindowId != null;
        const windowId = await ensureTaskWindow({
          sameWindow,
          focus,
          windowId: candidateWindowId,
        });
        if (!sameWindow && windowId != null) {
          await saveDedicatedWindowId(windowId);
        }
        let claimedTabId = params.tabId ? Number(params.tabId) : null;
        if (!claimedTabId) {
          try {
            if (sameWindow) {
              // In sameWindow mode without explicit tabId, create a fresh tab rather than seizing user's active tab
              const createdTab = await chrome.tabs.create({ windowId, url: "about:blank", active: Boolean(focus) });
              if (createdTab?.id) claimedTabId = createdTab.id;
            } else if (reusedDedicatedWindow) {
              // Reuse the single dedicated Agent window by picking an unused blank tab or opening a fresh tab
              const slot = await findOrCreateDedicatedTaskTab({ windowId, focus }, chrome);
              if (slot?.tabId) claimedTabId = slot.tabId;
            } else {
              // In newly created dedicated window mode, reuse the initial tab created with that window
              const taskTabs = await chrome.tabs.query({ windowId });
              if (taskTabs.length && taskTabs[0].id) {
                claimedTabId = taskTabs[0].id;
              } else {
                const createdTab = await chrome.tabs.create({ windowId, url: "about:blank", active: Boolean(focus) });
                if (createdTab?.id) claimedTabId = createdTab.id;
              }
            }
          } catch {}
        }
        let groupId = null;
        if (claimedTabId) {
          try {
            groupId = await ensureTaskGroup({
              windowId,
              title,
              color,
              tabIds: [claimedTabId],
            });
          } catch {}
        }
        await saveTaskState(
          upsertActiveTask(createEmptyTaskState(), {
            title,
            color,
            sameWindow,
            windowId,
            groupId,
            claimedTabId,
            placeholderTabId: params.tabId ? null : claimedTabId,
            createdTabIds: !params.tabId && claimedTabId ? [claimedTabId] : [],
          })
        );
      }
      result = await withTaskSummary({ started: true, reused: wasReused, sameWindow });
    } else if (type === "task.end") {
      const closeGroup = params.closeGroup !== undefined ? Boolean(params.closeGroup) : true;
      const closeTabs = params.closeTabs !== undefined ? Boolean(params.closeTabs) : true;
      const closeWindow = Boolean(params.closeWindow);
      if (pageHookTabId != null) {
        try {
          await readPageHookCapture(pageHookTabId, "", true);
        } catch {
          pageHookTabId = null;
        }
      }
      const networkSession = getNetworkSession();
      if (shouldStopNetworkCapture(networkSession)) {
        await cdpSession.stop({ tabId: networkSession.tabId });
      }
      await detachAllDebuggers();
      const groupId = taskState.activeTask?.groupId;
      if (closeGroup && groupId != null) {
        await ungroupTaskGroup(groupId);
      }
      const cleanup = await cleanupTaskTabsOnEnd(
        { task: taskState.activeTask, closeTabs, closeWindow },
        chrome
      );
      if (cleanup.closedWindow) {
        await saveDedicatedWindowId(null);
      } else if (!taskState.activeTask?.sameWindow && taskState.activeTask?.windowId != null) {
        await saveDedicatedWindowId(taskState.activeTask.windowId);
      }
      await saveTaskState(clearActiveTask(taskState));
      result = await withTaskSummary({
        ended: true,
        closedGroup: closeGroup,
        closedTabs: cleanup.closedTabs,
        closedWindow: cleanup.closedWindow,
      });
    } else if (type === "tabs.claim") {
      assertActiveTask(taskState);
      const { tabId } = assertClaimParams(params);
      const focus = Boolean(params.focus);
      const sameWindow =
        params.sameWindow !== undefined ? Boolean(params.sameWindow) : Boolean(taskState.activeTask.sameWindow);
      const windowId = await ensureTaskWindow({
        sameWindow,
        focus,
        windowId: taskState.activeTask.windowId,
      });
      const allowCrossWindow = Boolean(params.moveWindow || params.allowCrossWindow);
      const moved = await moveTabToTaskGroup({
        tabId,
        groupId: taskState.activeTask.groupId,
        windowId,
        focus,
        allowCrossWindow,
      });
      let groupId = moved.groupId;
      groupId = await ensureTaskGroup({
        windowId: moved.windowId,
        title: taskState.activeTask.title,
        color: taskState.activeTask.color,
        groupId,
        tabIds: [tabId],
      });
      const closedPlaceholder = await closeTaskPlaceholder(taskState.activeTask, { keepTabId: tabId });
      const prevCreated = Array.isArray(taskState.activeTask.createdTabIds)
        ? taskState.activeTask.createdTabIds
        : [];
      const nextCreated = closedPlaceholder
        ? prevCreated.filter((id) => Number(id) !== Number(taskState.activeTask.placeholderTabId))
        : prevCreated;
      await saveTaskState(
        upsertActiveTask(taskState, {
          windowId: moved.windowId,
          groupId,
          claimedTabId: tabId,
          placeholderTabId: null,
          createdTabIds: nextCreated,
          sameWindow,
        })
      );
      result = await withTaskSummary({ claimed: true, tabId, groupId, windowId: moved.windowId });
    } else if (type === "tabs.new") {
      const force = params.force === true || params.force === "true" || params.force === "1";
      const focus = Boolean(params.focus);
      const recovered = await ensureRecoverableTaskResources(
        assertActiveTask(taskState),
        { focus },
        chrome
      );
      await saveTaskState({ ...taskState, activeTask: recovered });
      const action = decideNewTabAction({
        hasActiveTask: true,
        hasClaimedTab: recovered.claimedTabId != null,
        force,
      });
      if (action === "reject-no-task") throw new Error("No active task. Run task.start first.");
      const windowId = await ensureTaskWindow({
        sameWindow: Boolean(recovered.sameWindow),
        focus,
        windowId: recovered.windowId,
      });
      const navigated = await createOrNavigateTaskTab({
        url: params.url || "about:blank",
        action,
        claimedTabId: recovered.claimedTabId,
        windowId,
        groupId: recovered.groupId,
        focus,
      });
      const groupId = await ensureTaskGroup({
        windowId: navigated.windowId,
        title: taskState.activeTask.title,
        color: taskState.activeTask.color,
        groupId: navigated.groupId,
        tabIds: [navigated.tabId],
      });
      let nextState = upsertActiveTask(taskState, {
        windowId: navigated.windowId,
        groupId,
        claimedTabId:
          action === "create-force" ? taskState.activeTask.claimedTabId : navigated.tabId,
      });
      if (!navigated.reused && navigated.tabId != null) {
        nextState = appendCreatedTabIds(nextState, navigated.tabId);
      }
      await saveTaskState(nextState);
      result = await withTaskSummary({
        id: navigated.tabId,
        url: params.url || "about:blank",
        reused: Boolean(navigated.reused),
        forced: action === "create-force",
      });
    } else if (type === "tabs.goto") {
      const focus = Boolean(params.focus);
      const navigated = await navigateTaskTab({
        task: assertActiveTask(taskState),
        explicitTabId: params.tabId ?? null,
        url: params.url,
        focus,
      });
      await saveTaskState({ ...taskState, activeTask: navigated.task });
      const updated = navigated.tab;
      result = await withTaskSummary({ id: updated.id, url: updated.url, title: updated.title });
    } else if (type === "tabs.close") {
      const closed = await closeTaskTab({
        task: assertActiveTask(taskState),
        explicitTabId: params.tabId ?? null,
      });
      if (closed.tabId != null) {
        await detachDebuggerSafe(closed.tabId);
      }
      await saveTaskState({ ...taskState, activeTask: closed.task });
      result = await withTaskSummary({ closed: true, tabId: closed.tabId });
    } else if (type === "tabs.reload") {
      const tabId = await requireTaskTabId(params);
      await chrome.tabs.reload(tabId, { bypassCache: Boolean(params.bypassCache) });
      result = await withTaskSummary({ reloaded: true, tabId });
    } else if (type === "ext.reload" || type === "extension.reload") {
      setTimeout(() => {
        try { chrome.runtime.reload(); } catch {}
      }, 100);
      result = await withTaskSummary({ reloaded: true, extensionId: chrome.runtime?.id || "unknown" });
    } else if (type === "dom.click") {
      result = await executeDocumentTargetTask(type, params);
    } else if (type === "dom.fill") {
      result = await executeDocumentTargetTask(type, params);
    } else if (type === "dom.state" || type === "dom.find" || type === "dom.snapshot") {
      result = await executeDocumentTargetTask(type === "dom.snapshot" ? "dom.state" : type, params);
    } else if (type === "page.eval") {
      const tabId = await requireTaskTabId(params);
      const rawScript = params.script;
      if (!rawScript) throw lanternError("invalid_request", "Missing script parameter for eval");
      const script = wrapEvalScript(rawScript);

      const forceCdp = Boolean(params.cdp || params.forceCdp);
      let evalResult = null;
      let evalError = null;
      let evaluated = false;

      // 1. Primary path: High-fidelity Scripting in world: "MAIN" (Zero Debugger infobar)
      if (!forceCdp) {
        try {
          const res = await withTimeout(
            chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: async (code) => {
                try {
                  const fn = new Function("return (" + code + ")");
                  const val = await fn();
                  return { ok: true, value: val };
                } catch (e1) {
                  try {
                    const fn = new Function(code);
                    const val = await fn();
                    return { ok: true, value: val };
                  } catch (e2) {
                    try {
                      const val = await (0, eval)(code);
                      return { ok: true, value: val };
                    } catch (e3) {
                      const errMsg = String(e3?.message || e2?.message || e1?.message || "");
                      const isCsp = errMsg.includes("Content Security Policy") || errMsg.includes("unsafe-eval");
                      return { ok: false, isCsp, error: errMsg };
                    }
                  }
                }
              },
              args: [script],
            }),
            8000,
            "Script evaluate timeout"
          );
          const injection = res?.[0]?.result;
          if (injection?.ok) {
            evalResult = injection.value;
            evaluated = true;
          } else if (injection && !injection.isCsp) {
            evalError = injection.error;
            evaluated = true;
          }
        } catch (scriptErr) {
          if (scriptErr?.message?.includes("timed out") || scriptErr?.code === "command_timeout") {
            throw lanternError("eval_timeout", "Script did not finish within 8s; it may still be running in the page");
          }
          evaluated = false;
        }
      }

      // 2. Fallback path: CDP Runtime.evaluate (handles CSP restricted pages or explicit CDP)
      if (!evaluated && evalError == null) {
        try {
          await ensureDebuggerAttached(tabId);
          const cdpRes = await withTimeout(
            chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
              expression: script,
              returnByValue: true,
              awaitPromise: true,
              userGesture: true,
            }),
            8000,
            "CDP evaluate timeout"
          );
          if (cdpRes?.exceptionDetails) {
            evalError = cdpRes.exceptionDetails.exception?.description || cdpRes.exceptionDetails.text;
            evaluated = true;
          } else if (cdpRes?.result) {
            evalResult = cdpRes.result.value !== undefined ? cdpRes.result.value : cdpRes.result.description;
            evaluated = true;
          }
          touchDebuggerIdle(tabId, 2000);
        } catch (cdpErr) {
          if (!evalShouldFallback(cdpErr)) {
            throw lanternError("eval_timeout", "Script did not finish within 8s; it may still be running in the page");
          }
          attachedDebuggers.delete(Number(tabId));
        }
      }

      if (evalError) {
        throw lanternError("eval_error", String(evalError));
      }

      result = await withTaskSummary(evalOutcome(evalResult, evaluated));
    } else if (type === "dom.wait") {
      const tabId = await requireTaskTabId(params);
      const wait = assertWaitParams(params);
      const started = Date.now();
      let lastText = null;
      let lastChangedAt = Date.now();

      for (;;) {
        let page = {};
        try {
          const res = await chrome.scripting.executeScript({
            target: { tabId },
            func: (text, selector) => {
              const el = selector ? document.querySelector(selector) : null;
              const content = selector ? (el ? (el.innerText ?? el.textContent ?? "") : null) : (document.body?.innerText || "");
              return {
                text: content,
                selectorFound: Boolean(selector && el),
              };
            },
            args: [wait.text || null, wait.selector || null],
          });
          page = res?.[0]?.result || {};
        } catch {
          // Page might be navigating or loading; ignore transient execution errors
          page = {};
        }

        const currentText = page.text != null ? String(page.text) : null;

        if (wait.idle) {
          const meetsCriteria = (!wait.text || contentMatches({ haystack: currentText, text: wait.text })) &&
            (!wait.selector || page.selectorFound);

          if (meetsCriteria && currentText !== null) {
            if (lastText === null || currentText !== lastText) {
              lastText = currentText;
              lastChangedAt = Date.now();
            } else if (Date.now() - lastChangedAt >= wait.idleMs) {
              result = await withTaskSummary({
                waited: true,
                idle: true,
                stableMs: wait.idleMs,
                matched: wait.text || wait.selector || "idle",
                textLength: lastText.length,
                tabId,
              });
              break;
            }
          }
        } else {
          if (contentMatches({ haystack: currentText, text: wait.text, selectorFound: page.selectorFound })) {
            result = await withTaskSummary({ waited: true, matched: wait.text || wait.selector, tabId });
            break;
          }
        }

        if (Date.now() - started >= wait.timeoutMs) {
          throw new Error(
            wait.idle
              ? `Timed out after ${wait.timeoutMs}ms waiting for content to stabilize for ${wait.idleMs}ms`
              : `Timed out after ${wait.timeoutMs}ms waiting for ${wait.text || wait.selector}`
          );
        }
        await sleep(Math.min(250, Math.max(25, wait.timeoutMs - (Date.now() - started))));
      }
    } else if (type === "dom.content") {
      const tabId = await requireTaskTabId(params);
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        func: (maxChars) => ({
          title: document.title,
          url: location.href,
          text: document.body?.innerText?.slice(0, maxChars) || "",
        }),
        args: [Number(params.maxChars || 4000)],
      });
      result = await withTaskSummary(summarizeContent({ ...(res[0]?.result || {}), maxChars: Number(params.maxChars || 4000) }));
    } else if (type === "dom.press") {
      const tabId = await requireTaskTabId(params);
      const key = normalizePressKey(params.key);
      const forceCdp = Boolean(params.cdp || params.forceCdp);
      let pressSucceeded = false;
      let cdpPressSucceeded = false;

      // 1. Primary path: High-fidelity Scripting in world: "MAIN" (Zero Debugger infobar)
      if (!forceCdp) {
        try {
          const res = await withTimeout(
            chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: (keyName, selector, eventInit) => {
                const target = selector ? document.querySelector(selector) : document.activeElement || document.body;
                if (!target) return { ok: false, error: `Key target not found: ${selector || "activeElement"}` };
                try { target.focus?.(); } catch {}
                const common = { ...eventInit, bubbles: true, cancelable: true };
                target.dispatchEvent(new KeyboardEvent("keydown", common));
                target.dispatchEvent(new KeyboardEvent("keypress", common));
                target.dispatchEvent(new KeyboardEvent("keyup", common));
                return { ok: true, key: keyName };
              },
              args: [key, params.selector || null, pressKeyEventInit(key)],
            }),
            3000,
            "Script press timeout"
          );
          if (res?.[0]?.result?.ok) {
            pressSucceeded = true;
          }
        } catch (scriptErr) {
          console.warn("[leo-lantern] Script press failed, falling back to CDP:", scriptErr?.message || scriptErr);
          pressSucceeded = false;
        }
      }

      // 2. Fallback path: Native CDP Input.dispatchKeyEvent
      if (!pressSucceeded) {
        try {
          await prepareTabForCdpInput(tabId);
          if (params.selector) {
            await chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: (sel) => {
                const el = document.querySelector(sel);
                el?.scrollIntoView?.({ block: "center", inline: "center", behavior: "instant" });
                el?.focus?.();
              },
              args: [params.selector],
            }).catch(() => {});
          }
          const keyInfo = cdpKeyEventParams(key);
          await withTimeout(
            chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
              type: "rawKeyDown",
              key: keyInfo.key,
              code: keyInfo.code,
              windowsVirtualKeyCode: keyInfo.windowsVirtualKeyCode,
              nativeVirtualKeyCode: keyInfo.nativeVirtualKeyCode,
              text: keyInfo.text || undefined,
              unmodifiedText: keyInfo.text || undefined,
            }),
            2000,
            "CDP rawKeyDown timeout"
          );
          if (keyInfo.text) {
            await withTimeout(
              chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
                type: "char",
                key: keyInfo.key,
                code: keyInfo.code,
                windowsVirtualKeyCode: keyInfo.windowsVirtualKeyCode,
                nativeVirtualKeyCode: keyInfo.nativeVirtualKeyCode,
                text: keyInfo.text,
                unmodifiedText: keyInfo.text,
              }),
              2000,
              "CDP char timeout"
            );
          }
          await withTimeout(
            chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
              type: "keyUp",
              key: keyInfo.key,
              code: keyInfo.code,
              windowsVirtualKeyCode: keyInfo.windowsVirtualKeyCode,
              nativeVirtualKeyCode: keyInfo.nativeVirtualKeyCode,
            }),
            2000,
            "CDP keyUp timeout"
          );
          cdpPressSucceeded = true;
          pressSucceeded = true;
          touchDebuggerIdle(tabId, 2000);
        } catch (cdpErr) {
          console.warn("[leo-lantern] CDP key dispatch failed:", cdpErr?.message || cdpErr);
          attachedDebuggers.delete(Number(tabId));
          throw cdpErr;
        }
      }

      result = await withTaskSummary({ pressed: pressSucceeded, key, selector: params.selector || null, cdp: cdpPressSucceeded });
    } else if (type === "cdp.upload" || type === "dom.upload") {
      const tabId = await requireTaskTabId(params);
      const selector = params.selector || params.sel || "input[type='file']";
      const rawFiles = params.files || params.file;
      const files = Array.isArray(rawFiles) ? rawFiles : [rawFiles];
      if (!files || files.length === 0 || !files[0]) {
        throw lanternError("invalid_request", "files parameter is required for upload");
      }
      await ensureDebuggerAttached(tabId);
      try {
        await chrome.debugger.sendCommand({ tabId }, "DOM.enable");
        const doc = await chrome.debugger.sendCommand({ tabId }, "DOM.getDocument");
        const node = await chrome.debugger.sendCommand({ tabId }, "DOM.querySelector", {
          nodeId: doc.root.nodeId,
          selector,
        });
        if (!node || !node.nodeId) {
          throw lanternError("selector_not_found", "File input selector '" + selector + "' not found");
        }
        await chrome.debugger.sendCommand({ tabId }, "DOM.setFileInputFiles", {
          nodeId: node.nodeId,
          files: files.map((f) => String(f)),
        });
      } finally {
        touchDebuggerIdle(tabId, 2000);
      }
      result = await withTaskSummary({ uploaded: true, filesCount: files.length, selector, cdp: true });
    } else if (type === "cdp.screenshot") {
      const tabId = await requireTaskTabId(params);
      const fullPage = Boolean(params.fullPage);
      await ensureDebuggerAttached(tabId);
      try {
        await chrome.debugger.sendCommand({ tabId }, "Page.enable");
        if (fullPage) {
          const metrics = await chrome.debugger.sendCommand({ tabId }, "Page.getLayoutMetrics");
          const width = Math.ceil(metrics.contentSize?.width || metrics.cssContentSize?.width || 0);
          const height = Math.ceil(metrics.contentSize?.height || metrics.cssContentSize?.height || 0);
          if (width && height) {
            await chrome.debugger.sendCommand({ tabId }, "Emulation.setDeviceMetricsOverride", {
              mobile: false,
              width,
              height,
              deviceScaleFactor: 1,
            });
          }
        }

        let clip = undefined;
        const targetSel = params.selector || params.sel;
        const targetRef = params.ref !== undefined ? Number(params.ref) : null;
        if (targetSel || targetRef) {
          try {
            const rectRes = await chrome.scripting.executeScript({
              target: { tabId },
              world: "ISOLATED",
              func: async (selector, ref) => {
                let el = null;
                if (ref) {
                  const api = await import(chrome.runtime.getURL("/element-target.mjs"));
                  const registry = api.ensureDocumentRegistry(globalThis);
                  el = registry.refs.get(Number(ref))?.weak?.deref?.() || registry.refs.get(Number(ref))?.node || null;
                }
                if (!el && selector) {
                  el = document.querySelector(selector);
                }
                if (!el) return null;
                el.scrollIntoView?.({ block: "center", inline: "center", behavior: "instant" });
                const r = el.getBoundingClientRect();
                return { x: r.x, y: r.y, width: r.width, height: r.height };
              },
              args: [targetSel || null, targetRef],
            });
            const r = rectRes?.[0]?.result;
            if (r && r.width > 0 && r.height > 0) {
              clip = {
                x: Math.round(r.x),
                y: Math.round(r.y),
                width: Math.round(r.width),
                height: Math.round(r.height),
                scale: 1,
              };
            }
          } catch {}
        }

        const shot = await chrome.debugger.sendCommand({ tabId }, "Page.captureScreenshot", {
          format: "png",
          fromSurface: true,
          captureBeyondViewport: fullPage,
          ...(clip ? { clip } : {}),
        });
        result = { data: shot.data, mimeType: "image/png", fullPage, clipped: Boolean(clip) };
      } finally {
        if (fullPage) {
          try {
            await chrome.debugger.sendCommand({ tabId }, "Emulation.clearDeviceMetricsOverride");
          } catch {}
        }
        touchDebuggerIdle(tabId, 2000);
      }
    } else if (type === "cdp.net-start") {
      if (pageHookTabId != null) {
        try {
          await readPageHookCapture(pageHookTabId, "", true);
        } catch {
          pageHookTabId = null;
        }
      }
      try {
        const session = await cdpSession.start({ tabId: params.tabId });
        result = await withTaskSummary({ started: true, mode: "cdp", tabId: session.tabId, entries: 0 });
      } catch (err) {
        const msg = String(err?.message || "");
        if (err?.code === "debugger_attach_failed" && /already attached|another debugger/i.test(msg)) {
          const hookTabId = await requireTaskTabId(params);
          await startPageHookCapture(hookTabId);
          result = await withTaskSummary({
            started: true,
            mode: "page_hook",
            tabId: hookTabId,
            entries: 0,
            warning: "Another debugger (e.g. Chrome DevTools) is attached; using page fetch/XHR hook fallback",
          });
        } else {
          throw err;
        }
      }
    } else if (type === "cdp.net-get") {
      if (pageHookTabId != null) {
        const hookData = await readPageHookCapture(params.tabId, params.grep, false);
        result = await withTaskSummary({ running: true, mode: "page_hook", ...hookData });
      } else {
        result = await withTaskSummary(cdpSession.get({ tabId: params.tabId, grep: params.grep }));
      }
    } else if (type === "cdp.net-stop") {
      if (pageHookTabId != null) {
        const hookData = await readPageHookCapture(params.tabId, params.grep, true);
        result = await withTaskSummary({ stopped: true, mode: "page_hook", ...hookData });
      } else {
        result = await withTaskSummary(await cdpSession.stop({ tabId: params.tabId, grep: params.grep }));
      }
    } else {
      throw new Error(`Unsupported task type: ${type}`);
    }

  return result;
}

// Register on load/startup
async function init() {
  await loadTaskState();
  await cdpSession.reconcile(getNetworkSession());
  const urls = await getTargetUrls();
  for (const url of urls) {
    await registerTo(url);
  }
  startPollLoop();
}

// Keep-alive with alarms
chrome.alarms.create("bridge_heartbeat", { periodInMinutes: 0.4 });
chrome.alarms.create("bridge_claim", { periodInMinutes: 0.1 });
chrome.alarms.create("scs_keep_alive", { periodInMinutes: 20 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "bridge_heartbeat") sendHeartbeats();
  if (alarm.name === "bridge_claim" || alarm.name === "bridge_heartbeat") startPollLoop();
  if (alarm.name === "scs_keep_alive") keepAliveScsTargets();
});

const SCS_ALLOWED_TARGETS = [
  {
    slot: 'CLOUD_CONSOLE',
    url: 'https://cloud.intra.ke.com',
    probeUrl: 'https://cloud.intra.ke.com/cloud-proxy-api/xmen/mysql/dql/query_port',
    cookieNames: ['session', 'session.sig', 'cloud_console_token_egg']
  },
  {
    slot: 'APOLLO_TEST',
    url: 'http://test-apollo.portal.life.ke.com',
    probeUrl: 'http://test-apollo.portal.life.ke.com/apps/smart-customer-service/envs/TEST/clusters/default/namespaces',
    cookieNames: ['jt_apollo_login_token']
  },
  {
    slot: 'APOLLO_PROD',
    url: 'http://apollo.portal.life.ke.com',
    probeUrl: 'http://apollo.portal.life.ke.com/apps/smart-customer-service/envs/PROD/clusters/default/namespaces',
    cookieNames: ['jt_apollo_login_token']
  },
  {
    slot: 'LUKE_TEST',
    url: 'https://test-luke.ke.com',
    probeUrl: 'https://test-luke.ke.com/api/panels/LukePanel/gateway/iot_auth/graphql',
    probeMethod: 'POST',
    probeBody: '{"query":"query ListExts($filter: JSON, $pager: Pagination) { allExts(filter: $filter, pager: $pager) { total nodes { id name } } }","variables":{"pager":{"pageSize":1,"current":1}}}',
    cookieNames: ['luke-test-token', 'security_ticket_test', 'login_ucid', 'lianjia_uuid', 'lianjia_ssid']
  },
  {
    slot: 'LUKE_PROD',
    url: 'https://luke.ke.com',
    probeUrl: 'https://luke.ke.com/api/panels/LukePanel/gateway/iot_auth/graphql',
    probeMethod: 'POST',
    probeBody: '{"query":"query ListExts($filter: JSON, $pager: Pagination) { allExts(filter: $filter, pager: $pager) { total nodes { id name } } }","variables":{"pager":{"pageSize":1,"current":1}}}',
    cookieNames: ['luke-token', 'security_ticket', 'login_ucid', 'lianjia_uuid', 'lianjia_ssid']
  },
  {
    slot: 'SEARCH_CONSOLE',
    url: 'https://search.ke.com',
    probeUrl: 'https://search.ke.com/ajax/createApp/getAppList',
    probeMethod: 'POST',
    probeBody: '{"page":1,"size":1,"auth":true}',
    cookieNames: [
      'search_self_token',
      'security_ticket',
      'login_ucid',
      'session_id',
      'session',
      'session.sig',
      'sso_login_token',
      'access_token',
      'search_token'
    ]
  },
  {
    // 白鸽微服务网关测试环境：服务登记、路由组、子路由与测试配置变更
    slot: 'BAIGE_TEST',
    url: 'http://life-fe-baige-node.offline-beta.ttb.test.ke.com',
    probeUrl: 'http://life-fe-baige-node.offline-beta.ttb.test.ke.com/api/gatewayConfig/application/list?pageSize=1&currentPage=1',
    cookieNames: ['security_ticket_test', 'security_ticket', 'login_ucid', 'lianjia_uuid', 'lianjia_ssid']
  },
  {
    // 白鸽微服务网关预发环境：服务登记与路由组只读探查
    slot: 'BAIGE_PREVIEW',
    url: 'http://preview.baige.ke.com',
    probeUrl: 'http://preview.baige.ke.com/api/gatewayConfig/application/list?pageSize=1&currentPage=1',
    cookieNames: ['security_ticket', 'login_ucid', 'lianjia_uuid', 'lianjia_ssid']
  },
  {
    // 白鸽微服务网关线上生产环境：服务登记与路由组只读探查
    slot: 'BAIGE_PROD',
    url: 'https://baige.ke.com',
    probeUrl: 'https://baige.ke.com/api/gatewayConfig/application/list?pageSize=1&currentPage=1',
    cookieNames: ['security_ticket', 'login_ucid', 'lianjia_uuid', 'lianjia_ssid']
  },
  {
    // FAST 日志平台：维持 fast.ke.com 登录态用于实时抓取未收录服务索引
    slot: 'FAST_PROD',
    url: 'https://fast.ke.com',
    probeUrl: 'https://fast.ke.com/es/queryconfiglist',
    probeMethod: 'POST',
    probeBody: '{"appCode":null}',
    cookieNames: ['security_ticket', 'login_ucid', 'session_id', 'lianjia_uuid', 'lianjia_ssid']
  },
  {
    // 灯塔 ARMS 前端监控平台：静默保持与提取 arms.fee.lianjia.com 登录态
    slot: 'ARMS_PROD',
    url: 'http://arms.fee.lianjia.com',
    probeUrl: 'http://arms.fee.lianjia.com/api/project/item/list?page=1&pageSize=1',
    cookieNames: ['security_ticket', 'login_ucid', 'lianjia_uuid', 'lianjia_ssid', 'connect.sid', 'egg_session', 'token']
  }
];

async function extractCookiesForSlot(target) {
  const pairs = [];
  const seen = new Set();
  const addCookie = (c) => {
    if (c && c.name && c.value && !seen.has(c.name)) {
      seen.add(c.name);
      pairs.push(`${c.name}=${c.value}`);
    }
  };

  // 1. 如果有 target.url，尝试按 target.url 获取全量 Cookie
  if (target.url) {
    try {
      const list = await chrome.cookies.getAll({ url: target.url });
      if (list && list.length > 0) list.forEach(addCookie);
    } catch (e) {}

    // 如果是 http://，尝试按 https:// 镜像读取（解决 Chrome 阻止给 HTTP URL 返回 Secure Cookie 的问题）
    if (target.url.startsWith('http://')) {
      try {
        const httpsUrl = target.url.replace(/^http:\/\//, 'https://');
        const list = await chrome.cookies.getAll({ url: httpsUrl });
        if (list && list.length > 0) list.forEach(addCookie);
      } catch (e) {}
    }
  }

  // 2. 针对 BAIGE_* 槽位，做根域和 SSO 凭据兜底
  if (target.slot.startsWith('BAIGE_')) {
    try {
      const u = new URL(target.url);
      const hostCookies = await chrome.cookies.getAll({ domain: u.hostname });
      if (hostCookies && hostCookies.length > 0) hostCookies.forEach(addCookie);
    } catch (e) {}

    // 从 .ke.com / .test.ke.com 捞取 SSO 鉴权凭证
    const hasCoreAuth = pairs.some((p) => p.startsWith('security_ticket=') || p.startsWith('security_ticket_test=') || p.startsWith('lianjia_token='));
    if (!hasCoreAuth) {
      try {
        const rootDomain = target.slot === 'BAIGE_TEST' ? 'test.ke.com' : 'ke.com';
        const rootCookies = await chrome.cookies.getAll({ domain: rootDomain });
        const coreNames = [
          'security_ticket', 'security_ticket_test', 'login_ucid', 'lianjia_token',
          'lianjia_uuid', 'lianjia_ssid', 'prd-assistant-token-prod', 'crosSdkDT2019DeviceId',
        ];
        if (rootCookies && rootCookies.length > 0) {
          rootCookies.filter((c) => coreNames.includes(c.name)).forEach(addCookie);
        }
      } catch (e) {}
    }
  }

  // 3. 兜底按 target.cookieNames 单独读取
  if (target.cookieNames && target.cookieNames.length > 0) {
    for (const name of target.cookieNames) {
      if (!seen.has(name)) {
        try {
          const cookie = await chrome.cookies.get({ url: target.url, name });
          if (cookie && cookie.value) addCookie(cookie);
        } catch (e) {}
      }
    }
  }

  return pairs;
}

async function checkHasAnyCookie(target) {
  const pairs = await extractCookiesForSlot(target);
  return pairs.length > 0;
}

async function keepAliveScsTargets() {
  for (const target of SCS_ALLOWED_TARGETS) {
    if (!target.probeUrl) continue;
    try {
      const hasCookie = await checkHasAnyCookie(target);
      if (!hasCookie) continue;
      const isPost = target.probeMethod === 'POST';
      await fetch(target.probeUrl, {
        method: isPost ? 'POST' : 'GET',
        credentials: 'include',
        headers: {
          'Accept': 'application/json, text/plain, */*',
          ...(isPost ? { 'Content-Type': 'application/json;charset=UTF-8' } : {})
        },
        ...(isPost ? { body: target.probeBody } : {})
      });
    } catch (e) {
      // ignore
    }
  }
}

async function handleFetchScsTokens(requestedSlots) {
  const result = {};
  for (const target of SCS_ALLOWED_TARGETS) {
    if (requestedSlots && requestedSlots.length > 0 && !requestedSlots.includes(target.slot)) {
      continue;
    }
    const pairs = await extractCookiesForSlot(target);
    result[target.slot] = pairs.length > 0 ? pairs.join('; ') : null;
  }
  return result;
}

setInterval(sendHeartbeats, HEARTBEAT_INTERVAL_MS);

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);
init();

// Support external messages from gateway page
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.action === "exportCookies") {
    const domain = msg.domain || "";
    const gatewayUrl = (msg.gatewayUrl || DEFAULT_GATEWAY_URL).replace(/\/$/, "");
    chrome.cookies.getAll({ domain }, async (cookies) => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      if (!cookies || cookies.length === 0) {
        sendResponse({ ok: false, error: "未找到该域名的 cookie" });
        return;
      }
      try {
        const resp = await fetch(`${gatewayUrl}/v1/cookies/import`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            domain,
            cookies: cookies.map((c) => ({
              domain: c.domain,
              path: c.path,
              name: c.name,
              value: c.value,
              secure: c.secure,
              httponly: c.httpOnly,
              expires: c.expirationDate || 0,
            })),
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok) {
          sendResponse({ ok: true, count: data.count, file_path: data.file_path });
        } else {
          sendResponse({ ok: false, error: data.error?.message || "导出失败" });
        }
      } catch {
        sendResponse({ ok: false, error: "无法连接到网关，请检查Shrimp 服务地址" });
      }
    });
    return true;
  }
  return false;
});

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (msg && (msg.action === "syncGatewayUrl" || msg.type === "SET_GATEWAY_URL")) {
    const gatewayUrl = msg.gatewayUrl || msg.url;
    if (gatewayUrl) {
      chrome.storage.local.set({ gatewayUrl }, () => {
        init();
        sendResponse({ ok: true, gatewayUrl });
      });
      return true;
    }
  }

  if (msg && msg.action === "getCookies") {
    const domain = msg.domain || "";
    chrome.cookies.getAll({ domain }, (cookies) => {
      if (chrome.runtime.lastError) {
        sendResponse({ error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ cookies });
      }
    });
    return true;
  }

  if (msg && msg.action === "GET_TOKENS") {
    handleFetchScsTokens(msg.slots)
      .then((tokens) => sendResponse({ success: true, data: tokens }))
      .catch((err) => sendResponse({ success: false, error: err && err.message }));
    return true;
  }

  sendResponse({ error: "unknown action" });
  return false;
});
