/**
 * Model resolution: public model name -> concrete upstream call target.
 *
 * Resolution order (first hit wins):
 *   1. `anthropic.gateway.<endpointId>.<name>` precise id (Claude Code discovery)
 *   2. explicit model_mapping entry on an endpoint of the request's client
 *   3. plain model listed in an endpoint's `models`
 *   4. the client's default chat endpoint (is_default, else first enabled)
 *
 * Every result carries `client` so downstream layers (search, vision, logging)
 * never have to re-thread it through a second object.
 *
 * Capability endpoints (embedding/search/vision/media) never serve chat traffic.
 */
export function resolveRoute(compiled, { client, model }) {
  const clientConfig = compiled.clients?.[client];
  if (!clientConfig) {
    throw routeError("unknown_client", `Client '${client}' is not configured.`);
  }
  const name = String(model || "").trim();
  if (!name) throw routeError("missing_model", "Request has no model.");

  const precise = parsePreciseId(compiled, name);
  if (precise) return precise;

  const mapping = findByMapping(clientConfig.chat, name);
  if (mapping) return { ...mapping, requestedModel: name, client };

  const listed = findByModelList(clientConfig.chat, name);
  if (listed) return { ...listed, requestedModel: name, client };

  const fallback = defaultChatEndpoint(clientConfig);
  if (fallback) return { ...target(fallback, name), requestedModel: name, client, kind: "default" };

  throw routeError("no_route", `No chat endpoint can serve model '${name}' for client '${client}'.`);
}

function parsePreciseId(compiled, id) {
  const match = /^anthropic\.gateway\.(ep_[^.]+)\.(.+)$/.exec(id);
  if (!match) return null;
  const [, endpointId, modelName] = match;
  for (const clientConfig of Object.values(compiled.clients)) {
    const endpoint = clientConfig.chat.find((ep) => ep.id === endpointId);
    if (endpoint) {
      return {
        endpoint,
        client: clientConfig.name,
        requestedModel: id,
        upstreamModel: endpoint.model_mapping?.[modelName] || modelName,
        kind: "precise",
      };
    }
  }
  return null;
}
function findByMapping(endpoints, name) {
  for (const endpoint of endpoints) {
    const upstream = endpoint.model_mapping?.[name];
    if (upstream) return { ...target(endpoint, upstream), kind: "mapping" };
  }
  return null;
}

function findByModelList(endpoints, name) {
  for (const endpoint of endpoints) {
    if ((endpoint.models || []).includes(name)) {
      // A listed model can still be aliased — providers often accept several
      // spellings for the same model, and mapping wins when both are present.
      return { ...target(endpoint, endpoint.model_mapping?.[name] || name), kind: "models" };
    }
  }
  return null;
}

function defaultChatEndpoint(clientConfig) {
  const chat = clientConfig.chat;
  return chat.find((ep) => ep.is_default === true) || chat[0] || null;
}

/** `requestedModel` is filled in by `resolveRoute`, which knows the client's spelling. */
function target(endpoint, upstreamModel) {
  return { endpoint, upstreamModel };
}

function routeError(code, message) {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = code;
  return error;
}

