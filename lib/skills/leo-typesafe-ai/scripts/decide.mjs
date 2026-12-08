#!/usr/bin/env node

import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const PROVIDERS = Object.freeze({
  openrouter: Object.freeze({
    endpoint: "https://openrouter.ai/api/v1/systemone",
    model: "jev-latest",
    keyEnvs: ["LEO_TYPESAFE_API_KEY", "OPENROUTER_API_KEY"],
    authScheme: "bearer",
    inputField: "state",
  }),
  typesafe: Object.freeze({
    endpoint: "https://api.typesafe.ai/v1/systemone",
    model: "jev-latest",
    keyEnvs: ["LEO_TYPESAFE_API_KEY", "TYPESAFE_API_KEY"],
    authScheme: "bearer",
    inputField: "state",
  }),
  gemini: Object.freeze({
    endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
    model: "gemini-decision-1",
    keyEnvs: ["LEO_TYPESAFE_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"],
    authScheme: "x-goog-api-key",
    inputField: "input",
    keychain: Object.freeze({
      service: "gemini-api",
      account: "api-key",
    }),
  }),
});

const PROVIDER_ALIASES = Object.freeze({
  google: "gemini",
});

const TRANSIENT_STATUSES = new Set([429, 502, 503, 524, 529]);

export function parseArgs(argv) {
  const args = {
    provider: "openrouter",
    timeoutMs: 30_000,
    retries: 1,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = argv[i + 1];
    const requireValue = () => {
      if (!next || next.startsWith("--")) throw new Error(`Missing value for ${token}`);
      i += 1;
      return next;
    };

    if (token === "--provider") args.provider = requireValue();
    else if (token === "--url") args.url = requireValue();
    else if (token === "--model") args.model = requireValue();
    else if (token === "--api-key-env") args.apiKeyEnv = requireValue();
    else if (token === "--input") args.input = requireValue();
    else if (token === "--timeout-ms") args.timeoutMs = parsePositiveInteger(requireValue(), token);
    else if (token === "--retries") args.retries = parseNonNegativeInteger(requireValue(), token);
    else if (token === "--dry-run") args.dryRun = true;
    else if (token === "--help" || token === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${token}`);
  }

  return args;
}

function parsePositiveInteger(value, option) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${option} must be a positive integer`);
  return parsed;
}

function parseNonNegativeInteger(value, option) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${option} must be a non-negative integer`);
  return parsed;
}

const GO_KEYRING_BASE64_PREFIX = "go-keyring-base64:";

export function decodeKeychainSecret(rawSecret) {
  const secret = String(rawSecret || "").trim();
  if (!secret) return "";
  if (secret.startsWith(GO_KEYRING_BASE64_PREFIX)) {
    return Buffer.from(secret.slice(GO_KEYRING_BASE64_PREFIX.length), "base64")
      .toString("utf-8")
      .trim();
  }
  return secret;
}

export function readMacosKeychainSecret({ service, account }) {
  if (process.platform !== "darwin") return "";
  try {
    const raw = execFileSync(
      "security",
      ["find-generic-password", "-s", service, "-a", account, "-w"],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return decodeKeychainSecret(raw);
  } catch {
    return "";
  }
}

export function resolveProviderConfig(args, env = process.env, options = {}) {
  const rawProvider = String(args.provider || "openrouter").toLowerCase();
  const provider = PROVIDER_ALIASES[rawProvider] || rawProvider;
  const preset = PROVIDERS[provider];

  if (!preset && provider !== "custom") {
    throw new Error(`Unsupported provider '${rawProvider}'. Use openrouter, typesafe, gemini, or custom.`);
  }

  const endpoint = args.url || preset?.endpoint;
  if (!endpoint) throw new Error("Custom provider requires --url");

  let parsedUrl;
  try {
    parsedUrl = new URL(endpoint);
  } catch {
    throw new Error(`Invalid endpoint URL: ${endpoint}`);
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.hostname !== "127.0.0.1" && parsedUrl.hostname !== "localhost") {
    throw new Error("Decision endpoint must use HTTPS unless it is localhost");
  }

  const keyEnvs = args.apiKeyEnv
    ? [args.apiKeyEnv]
    : (preset?.keyEnvs || ["LEO_TYPESAFE_API_KEY"]);
  const apiKeyEnv = keyEnvs.find((name) => env[name]);
  let apiKey = apiKeyEnv ? env[apiKeyEnv] : "";
  let keySource = apiKey ? "env" : "unset";

  if (!apiKey && !args.apiKeyEnv && preset?.keychain) {
    const readKeychain = options.readKeychain || readMacosKeychainSecret;
    const keychainSecret = readKeychain(preset.keychain);
    if (keychainSecret) {
      apiKey = keychainSecret;
      keySource = `keychain:${preset.keychain.service}`;
    }
  }

  return {
    provider,
    endpoint: parsedUrl.toString(),
    model: args.model || preset?.model || "jev-latest",
    authScheme: preset?.authScheme || "bearer",
    inputField: preset?.inputField || "state",
    keychain: preset?.keychain || null,
    apiKey,
    apiKeyEnv: apiKeyEnv || keyEnvs[0],
    keySource,
    acceptedKeyEnvs: keyEnvs,
  };
}

function isValidContextValue(value) {
  return typeof value === "string" || Array.isArray(value) || isPlainObject(value);
}

export function validateRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Request must be a JSON object");
  }
  const hasState = input.state !== undefined;
  const hasInput = input.input !== undefined;
  if (!hasState && !hasInput) {
    throw new Error("Request.state (or Request.input) must be a string, object, or array");
  }
  if ((hasState && !isValidContextValue(input.state)) || (hasInput && !isValidContextValue(input.input))) {
    throw new Error("Request.state (or Request.input) must be a string, object, or array");
  }
  if (!isPlainObject(input.questions) || Object.keys(input.questions).length === 0) {
    throw new Error("Request.questions must be a non-empty object");
  }

  for (const [id, question] of Object.entries(input.questions)) {
    if (!isPlainObject(question)) throw new Error(`Question '${id}' must be an object`);
    if (!["choice", "noul", "score"].includes(question.type)) {
      throw new Error(`Question '${id}' has unsupported type '${question.type}'`);
    }
    if (question.instructions === undefined || question.instructions === null) {
      throw new Error(`Question '${id}' requires instructions`);
    }
    if (question.type === "choice" && (!isPlainObject(question.criteria) || Object.keys(question.criteria).length < 2)) {
      throw new Error(`Choice question '${id}' requires at least two criteria options`);
    }
    if (question.type === "score" && (!Array.isArray(question.criteria) || question.criteria.length < 2)) {
      throw new Error(`Score question '${id}' requires at least two ordered criteria levels`);
    }
  }

  return input;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeGeminiInput(value) {
  if (typeof value === "string") return value;
  if (isPlainObject(value)) {
    if (typeof value.type === "string") return value;
    return JSON.stringify(value, null, 2);
  }
  if (Array.isArray(value)) {
    const looksLikeContentBlocks = value.every(
      (item) => isPlainObject(item) && typeof item.type === "string",
    );
    if (looksLikeContentBlocks) return value;
    return JSON.stringify(value, null, 2);
  }
  return value;
}

export function buildPayload(input, config, args = {}) {
  const validated = validateRequest(input);
  const inputField = config?.inputField || "state";
  const { state, input: rawInput, ...rest } = validated;
  const rawContext = inputField === "input"
    ? (rawInput !== undefined ? rawInput : state)
    : (state !== undefined ? state : rawInput);
  const contextValue = inputField === "input"
    ? normalizeGeminiInput(rawContext)
    : rawContext;

  return {
    ...rest,
    [inputField]: contextValue,
    model: args.model || validated.model || config.model,
  };
}

export async function readInput(inputPath, stdin = process.stdin) {
  if (inputPath) return JSON.parse(fs.readFileSync(inputPath, "utf-8"));
  if (stdin.isTTY) throw new Error("Provide --input request.json or pipe JSON through stdin");

  let raw = "";
  for await (const chunk of stdin) raw += chunk;
  if (!raw.trim()) throw new Error("No JSON received on stdin");
  return JSON.parse(raw);
}

export function buildAuthHeaders(config) {
  if (config.authScheme === "x-goog-api-key") {
    return { "x-goog-api-key": config.apiKey };
  }
  return { Authorization: `Bearer ${config.apiKey}` };
}

export function resolveProxyUrl(endpoint, env = process.env) {
  const target = new URL(endpoint);
  const noProxy = String(env.NO_PROXY || env.no_proxy || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const host = target.hostname.toLowerCase();
  if (noProxy.some((rule) => rule === "*" || host === rule || (rule.startsWith(".") && host.endsWith(rule)) || host.endsWith(`.${rule}`))) {
    return "";
  }
  if (target.protocol === "https:") {
    return env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || "";
  }
  return env.HTTP_PROXY || env.http_proxy || "";
}

async function fetchViaHttpProxy(endpoint, options, proxyUrl) {
  const target = new URL(endpoint);
  const proxy = new URL(proxyUrl);
  const targetPort = target.port || (target.protocol === "https:" ? 443 : 80);
  const proxyPort = proxy.port || (proxy.protocol === "https:" ? 443 : 80);
  const proxyAuth = proxy.username || proxy.password
    ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`
    : "";

  return new Promise((resolve, reject) => {
    const signal = options.signal;
    if (signal?.aborted) {
      reject(signal.reason || new DOMException("The operation was aborted.", "AbortError"));
      return;
    }

    let settled = false;
    let activeReq = null;
    let tunnelReq = null;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(val);
    };
    const onAbort = () => {
      tunnelReq?.destroy();
      activeReq?.destroy();
      finish(signal.reason || new DOMException("The operation was aborted.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const connectHeaders = { Host: `${target.hostname}:${targetPort}` };
    if (proxyAuth) connectHeaders["Proxy-Authorization"] = proxyAuth;

    tunnelReq = http.request({
      hostname: proxy.hostname,
      port: Number(proxyPort),
      method: "CONNECT",
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders,
    });

    tunnelReq.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode}`));
        return;
      }
      const req = https.request({
        hostname: target.hostname,
        port: Number(targetPort),
        path: `${target.pathname}${target.search}`,
        method: options.method || "POST",
        headers: options.headers,
        socket,
        servername: target.hostname,
      }, (resp) => {
        const chunks = [];
        resp.on("data", (chunk) => chunks.push(chunk));
        resp.on("end", () => {
          const textBody = Buffer.concat(chunks).toString("utf-8");
          finish(null, {
            ok: resp.statusCode >= 200 && resp.statusCode < 300,
            status: resp.statusCode,
            text: async () => textBody,
          });
        });
      });
      activeReq = req;
      req.on("error", (err) => finish(err));
      if (options.body) req.write(options.body);
      req.end();
    });

    tunnelReq.on("error", (err) => finish(err));
    tunnelReq.end();
  });
}

export async function requestDecision({
  config,
  payload,
  timeoutMs = 30_000,
  retries = 1,
  fetchImpl = fetch,
  wait = delay,
  env = process.env,
}) {
  if (!config.apiKey) {
    const keychainHint = config.keychain
      ? ` or configure macOS Keychain '${config.keychain.service}' (e.g. via gemini-api configure)`
      : "";
    throw new Error(
      `Missing API key. Set ${config.acceptedKeyEnvs.join(" or ")}${keychainHint}`,
    );
  }

  const proxyUrl = fetchImpl === fetch ? resolveProxyUrl(config.endpoint, env) : "";
  const doFetch = proxyUrl
    ? (url, opts) => fetchViaHttpProxy(url, opts, proxyUrl)
    : fetchImpl;

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await doFetch(config.endpoint, {
        method: "POST",
        headers: {
          ...buildAuthHeaders(config),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const raw = await response.text();
      let body;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        throw new Error(`Decision API returned non-JSON HTTP ${response.status}: ${raw.slice(0, 300)}`);
      }

      if (response.ok) return body;

      const message = body?.error?.message || body?.message || JSON.stringify(body);
      const error = new Error(`Decision API HTTP ${response.status}: ${message}`);
      error.status = response.status;
      if (!TRANSIENT_STATUSES.has(response.status) || attempt >= retries) throw error;
      lastError = error;
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        lastError = new Error(`Decision API timed out after ${timeoutMs} ms`);
      } else {
        lastError = error;
      }
      if (attempt >= retries || (lastError.status && !TRANSIENT_STATUSES.has(lastError.status))) throw lastError;
    }

    await wait(Math.min(250 * (2 ** attempt), 2_000));
  }

  throw lastError || new Error("Decision API request failed");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printHelp() {
  console.log(`leo-typesafe-ai decision client

Usage:
  node scripts/decide.mjs --input request.json [options]
  Get-Content request.json -Raw | node scripts/decide.mjs [options]

Options:
  --provider openrouter|typesafe|gemini|custom  Provider preset (default: openrouter; 'google' aliases 'gemini')
  --url URL                                     Override endpoint; required for custom
  --model MODEL                                 Override request model
  --api-key-env NAME                            Read the key from this environment variable
  --input FILE                                  Read request JSON from a file; otherwise stdin
  --timeout-ms N                                Request timeout (default: 30000)
  --retries N                                   Transient retries (default: 1)
  --dry-run                                     Print resolved request without sending it
  --help                                        Show help

Recommended environment variable:
  LEO_TYPESAFE_API_KEY                          Key for the provider selected this run

Compatibility fallbacks:
  OPENROUTER_API_KEY                            OpenRouter only
  TYPESAFE_API_KEY                              TypeSafe official only
  GEMINI_API_KEY / GOOGLE_API_KEY               Gemini only (falls back to macOS Keychain 'gemini-api' if unset)
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const config = resolveProviderConfig(args);
  const input = await readInput(args.input);
  const payload = buildPayload(input, config, args);

  if (args.dryRun) {
    console.log(JSON.stringify({
      provider: config.provider,
      endpoint: config.endpoint,
      auth_scheme: config.authScheme,
      api_key_env: config.apiKeyEnv,
      key_source: config.keySource,
      has_api_key: Boolean(config.apiKey),
      payload,
    }, null, 2));
    return;
  }

  const result = await requestDecision({
    config,
    payload,
    timeoutMs: args.timeoutMs,
    retries: args.retries,
  });
  console.log(JSON.stringify(result, null, 2));
}

const isMain = Boolean(process.argv[1])
  && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((error) => {
    console.error(`leo-typesafe-ai: ${error?.message || error}`);
    process.exitCode = 1;
  });
}
