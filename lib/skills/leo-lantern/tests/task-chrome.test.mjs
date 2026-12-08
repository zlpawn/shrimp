import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanupTaskTabsOnEnd,
  closeTaskPlaceholder,
  closeTaskTab,
  createOrNavigateTaskTab,
  ensureRecoverableTaskResources,
  ensureTaskWindow,
  findOrCreateDedicatedTaskTab,
  moveTabToTaskGroup,
  navigateTaskTab,
  resolveChromeTaskTab,
  ungroupTaskGroup,
} from "../../../../extensions/leo-cookie-txt-locally/task-chrome.mjs";

function chromeApi({ tabs = [], windows = [] } = {}) {
  const liveTabs = new Map(tabs.map((tab) => [tab.id, { ...tab }]));
  const liveWindows = new Map(windows.map((win) => [win.id, { ...win }]));
  const calls = [];
  let nextTabId = 100;
  let nextGroupId = 200;
  let nextWindowId = 300;

  return {
    calls,
    tabs: {
      async query() {
        return [...liveTabs.values()];
      },
      async get(tabId) {
        const tab = liveTabs.get(Number(tabId));
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        return { ...tab };
      },
      async update(tabId, patch) {
        calls.push(["tabs.update", Number(tabId), patch]);
        const tab = liveTabs.get(Number(tabId));
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        Object.assign(tab, patch);
        return { ...tab };
      },
      async create(patch) {
        calls.push(["tabs.create", patch]);
        const tab = { id: nextTabId++, windowId: patch.windowId, groupId: -1, url: patch.url };
        liveTabs.set(tab.id, tab);
        return { ...tab };
      },
      async remove(tabId) {
        calls.push(["tabs.remove", Number(tabId)]);
        if (!liveTabs.has(Number(tabId))) throw new Error(`No tab with id: ${tabId}`);
        liveTabs.delete(Number(tabId));
      },
      async group({ groupId, createProperties, tabIds }) {
        const id = groupId ?? nextGroupId++;
        for (const tabId of tabIds) {
          liveTabs.get(tabId).groupId = id;
        }
        calls.push(["tabs.group", id, createProperties || null, [...tabIds]]);
        return id;
      },
    },
    windows: {
      async getAll() {
        return [...liveWindows.values()];
      },
      async get(windowId) {
        const win = liveWindows.get(Number(windowId));
        if (!win) throw new Error(`No window with id: ${windowId}`);
        return { ...win };
      },
      async getCurrent() {
        const current = [...liveWindows.values()][0];
        if (!current) throw new Error("No current window");
        return { ...current };
      },
      async create(patch) {
        calls.push(["windows.create", patch]);
        const win = { id: nextWindowId++, ...patch };
        liveWindows.set(win.id, win);
        return { ...win };
      },
      async update() {},
    },
    tabGroups: {
      async update(groupId, patch) {
        const groupIsLive = [...liveTabs.values()].some((tab) => tab.groupId === groupId);
        if (!groupIsLive) throw new Error(`No group with id: ${groupId}`);
        calls.push(["tabGroups.update", groupId, patch]);
        return { id: groupId, ...patch };
      },
    },
  };
}

function chromeApiWithUpdateFailure() {
  const api = chromeApi({
    windows: [{ id: 9 }],
    tabs: [{ id: 19, windowId: 9, groupId: 29, url: "https://before.example" }],
  });
  api.tabs.update = async (tabId, patch) => {
    api.calls.push(["tabs.update", Number(tabId), patch]);
    throw new Error("navigation blocked");
  };
  return api;
}

test("stale claimed tab is replaced instead of navigated", async () => {
  const api = chromeApi({ windows: [{ id: 4 }] });
  const result = await createOrNavigateTaskTab(
    {
      url: "https://example.com",
      action: "navigate-claimed",
      claimedTabId: 99,
      windowId: 4,
      groupId: null,
    },
    api
  );

  assert.equal(result.reused, false);
  assert.equal(result.tabId, 100);
  assert.equal(api.calls.some(([name]) => name === "tabs.update"), false);
  assert.deepEqual(api.calls[0], [
    "tabs.create",
    { windowId: 4, url: "https://example.com", active: false },
  ]);
});

test("a non-missing navigation failure does not create a replacement tab", async () => {
  const api = chromeApiWithUpdateFailure();
  await assert.rejects(
    () =>
      createOrNavigateTaskTab(
        {
          url: "https://example.com",
          action: "navigate-claimed",
          claimedTabId: 19,
          windowId: 9,
          groupId: 29,
        },
        api
      ),
    /navigation blocked/
  );
  assert.equal(api.calls.some(([name]) => name === "tabs.create"), false);
});

test("Chrome task resolver rejects an existing tab before callers mutate it", async () => {
  const api = chromeApi({
    windows: [{ id: 1 }],
    tabs: [
      { id: 10, windowId: 1, groupId: 7 },
      { id: 11, windowId: 1, groupId: -1 },
    ],
  });

  await assert.rejects(
    () =>
      resolveChromeTaskTab(
        {
          task: { taskId: "shared", sameWindow: true, windowId: 1, groupId: 7, claimedTabId: 10 },
          explicitTabId: 11,
        },
        api
      ),
    (err) => err.code === "tab_outside_task"
  );
  assert.deepEqual(api.calls, []);
});

test("Chrome task resolver clears stale claim and accepts another owned tab", async () => {
  const api = chromeApi({
    windows: [{ id: 2 }],
    tabs: [{ id: 12, windowId: 2, groupId: 8 }],
  });

  const result = await resolveChromeTaskTab(
    {
      task: { taskId: "dedicated", sameWindow: false, windowId: 2, groupId: 8, claimedTabId: 98 },
      explicitTabId: 12,
    },
    api
  );
  assert.equal(result.tabId, 12);
  assert.equal(result.task.claimedTabId, null);
});

test("navigate rejects an outside tab without calling Chrome update", async () => {
  const api = chromeApi({
    windows: [{ id: 3 }],
    tabs: [
      { id: 13, windowId: 3, groupId: 9 },
      { id: 14, windowId: 3, groupId: -1 },
    ],
  });

  await assert.rejects(
    () =>
      navigateTaskTab(
        {
          task: { taskId: "shared", sameWindow: true, windowId: 3, groupId: 9, claimedTabId: 13 },
          explicitTabId: 14,
          url: "https://example.com",
        },
        api
      ),
    (err) => err.code === "tab_outside_task"
  );
  assert.equal(api.calls.some(([name]) => name === "tabs.update"), false);
});

test("close rejects an outside tab and clears the claim after a valid close", async () => {
  const task = { taskId: "dedicated", sameWindow: false, windowId: 5, groupId: 15, claimedTabId: 16 };
  const api = chromeApi({
    windows: [{ id: 5 }],
    tabs: [
      { id: 16, windowId: 5, groupId: 15 },
      { id: 17, windowId: 6, groupId: -1 },
    ],
  });

  await assert.rejects(
    () => closeTaskTab({ task, explicitTabId: 17 }, api),
    (err) => err.code === "tab_outside_task"
  );
  assert.equal(api.calls.some(([name]) => name === "tabs.remove"), false);

  const result = await closeTaskTab({ task, explicitTabId: 16 }, api);
  assert.equal(result.tabId, 16);
  assert.equal(result.task.claimedTabId, null);
  assert.deepEqual(api.calls.at(-1), ["tabs.remove", 16]);
});

test("missing dedicated task window is recreated with a grouped claimed tab", async () => {
  const api = chromeApi();
  const recovered = await ensureRecoverableTaskResources(
    {
      taskId: "dedicated-missing",
      sameWindow: false,
      windowId: null,
      groupId: null,
      claimedTabId: null,
    },
    { focus: false },
    api
  );

  assert.equal(recovered.sameWindow, false);
  assert.equal(recovered.windowId, 300);
  assert.equal(recovered.groupId, 200);
  assert.equal(recovered.claimedTabId, 100);
  assert.deepEqual(api.calls[0], [
    "windows.create",
    { focused: false, type: "normal", url: "about:blank" },
  ]);
});

test("missing shared task window creates a new grouped claim without claiming user tabs", async () => {
  const api = chromeApi({
    windows: [{ id: 8 }],
    tabs: [{ id: 18, windowId: 8, groupId: -1 }],
  });
  const recovered = await ensureRecoverableTaskResources(
    {
      taskId: "shared-missing",
      sameWindow: true,
      windowId: null,
      groupId: null,
      claimedTabId: null,
    },
    {},
    api
  );

  assert.equal(recovered.sameWindow, true);
  assert.equal(recovered.windowId, 8);
  assert.equal(recovered.groupId, 200);
  assert.equal(recovered.claimedTabId, 100);
  assert.deepEqual(api.calls.find(([name]) => name === "tabs.group"), [
    "tabs.group",
    200,
    { windowId: 8 },
    [100],
  ]);
  assert.equal(api.calls.some(([name, , , tabIds]) => name === "tabs.group" && tabIds?.includes(18)), false);
});

test("missing claim in a live task group is recreated and claimed", async () => {
  const api = chromeApi({
    windows: [{ id: 10 }],
    tabs: [{ id: 20, windowId: 10, groupId: 30 }],
  });
  const recovered = await ensureRecoverableTaskResources(
    {
      taskId: "missing-claim",
      sameWindow: true,
      windowId: 10,
      groupId: 30,
      claimedTabId: null,
      title: "Task",
      color: "blue",
    },
    {},
    api
  );
  assert.equal(recovered.windowId, 10);
  assert.equal(recovered.groupId, 30);
  assert.equal(recovered.claimedTabId, 100);
  assert.deepEqual(api.calls.find(([name]) => name === "tabGroups.update"), [
    "tabGroups.update",
    30,
    { title: "Task", color: "blue", collapsed: false },
  ]);
});

test("missing group in a dedicated task window is recreated around the live claim", async () => {
  const api = chromeApi({
    windows: [{ id: 12 }],
    tabs: [{ id: 13, windowId: 12, groupId: -1 }],
  });
  const recovered = await ensureRecoverableTaskResources(
    {
      taskId: "missing-group",
      sameWindow: false,
      windowId: 12,
      groupId: 45,
      claimedTabId: 13,
      title: "Task",
      color: "blue",
    },
    {},
    api
  );

  assert.equal(recovered.windowId, 12);
  assert.equal(recovered.groupId, 200);
  assert.equal(recovered.claimedTabId, 13);
  assert.equal(api.calls.some(([name]) => name === "tabs.create"), false);
  assert.deepEqual(api.calls.find(([name]) => name === "tabs.group"), [
    "tabs.group",
    200,
    { windowId: 12 },
    [13],
  ]);
  assert.deepEqual(api.calls.find(([name]) => name === "tabGroups.update"), [
    "tabGroups.update",
    200,
    { title: "Task", color: "blue", collapsed: false },
  ]);
});

const removedTabs = (api) => api.calls.filter(([name]) => name === "tabs.remove").map(([, id]) => id);

test("closeTaskPlaceholder closes the task's untouched blank tab", async () => {
  const api = chromeApi({ tabs: [{ id: 5, windowId: 1, url: "about:blank" }] });
  assert.equal(await closeTaskPlaceholder({ placeholderTabId: 5 }, {}, api), true);
  assert.deepEqual(removedTabs(api), [5]);
});

test("closeTaskPlaceholder keeps a placeholder that was navigated or is navigating", async () => {
  const api = chromeApi({
    tabs: [
      { id: 5, windowId: 1, url: "https://example.com/" },
      { id: 6, windowId: 1, url: "about:blank", pendingUrl: "https://example.com/" },
    ],
  });
  assert.equal(await closeTaskPlaceholder({ placeholderTabId: 5 }, {}, api), false);
  assert.equal(await closeTaskPlaceholder({ placeholderTabId: 6 }, {}, api), false);
  assert.deepEqual(removedTabs(api), []);
});

test("closeTaskPlaceholder keeps the tab being claimed", async () => {
  const api = chromeApi({ tabs: [{ id: 5, windowId: 1, url: "about:blank" }] });
  assert.equal(await closeTaskPlaceholder({ placeholderTabId: 5 }, { keepTabId: 5 }, api), false);
  assert.deepEqual(removedTabs(api), []);
});

test("closeTaskPlaceholder never closes a blank tab the task did not open", async () => {
  const api = chromeApi({ tabs: [{ id: 5, windowId: 1, url: "about:blank" }] });
  assert.equal(await closeTaskPlaceholder({ claimedTabId: 5 }, {}, api), false);
  assert.equal(await closeTaskPlaceholder(null, {}, api), false);
  assert.deepEqual(removedTabs(api), []);
});

test("closeTaskPlaceholder tolerates a placeholder that is already gone", async () => {
  const api = chromeApi({ tabs: [] });
  assert.equal(await closeTaskPlaceholder({ placeholderTabId: 5 }, {}, api), false);
});

test("ensureRecoverableTaskResources records the blank tab it creates as the placeholder", async () => {
  const api = chromeApi({ windows: [{ id: 1 }] });
  const recovered = await ensureRecoverableTaskResources(
    { title: "Task", color: "blue", sameWindow: false, windowId: 1, groupId: null, claimedTabId: null },
    {},
    api
  );
  assert.equal(recovered.placeholderTabId, recovered.claimedTabId);
});

test("ensureTaskWindow defaults to dedicated window (sameWindow: false)", async () => {
  const api = chromeApi({ windows: [{ id: 1 }] });
  const windowId = await ensureTaskWindow({}, api);
  assert.equal(windowId, 300);
  assert.deepEqual(api.calls[0], [
    "windows.create",
    { focused: false, type: "normal", url: "about:blank" },
  ]);
});

test("ensureTaskWindow with sameWindow: true returns current window", async () => {
  const api = chromeApi({ windows: [{ id: 1 }] });
  const windowId = await ensureTaskWindow({ sameWindow: true }, api);
  assert.equal(windowId, 1);
  assert.equal(api.calls.length, 0);
});

test("ensureTaskWindow reuses an existing dedicated windowId when still open", async () => {
  const api = chromeApi({ windows: [{ id: 1 }, { id: 77 }] });
  const windowId = await ensureTaskWindow({ sameWindow: false, windowId: 77 }, api);
  assert.equal(windowId, 77);
  assert.equal(api.calls.some(([name]) => name === "windows.create"), false);
});

test("findOrCreateDedicatedTaskTab reuses an existing blank tab or creates a new tab in the dedicated window", async () => {
  const withBlank = chromeApi({
    windows: [{ id: 77 }],
    tabs: [
      { id: 10, windowId: 77, url: "https://x.com/home", groupId: -1 },
      { id: 11, windowId: 77, url: "about:blank", groupId: -1 },
    ],
  });
  const reused = await findOrCreateDedicatedTaskTab({ windowId: 77 }, withBlank);
  assert.equal(reused.tabId, 11);
  assert.equal(reused.reusedBlank, true);
  assert.equal(withBlank.calls.some(([name]) => name === "tabs.create"), false);

  const withoutBlank = chromeApi({
    windows: [{ id: 77 }],
    tabs: [{ id: 10, windowId: 77, url: "https://x.com/home", groupId: -1 }],
  });
  const created = await findOrCreateDedicatedTaskTab({ windowId: 77 }, withoutBlank);
  assert.equal(created.tabId, 100);
  assert.equal(created.reusedBlank, false);
  assert.deepEqual(withoutBlank.calls[0], [
    "tabs.create",
    { windowId: 77, url: "about:blank", active: false },
  ]);
});

test("closeTaskPlaceholder preserves sole remaining blank tab in reusable dedicated window", async () => {
  const singleTabApi = chromeApi({
    windows: [{ id: 77 }],
    tabs: [{ id: 5, windowId: 77, url: "about:blank" }],
  });
  assert.equal(
    await closeTaskPlaceholder({ placeholderTabId: 5 }, { preserveLastTabInWindow: true }, singleTabApi),
    false
  );
  assert.deepEqual(removedTabs(singleTabApi), []);

  const multiTabApi = chromeApi({
    windows: [{ id: 77 }],
    tabs: [
      { id: 5, windowId: 77, url: "about:blank" },
      { id: 6, windowId: 77, url: "https://x.com" },
    ],
  });
  assert.equal(
    await closeTaskPlaceholder({ placeholderTabId: 5 }, { preserveLastTabInWindow: true }, multiTabApi),
    true
  );
  assert.deepEqual(removedTabs(multiTabApi), [5]);
});

test("ungroupTaskGroup ungroups all tabs belonging to the task group", async () => {
  const api = chromeApi({
    windows: [{ id: 77 }],
    tabs: [
      { id: 10, windowId: 77, groupId: 55 },
      { id: 11, windowId: 77, groupId: 55 },
      { id: 12, windowId: 77, groupId: -1 },
    ],
  });
  api.tabs.ungroup = async (tabIds) => {
    api.calls.push(["tabs.ungroup", [...tabIds]]);
    for (const id of tabIds) {
      const tab = await api.tabs.get(id);
      tab.groupId = -1;
    }
  };
  assert.equal(await ungroupTaskGroup(55, api), true);
  assert.deepEqual(api.calls.at(-1), ["tabs.ungroup", [10, 11]]);
});

test("cleanupTaskTabsOnEnd closes navigated task tabs and creates one blank keep-alive tab in dedicated window", async () => {
  const api = chromeApi({
    windows: [{ id: 1 }, { id: 77 }],
    tabs: [
      { id: 10, windowId: 77, url: "https://example.com/" },
      { id: 11, windowId: 77, url: "https://x.com/home" },
    ],
  });
  const res = await cleanupTaskTabsOnEnd(
    {
      task: { sameWindow: false, windowId: 77, createdTabIds: [10, 11] },
      closeTabs: true,
      closeWindow: false,
    },
    api
  );
  assert.equal(res.closedWindow, false);
  assert.equal(res.keptBlankTabId, 100);
  assert.deepEqual(res.closedTabs, [10, 11]);
  assert.deepEqual(api.calls[0], [
    "tabs.create",
    { windowId: 77, url: "about:blank", active: false },
  ]);
  assert.deepEqual(removedTabs(api), [10, 11]);
});

test("cleanupTaskTabsOnEnd never closes user-claimed tabs in shared or dedicated windows", async () => {
  const api = chromeApi({
    windows: [{ id: 1 }],
    tabs: [
      { id: 20, windowId: 1, url: "https://user-page.example/" },
      { id: 21, windowId: 1, url: "https://task-created.example/" },
    ],
  });
  const res = await cleanupTaskTabsOnEnd(
    {
      task: { sameWindow: true, windowId: 1, claimedTabId: 20, createdTabIds: [21] },
      closeTabs: true,
    },
    api
  );
  assert.deepEqual(res.closedTabs, [21]);
  assert.deepEqual(removedTabs(api), [21]);
  assert.ok(await api.tabs.get(20));
});

test("cleanupTaskTabsOnEnd respects --close-window only when another window remains", async () => {
  const multiWinApi = chromeApi({
    windows: [{ id: 1 }, { id: 77 }],
    tabs: [{ id: 10, windowId: 77, url: "https://example.com/" }],
  });
  multiWinApi.windows.remove = async (id) => {
    multiWinApi.calls.push(["windows.remove", id]);
  };
  const closed = await cleanupTaskTabsOnEnd(
    {
      task: { sameWindow: false, windowId: 77, createdTabIds: [10] },
      closeTabs: true,
      closeWindow: true,
    },
    multiWinApi
  );
  assert.equal(closed.closedWindow, true);
  assert.deepEqual(multiWinApi.calls.at(-1), ["windows.remove", 77]);

  const soleWinApi = chromeApi({
    windows: [{ id: 77 }],
    tabs: [{ id: 10, windowId: 77, url: "https://example.com/" }],
  });
  soleWinApi.windows.remove = async (id) => {
    soleWinApi.calls.push(["windows.remove", id]);
  };
  const kept = await cleanupTaskTabsOnEnd(
    {
      task: { sameWindow: false, windowId: 77, createdTabIds: [10] },
      closeTabs: true,
      closeWindow: true,
    },
    soleWinApi
  );
  assert.equal(kept.closedWindow, false);
  assert.equal(kept.keptBlankTabId, 100);
  assert.equal(soleWinApi.calls.some(([name]) => name === "windows.remove"), false);
});

test("moveTabToTaskGroup refuses cross-window move by default so user tabs are never stolen", async () => {
  const api = chromeApi({
    windows: [{ id: 1 }, { id: 77 }],
    tabs: [
      { id: 10, windowId: 1, groupId: -1, url: "https://linux.do/t/123" },
      { id: 20, windowId: 77, groupId: 50, url: "about:blank" },
    ],
  });
  api.tabs.move = async (tabId, patch) => {
    api.calls.push(["tabs.move", Number(tabId), patch]);
  };
  api.tabs.ungroup = async (tabId) => {
    api.calls.push(["tabs.ungroup", tabId]);
  };

  await assert.rejects(
    () => moveTabToTaskGroup({ tabId: 10, groupId: 50, windowId: 77 }, api),
    (err) => err.code === "tab_in_other_window" && err.tabWindowId === 1 && err.taskWindowId === 77
  );
  assert.equal(api.calls.some(([name]) => name === "tabs.move"), false);
  assert.equal(api.calls.some(([name]) => name === "tabs.group"), false);
  assert.equal(api.calls.some(([name]) => name === "tabs.ungroup"), false);
});

test("moveTabToTaskGroup moves across windows only when allowCrossWindow is true and allows same-window claim", async () => {
  const api = chromeApi({
    windows: [{ id: 1 }, { id: 77 }],
    tabs: [
      { id: 10, windowId: 1, groupId: -1, url: "https://linux.do/t/123" },
      { id: 21, windowId: 77, groupId: -1, url: "https://linux.do/latest" },
    ],
  });
  api.tabs.move = async (tabId, patch) => {
    api.calls.push(["tabs.move", Number(tabId), patch]);
  };

  // Same-window claim succeeds without allowCrossWindow and without calling tabs.move
  const sameWin = await moveTabToTaskGroup({ tabId: 21, groupId: 50, windowId: 77 }, api);
  assert.equal(sameWin.tabId, 21);
  assert.equal(sameWin.windowId, 77);
  assert.equal(api.calls.some(([name]) => name === "tabs.move"), false);

  // Explicit allowCrossWindow moves tab across windows
  const moved = await moveTabToTaskGroup(
    { tabId: 10, groupId: 50, windowId: 77, allowCrossWindow: true },
    api
  );
  assert.equal(moved.tabId, 10);
  assert.equal(moved.windowId, 77);
  assert.deepEqual(
    api.calls.find(([name]) => name === "tabs.move"),
    ["tabs.move", 10, { windowId: 77, index: -1 }]
  );
});
