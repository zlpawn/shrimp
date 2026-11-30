import { validateConfig } from "./schema.mjs";

/**
 * Build a full server view from config: what each client exposes, how each
 * model name resolves to an upstream. Pure functions over a config snapshot —
 * the server reloads the snapshot on change and rebuilds this.
 */
export function compileConfig(config) {
  const clients = {};
  for (const [name, body] of Object.entries(config.clients || {})) {
    const endpoints = (body?.endpoints || []).filter((ep) => ep?.enabled !== false);
    clients[name] = {
      name,
      protocol: body?.protocol || (name === "codex" || name === "deeptutor" ? "openai" : "anthropic"),
      modelSlots: body?.model_slots || {},
      chat: endpoints.filter((ep) => (ep.purpose || "chat") === "chat"),
      embedding: endpoints.filter((ep) => ep.purpose === "embedding"),
      visionFallback: endpoints.filter((ep) => ep.purpose === "vision_fallback"),
      webSearch: endpoints.filter((ep) => ep.purpose === "web_search"),
      media: {
        image_generation: endpoints.filter((ep) => ep.purpose === "image_generation"),
        video_generation: endpoints.filter((ep) => ep.purpose === "video_generation"),
        audio_tts: endpoints.filter((ep) => ep.purpose === "audio_tts"),
      },
    };
  }
  return { ...config, clients };
}


/** Public model ids a client exposes: model_mapping keys plus listed models. */
export function exposedModels(compiled, clientName) {
  const client = compiled.clients?.[clientName];
  if (!client) return [];
  const selected = client.chat.filter((ep) => ep.expose_models === true);
  const endpoints = selected.length ? selected : client.chat;
  return [...new Set(endpoints.flatMap((ep) => [
    ...Object.keys(ep.model_mapping || {}),
    ...(ep.models || []),
  ]))];
}
