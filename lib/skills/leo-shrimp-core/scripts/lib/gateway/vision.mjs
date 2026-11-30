/**
 * Vision fallback: answer image-bearing requests through a vision-capable
 * endpoint when the routed model cannot see images.
 *
 * Two triggers, both opt-in per endpoint:
 *   `model_capabilities.<model>.image === false`   the model is known blind
 *   `capabilities.input_modalities` excludes image  the endpoint declares so
 *
 * Images are replaced by a text description produced by the fallback endpoint,
 * so the blind model still gets the content. Pure functions only; the provider
 * call lives in the caller.
 */

const IMAGE_ERROR_PATTERNS = [
  /image (?:input )?is not supported/i,
  /images? (?:are|is) not supported/i,
  /unsupported (?:input )?modality[^]*image/i,
  /multimodal (?:input )?(?:is ?not supported|unsupported)/i,
  /vision (?:is )?not supported/i,
  /does not support[^]*image/i,
  /only supports? text input/i,
];

const DESCRIBE_PROMPT = "请完整识别这些图片，提取所有文字、代码、表格、报错和界面结构，并描述与用户问题相关的关键视觉信息。只输出客观、结构化的图片解析结果，不要回答用户问题。";

/**
 * Wire the pure predicates to a live fallback endpoint. `describe` is injected
 * so this module stays transport-free and testable.
 */
export function createVision({ compiled, describe }) {
  return {
    /** Returns the body unchanged when no fallback applies. */
    async prepare({ body, route, signal }) {
      if (!containsImages(body)) return body;
      if (!shouldPreprocessImages({ endpoint: route.endpoint, upstreamModel: route.upstreamModel })) return body;

      const fallback = selectVisionFallback(compiled.clients?.[route.client]?.visionFallback || []);
      if (!fallback) return body;
      if (fallback.endpoint.id === route.endpoint.id) return body;

      const images = collectImages(body);
      if (!images.length) return body;

      const description = await describe({ fallback, images, signal });
      if (!description) return body;
      return replaceImagesWithDescription(body, description);
    },
  };
}

export { DESCRIBE_PROMPT };

export function isVisionFallbackEndpoint(endpoint) {
  return endpoint?.purpose === "vision_fallback";
}

/** First enabled fallback node that names a vision model it actually lists. */
export function selectVisionFallback(endpoints = []) {
  const endpoint = endpoints.find((item) =>
    isVisionFallbackEndpoint(item)
    && item.vision_fallback_enabled !== false
    && String(item.vision_model || "").trim()
    && (item.models || []).includes(item.vision_model));
  return endpoint ? { endpoint, model: endpoint.vision_model } : null;
}

/** True when the routed model must not receive images directly. */
export function shouldPreprocessImages({ endpoint, upstreamModel }) {
  if (endpoint?.model_capabilities?.[upstreamModel]?.image === false) return true;
  return Array.isArray(endpoint?.capabilities?.input_modalities)
    && !endpoint.capabilities.input_modalities.includes("image");
}

export function containsImages(value) {
  if (!value || typeof value !== "object") return false;
  if (isImagePart(value)) return true;
  return Object.values(value).some(containsImages);
}

export function collectImages(value, images = []) {
  if (!value || typeof value !== "object") return images;
  if (isImagePart(value)) {
    images.push(value);
    return images;
  }
  for (const child of Object.values(value)) collectImages(child, images);
  return images;
}

/**
 * Replace every image part with text. The full description goes on the last
 * image so a multi-image turn does not repeat it; earlier ones get a short
 * marker that still keeps the surrounding text readable.
 */
export function replaceImagesWithDescription(body, description) {
  const imageCount = collectImages(body).length;
  let seen = 0;

  const visit = (value) => {
    if (Array.isArray(value)) {
      return value.map((item) => {
        if (!isImagePart(item)) return visit(item);
        seen += 1;
        const text = seen === imageCount
          ? `[视觉兜底解析结果]\n${description}`
          : "[图片已纳入视觉兜底解析]";
        return textPartForImage(item, text);
      });
    }
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = visit(child);
    return out;
  };

  return visit(structuredClone(body));
}

/** Does an upstream error mean "I cannot read images"? */
export function isImageCapabilityError(status, text) {
  const code = Number(status);
  if (!(code >= 400 && code < 500)) return false;
  return IMAGE_ERROR_PATTERNS.some((pattern) => pattern.test(String(text || "")));
}

/** Any image part shape -> a URL the fallback provider can fetch. */
export function imagePartToUrl(part) {
  if (part?.type === "image") {
    const source = part.source || {};
    if (source.type === "base64" && source.data) {
      return `data:${source.media_type || "image/png"};base64,${source.data}`;
    }
    if (source.type === "url" && source.url) return String(source.url);
  }
  if (part?.type === "image_url") {
    return String(typeof part.image_url === "string" ? part.image_url : part.image_url?.url || "");
  }
  if (part?.type === "input_image") return String(part.image_url || part.url || "");
  return "";
}

function isImagePart(part) {
  return part?.type === "image" || part?.type === "image_url" || part?.type === "input_image";
}

function textPartForImage(part, text) {
  return part.type === "input_image" ? { type: "input_text", text } : { type: "text", text };
}
