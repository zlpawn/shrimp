import crypto from "node:crypto";
import { CliError } from "../cli/errors.mjs";
import { isCapabilityEndpoint, purposeOf } from "../config/schema.mjs";
import { allEndpoints, findEndpoint } from "../config/workspace.mjs";

export function createEndpointId() {
  return `ep_${crypto.randomUUID()}`;
}

/**
 * Fields a user may set through the CLI, in config order. Everything here is
 * read by the gateway at request time, so a field missing from this list is a
 * capability the CLI cannot configure at all.
 */
export const ENDPOINT_FIELDS = Object.freeze([
  "name", "type", "purpose", "provider", "base_url", "auth", "models", "model_mapping",
  "upstream_model", "vision_model", "embedding_model", "dimensions", "options",
  "enabled", "is_default", "expose_models", "proxy_mode", "proxy_url", "key_strategy",
  "capabilities", "model_capabilities", "vision_fallback_enabled", "model_labels",
]);

/** Free-form objects that must stay objects, never become strings. */
const OBJECT_FIELDS = new Set(["capabilities", "model_capabilities", "model_labels"]);

export function buildEndpoint(input, { id = createEndpointId() } = {}) {
  const endpoint = { id, name: input.name, enabled: input.enabled !== false, is_default: Boolean(input.is_default) };
  const purpose = purposeOf(input);
  if (purpose !== "chat") endpoint.purpose = purpose;
  for (const field of ["type", "provider", "base_url", "auth", "upstream_model", "vision_model", "embedding_model"]) {
    if (input[field]) endpoint[field] = input[field];
  }
  if (input.models?.length) endpoint.models = input.models;
  if (input.model_mapping && Object.keys(input.model_mapping).length) endpoint.model_mapping = input.model_mapping;
  if (input.dimensions != null) endpoint.dimensions = Number(input.dimensions);
  if (input.options && Object.keys(input.options).length) endpoint.options = input.options;
  if (input.expose_models != null) endpoint.expose_models = Boolean(input.expose_models);
  if (input.proxy_mode) endpoint.proxy_mode = input.proxy_mode;
  if (input.proxy_url) endpoint.proxy_url = input.proxy_url;
  if (input.key_strategy) endpoint.key_strategy = input.key_strategy;
  if (input.vision_fallback_enabled != null) endpoint.vision_fallback_enabled = Boolean(input.vision_fallback_enabled);
  for (const field of OBJECT_FIELDS) {
    if (input[field] && typeof input[field] === "object" && Object.keys(input[field]).length) {
      endpoint[field] = input[field];
    }
  }
  return endpoint;
}

export function addEndpoint(workspace, { client, endpoint, apiKey, apiKeyEnv }) {
  if (!workspace.config.clients) workspace.config.clients = {};
  if (!workspace.config.clients[client]) workspace.config.clients[client] = { endpoints: [] };
  const body = workspace.config.clients[client];
  if (!Array.isArray(body.endpoints)) body.endpoints = [];

  if (endpoint.is_default) clearDefaults(body.endpoints, purposeOf(endpoint));
  body.endpoints.push(endpoint);

  if (apiKeyEnv) workspace.secrets.api_keys[endpoint.id] = `env:${apiKeyEnv}`;
  else if (apiKey) workspace.secrets.api_keys[endpoint.id] = apiKey;

  return endpoint;
}

export function updateEndpoint(workspace, { id, patch }) {
  const found = findEndpoint(workspace, id);
  if (!found) throw notFound(id);
  const { endpoint } = found;

  for (const field of ENDPOINT_FIELDS) {
    if (patch[field] === undefined) continue;
    if (field === "purpose") {
      if (patch.purpose === "chat") delete endpoint.purpose;
      else endpoint.purpose = patch.purpose;
      continue;
    }
    endpoint[field] = patch[field];
  }
  if (patch.is_default === true) {
    const body = workspace.config.clients[found.client];
    clearDefaults(body.endpoints.filter((ep) => ep.id !== id), purposeOf(endpoint));
  }
  if (patch.api_key_env) workspace.secrets.api_keys[id] = `env:${patch.api_key_env}`;
  else if (patch.api_key) workspace.secrets.api_keys[id] = patch.api_key;

  return endpoint;
}

export function removeEndpoint(workspace, id) {
  const found = findEndpoint(workspace, id);
  if (!found) throw notFound(id);
  const body = workspace.config.clients[found.client];
  body.endpoints = body.endpoints.filter((ep) => ep.id !== id);
  delete workspace.secrets.api_keys[id];
  return found;
}

export function setDefaultEndpoint(workspace, id) {
  const found = findEndpoint(workspace, id);
  if (!found) throw notFound(id);
  if (isCapabilityEndpoint(found.endpoint) && purposeOf(found.endpoint) === "vision_fallback") {
    throw new CliError({
      type: "validation",
      code: "not_defaultable",
      message: "vision_fallback endpoints are selected by list order, not is_default.",
    });
  }
  clearDefaults(workspace.config.clients[found.client].endpoints, purposeOf(found.endpoint));
  found.endpoint.is_default = true;
  return found;
}

export function setEndpointEnabled(workspace, id, enabled) {
  const found = findEndpoint(workspace, id);
  if (!found) throw notFound(id);
  found.endpoint.enabled = Boolean(enabled);
  return found;
}

export function summarizeEndpoint(client, endpoint, secrets) {
  return {
    id: endpoint.id,
    client,
    name: endpoint.name,
    purpose: purposeOf(endpoint),
    type: endpoint.type || null,
    base_url: endpoint.base_url || null,
    provider: endpoint.provider || null,
    models: endpoint.models || [],
    enabled: endpoint.enabled !== false,
    is_default: Boolean(endpoint.is_default),
    secret_state: secretState(secrets?.api_keys?.[endpoint.id]),
  };
}

export function listEndpoints(workspace, { client, purpose } = {}) {
  let items = allEndpoints(workspace);
  if (client) items = items.filter((item) => item.client === client);
  if (purpose) items = items.filter((item) => purposeOf(item.endpoint) === purpose);
  return items.map(({ client: c, endpoint }) => summarizeEndpoint(c, endpoint, workspace.secrets));
}

export function getEndpoint(workspace, id) {
  const found = findEndpoint(workspace, id);
  if (!found) throw notFound(id);
  return { ...summarizeEndpoint(found.client, found.endpoint, workspace.secrets), endpoint: found.endpoint };
}

function clearDefaults(endpoints, purpose) {
  for (const endpoint of endpoints) {
    if (purposeOf(endpoint) === purpose) endpoint.is_default = false;
  }
}

function notFound(id) {
  return new CliError({ type: "not_found", code: "endpoint_not_found", message: `Endpoint not found: ${id}` });
}

function secretState(value) {
  if (value == null || value === "") return "missing";
  return String(value).startsWith("env:") ? String(value) : "stored";
}
