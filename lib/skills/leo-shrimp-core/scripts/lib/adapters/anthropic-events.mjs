import { iterateSse } from "../gateway/sse.mjs";

/**
 * Anthropic Messages SSE -> the same events, as a generator.
 *
 * Upstream Anthropic streams are almost always forwarded byte-for-byte, but the
 * chat and Responses sinks both need them as data. Parsing once here means the
 * two downloaders never touch raw frames, and the byte-exact passthrough path
 * still works by writing the yielded event.
 */
export async function* anthropicStreamToEvents(readable, { signal } = {}) {
  for await (const chunk of iterateSse(readable)) {
    if (signal?.aborted) break;
    if (chunk.done) break;
    if (chunk.json && typeof chunk.json === "object") yield chunk.json;
  }
}
