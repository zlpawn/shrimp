import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const GEMINI_SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_ENTRIES = 4096;

// callId -> { sig, ts }
const cache = new Map();
let loadedFromDisk = false;
let persistTimer = null;

export function getThoughtSignatureStoragePath(env = process.env) {
  if (env.GATEWAY_CONFIG_FILE) {
    return join(dirname(env.GATEWAY_CONFIG_FILE), "gemini-thought-signatures.json");
  }
  if (env.GATEWAY_DATA_DIR) {
    return join(env.GATEWAY_DATA_DIR, "gemini-thought-signatures.json");
  }
  return join(homedir(), ".shrimp", "providers", "gemini", "thought-signatures.json");
}

function loadFromDisk() {
  if (loadedFromDisk) return;
  loadedFromDisk = true;
  try {
    const filePath = getThoughtSignatureStoragePath();
    if (!existsSync(filePath)) return;
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    const now = Date.now();
    for (const [callId, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry.sig !== "string" || typeof entry.ts !== "number") continue;
      if (now - entry.ts > TTL_MS) continue;
      cache.set(callId, { sig: entry.sig, ts: entry.ts });
    }
  } catch {
    // Ignore read/parse errors silently
  }
}

export function saveThoughtSignaturesToDisk() {
  try {
    const filePath = getThoughtSignatureStoragePath();
    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const now = Date.now();
    const out = {};
    for (const [callId, entry] of cache) {
      if (now - entry.ts <= TTL_MS) {
        out[callId] = entry;
      }
    }
    writeFileSync(filePath, JSON.stringify(out, null, 2), "utf8");
  } catch {
    // Ignore write errors silently
  }
}

function scheduleSaveToDisk() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    saveThoughtSignaturesToDisk();
  }, 200);
  if (typeof persistTimer.unref === "function") {
    persistTimer.unref();
  }
}

function pruneCache(now) {
  for (const [key, entry] of cache) {
    if (now - entry.ts > TTL_MS) {
      cache.delete(key);
    }
  }
  while (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

export function extractOpenAIChatThoughtSignature(node) {
  if (!node || typeof node !== "object") return "";
  const candidates = [
    node.extra_content?.google?.thought_signature,
    node.extra_content?.google?.thoughtSignature,
    node.extra_content?.thought_signature,
    node.thought_signature,
    node.thoughtSignature,
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

export function isGeminiOpenAIChatTarget(provider, resolvedModel) {
  const baseUrl = String(provider?.base_url || provider?.baseUrl || "").toLowerCase();
  if (
    baseUrl.includes("generativelanguage.googleapis.com") ||
    baseUrl.includes("aiplatform.googleapis.com")
  ) {
    return true;
  }
  const model = String(resolvedModel || "").trim().toLowerCase();
  return /(^|\/)gemini[-_]/.test(model);
}

export function cacheThoughtSignature(callId, signature) {
  loadFromDisk();
  const id = String(callId || "").trim();
  const sig = typeof signature === "string" ? signature.trim() : "";
  if (!id || !sig || sig === GEMINI_SKIP_THOUGHT_SIGNATURE) return;
  const now = Date.now();
  cache.delete(id);
  cache.set(id, { sig, ts: now });
  if (cache.size > MAX_ENTRIES) {
    pruneCache(now);
  }
  scheduleSaveToDisk();
}

export function getThoughtSignature(callId) {
  loadFromDisk();
  const id = String(callId || "").trim();
  if (!id) return null;
  const entry = cache.get(id);
  if (!entry) return null;
  if (Date.now() - entry.ts > TTL_MS) {
    cache.delete(id);
    return null;
  }
  return entry.sig;
}

export function attachOpenAIChatThoughtSignature(
  toolCall,
  { provider = null, model = "", isFirstInTurn = true } = {},
) {
  if (!toolCall || typeof toolCall !== "object") return toolCall;
  const existing = extractOpenAIChatThoughtSignature(toolCall);
  if (existing) {
    if (toolCall.id) cacheThoughtSignature(toolCall.id, existing);
    return toolCall;
  }

  const cached = getThoughtSignature(toolCall.id);
  const sig =
    cached ||
    (isFirstInTurn && isGeminiOpenAIChatTarget(provider, model)
      ? GEMINI_SKIP_THOUGHT_SIGNATURE
      : "");
  if (!sig) return toolCall;

  toolCall.extra_content = {
    ...(toolCall.extra_content && typeof toolCall.extra_content === "object"
      ? toolCall.extra_content
      : {}),
    google: {
      ...(toolCall.extra_content?.google && typeof toolCall.extra_content.google === "object"
        ? toolCall.extra_content.google
        : {}),
      thought_signature: sig,
    },
  };
  return toolCall;
}

export function _clearThoughtSignatureCache() {
  cache.clear();
  loadedFromDisk = true;
}
