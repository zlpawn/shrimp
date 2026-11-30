/**
 * The gateway config contract. This module is the single source of truth for
 * what a valid config looks like: purposes, endpoint types, capability rules.
 * Both the CLI and the server import it, so validation never diverges.
 */

export const ENDPOINT_TYPES = Object.freeze([
  "anthropic",
  "openai-chat",
  "openai-responses",
  "workbuddy",
  "grok",
  "antigravity",
  "codex-subscription",
  "official",
]);

export const SUBSCRIPTION_TYPES = Object.freeze([
  "grok",
  "antigravity",
  "codex-subscription",
  "official",
]);

export const PURPOSES = Object.freeze([
  "chat",
  "embedding",
  "vision_fallback",
  "web_search",
  "image_generation",
  "video_generation",
  "audio_tts",
]);

export const MEDIA_PURPOSES = Object.freeze(["image_generation", "video_generation", "audio_tts"]);

export const CAPABILITY_PURPOSES = Object.freeze([
  "embedding",
  "vision_fallback",
  "web_search",
  ...MEDIA_PURPOSES,
]);

export const WEB_SEARCH_PROVIDERS = Object.freeze(["tavily"]);

export const MEDIA_PROVIDER_PURPOSES = Object.freeze({
  "grok-subscription": ["image_generation", "video_generation"],
  "codex-subscription": ["image_generation"],
  antigravity: ["image_generation"],
  "huoshan-agentplan": ["image_generation", "video_generation", "audio_tts"],
});

export function purposeOf(endpoint) {
  return endpoint?.purpose || "chat";
}

export function isCapabilityEndpoint(endpoint) {
  return CAPABILITY_PURPOSES.includes(purposeOf(endpoint));
}

/**
 * Validate a whole config. Returns a list of issues; empty means valid.
 * Each issue carries `path` (dotted location) so callers can point at it.
 */
export function validateConfig(config) {
  const issues = [];
  const add = (path, code, message) => issues.push({ path, code, message });

  if (!config || typeof config !== "object") {
    add("", "config_not_object", "Config must be a JSON object.");
    return issues;
  }
  const clients = config.clients || {};
  if (typeof clients !== "object" || Array.isArray(clients)) {
    add("clients", "clients_not_object", "clients must be an object keyed by client name.");
    return issues;
  }

  const seenIds = new Map();
  for (const [clientName, client] of Object.entries(clients)) {
    const endpoints = Array.isArray(client?.endpoints) ? client.endpoints : [];
    if (client?.endpoints != null && !Array.isArray(client.endpoints)) {
      add(`clients.${clientName}.endpoints`, "endpoints_not_array", "endpoints must be an array.");
      continue;
    }

    const capabilityCounts = new Map();
    for (const [index, endpoint] of endpoints.entries()) {
      const at = `clients.${clientName}.endpoints.${index}`;
      validateEndpoint(endpoint, at, add, seenIds, capabilityCounts);
    }
    for (const [purpose, count] of capabilityCounts) {
      if (count > 1 && purpose !== "embedding" && purpose !== "web_search" && !MEDIA_PURPOSES.includes(purpose)) {
        add(`clients.${clientName}`, "duplicate_capability", `Client '${clientName}' declares ${count} '${purpose}' endpoints; only one is allowed.`);
      }
    }
  }

  return issues;
}

function validateEndpoint(endpoint, at, add, seenIds, capabilityCounts) {
  if (!endpoint || typeof endpoint !== "object") {
    add(at, "endpoint_not_object", "Endpoint must be an object.");
    return;
  }

  const id = String(endpoint.id || "").trim();
  if (!id) add(at, "missing_endpoint_id", "Endpoint id is required.");
  else if (seenIds.has(id)) add(at, "duplicate_endpoint_id", `Endpoint id '${id}' is used twice (also at ${seenIds.get(id)}).`);
  else seenIds.set(id, at);

  if (!String(endpoint.name || "").trim()) add(at, "missing_endpoint_name", "Endpoint name is required.");

  const purpose = purposeOf(endpoint);
  if (!PURPOSES.includes(purpose)) {
    add(`${at}.purpose`, "unknown_purpose", `Unknown purpose '${purpose}'. Allowed: ${PURPOSES.join(", ")}.`);
    return;
  }
  if (purpose !== "chat") {
    capabilityCounts.set(purpose, (capabilityCounts.get(purpose) || 0) + 1);
  }

  if (endpoint.type != null && !ENDPOINT_TYPES.includes(endpoint.type)) {
    add(`${at}.type`, "unknown_type", `Unknown endpoint type '${endpoint.type}'. Allowed: ${ENDPOINT_TYPES.join(", ")}.`);
  }

  // Subscription endpoints (grok / antigravity / codex-subscription) authenticate
  // with OAuth and have no user-supplied base URL, so it is only required for
  // endpoints the user actually points at a host.
  const needsBaseUrl = ["chat", "embedding", "vision_fallback"].includes(purpose)
    && !SUBSCRIPTION_TYPES.includes(endpoint.type);
  if (needsBaseUrl) {
    if (!String(endpoint.base_url || "").trim()) add(`${at}.base_url`, "missing_base_url", "base_url is required for this purpose.");
    if (!endpoint.type) add(`${at}.type`, "missing_type", "type is required for this purpose.");
  }

  if (purpose === "embedding" && endpoint.type && !["openai-chat", "openai-responses"].includes(endpoint.type)) {
    add(`${at}.type`, "invalid_embedding_type", "Embedding endpoints must use an OpenAI-compatible type.");
  }

  if (purpose === "vision_fallback") {
    const model = String(endpoint.vision_model || "").trim();
    if (!model) add(`${at}.vision_model`, "missing_vision_model", "vision_model is required.");
    else if (Array.isArray(endpoint.models) && endpoint.models.length && !endpoint.models.includes(model)) {
      add(`${at}.vision_model`, "invalid_vision_model", "vision_model must be one of the endpoint's models.");
    }
  }

  if (purpose === "web_search") {
    const provider = String(endpoint.provider || "").trim().toLowerCase();
    if (!provider) add(`${at}.provider`, "missing_provider", `web_search requires provider (${WEB_SEARCH_PROVIDERS.join(", ")}).`);
    else if (!WEB_SEARCH_PROVIDERS.includes(provider)) {
      add(`${at}.provider`, "unsupported_provider", `Unsupported web_search provider '${provider}'. Allowed: ${WEB_SEARCH_PROVIDERS.join(", ")}.`);
    }
  }

  if (MEDIA_PURPOSES.includes(purpose)) {
    const provider = String(endpoint.provider || "").trim();
    const allowed = MEDIA_PROVIDER_PURPOSES[provider];
    if (!provider) add(`${at}.provider`, "missing_provider", `${purpose} requires provider.`);
    else if (!allowed) {
      add(`${at}.provider`, "unsupported_provider", `Unsupported media provider '${provider}'. Allowed: ${Object.keys(MEDIA_PROVIDER_PURPOSES).join(", ")}.`);
    } else if (!allowed.includes(purpose)) {
      add(`${at}.provider`, "provider_purpose_mismatch", `Provider '${provider}' cannot serve ${purpose}.`);
    }
  }

  if (endpoint.model_mapping != null && (typeof endpoint.model_mapping !== "object" || Array.isArray(endpoint.model_mapping))) {
    add(`${at}.model_mapping`, "invalid_model_mapping", "model_mapping must be an object of {publicName: upstreamModel}.");
  }
  if (endpoint.models != null && !Array.isArray(endpoint.models)) {
    add(`${at}.models`, "invalid_models", "models must be an array of strings.");
  }
}
