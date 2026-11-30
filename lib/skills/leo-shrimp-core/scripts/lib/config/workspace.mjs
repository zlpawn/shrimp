import { readJson, writeJson } from "./store.mjs";
import { validateConfig } from "./schema.mjs";

const EMPTY_SECRETS = Object.freeze({ api_keys: {} });

export class ConfigError extends Error {
  constructor(issues, message = "Gateway configuration is invalid.") {
    super(message);
    this.name = "ConfigError";
    this.code = "invalid_gateway_config";
    this.issues = issues;
  }
}

/**
 * In-memory view of one config + secrets pair with explicit save semantics.
 * Callers mutate `config`, then call `save()` (or pass `dryRun` to skip I/O).
 */
export function loadWorkspace({ configPath, secretsPath }) {
  const config = readJson(configPath, { server: {}, clients: {} });
  const secrets = readJson(secretsPath, EMPTY_SECRETS);
  if (!secrets.api_keys) secrets.api_keys = {};

  return {
    configPath,
    secretsPath,
    config,
    secrets,

    validate() {
      return validateConfig(this.config);
    },

    /** Throws ConfigError on invalid config; returns `{ configChanged, secretsChanged }`. */
    save({ dryRun = false } = {}) {
      const issues = this.validate();
      if (issues.length) throw new ConfigError(issues);
      if (dryRun) return { dryRun: true, configChanged: false, secretsChanged: false };
      const configChanged = writeJson(this.configPath, this.config);
      const secretsChanged = writeJson(this.secretsPath, this.secrets, { mode: 0o600 });
      return { dryRun: false, configChanged, secretsChanged };
    },
  };
}

export function requireClient(workspace, client) {
  const body = workspace.config.clients?.[client];
  if (!body) {
    throw new ConfigError([{ path: `clients.${client}`, code: "client_not_found", message: `Client '${client}' does not exist.` }]);
  }
  return body;
}

/** Endpoints across all clients, tagged with the owning client. */
export function allEndpoints(workspace) {
  const out = [];
  for (const [client, body] of Object.entries(workspace.config.clients || {})) {
    for (const endpoint of body?.endpoints || []) out.push({ client, endpoint });
  }
  return out;
}

export function findEndpoint(workspace, id) {
  return allEndpoints(workspace).find((item) => item.endpoint.id === id) || null;
}

export function resolveSecret(value, env = process.env) {
  const stored = String(value || "");
  if (!stored) return "";
  return stored.startsWith("env:") ? String(env[stored.slice(4)] || "") : stored;
}

export function secretState(value) {
  if (value == null || value === "") return "missing";
  const text = String(value);
  return text.startsWith("env:") ? text : "stored";
}

