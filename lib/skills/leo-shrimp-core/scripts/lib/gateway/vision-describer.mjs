import { DESCRIBE_PROMPT, imagePartToUrl } from "./vision.mjs";
import { wireProtocolOf } from "./protocols.mjs";
import { responseOutputText } from "../adapters/responses-shapes.mjs";

/**
 * Ask a vision endpoint to describe images so a blind model can still answer.
 * Each provider dialect gets a different envelope; the result is plain text.
 *
 * Every failure is reported through `onFailure` and then swallowed: a broken
 * fallback must never fail the user's request, but it must not be invisible
 * either — the caller logs it, otherwise "the model ignored my image" has no
 * trace anywhere.
 */
export function createImageDescriber({ upstream, env = process.env, onFailure } = {}) {
  const fail = (reason, detail = {}) => {
    onFailure?.({ reason, ...detail });
    return "";
  };

  return async function describe({ fallback, images, signal }) {
    const urls = images.map(imagePartToUrl).filter(Boolean);
    if (!urls.length) return "";

    const { endpoint, model } = fallback;
    const wire = wireProtocolOf(endpoint);

    try {
      if (wire === "anthropic") {
        const response = await upstream.anthropic({
          endpoint,
          signal,
          body: {
            model,
            max_tokens: 4096,
            stream: false,
            messages: [{
              role: "user",
              content: [{ type: "text", text: DESCRIBE_PROMPT }, ...urls.map((url) => imageSource(url))],
            }],
          },
        });
        if (!response.ok) return fail("upstream_status", { endpoint: endpoint.id, status: response.status });
        return anthropicText(await response.json());
      }

      if (wire === "chat") {
        const response = await upstream.chat({
          endpoint,
          signal,
          body: {
            model,
            stream: false,
            messages: [{
              role: "user",
              content: [{ type: "text", text: DESCRIBE_PROMPT }, ...urls.map((url) => ({ type: "image_url", image_url: { url } }))],
            }],
          },
        });
        if (!response.ok) return fail("upstream_status", { endpoint: endpoint.id, status: response.status });
        const payload = await response.json();
        return payload?.choices?.[0]?.message?.content || "";
      }

      const response = await upstream.responses({
        endpoint,
        signal,
        body: {
          model,
          stream: false,
          input: [{
            role: "user",
            content: [{ type: "input_text", text: DESCRIBE_PROMPT }, ...urls.map((url) => ({ type: "input_image", image_url: url }))],
          }],
        },
      });
      if (!response.ok) return fail("upstream_status", { endpoint: endpoint.id, status: response.status });
      const payload = await response.json();
      return payload?.output_text || responseOutputText(payload?.output);
    } catch (error) {
      return fail("transport_error", { endpoint: endpoint.id, message: error?.message });
    }
  };
}

function imageSource(url) {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match) return { type: "image", source: { type: "url", url } };
  return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
}

function anthropicText(message) {
  return (message?.content || [])
    .filter((block) => block?.type === "text")
    .map((block) => block.text || "")
    .join("");
}
