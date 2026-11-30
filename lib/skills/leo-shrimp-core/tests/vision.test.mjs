import assert from "node:assert/strict";
import test from "node:test";
import {
  containsImages,
  collectImages,
  imagePartToUrl,
  isImageCapabilityError,
  replaceImagesWithDescription,
  selectVisionFallback,
  shouldPreprocessImages,
  createVision,
} from "../scripts/lib/gateway/vision.mjs";

const IMAGE = { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } };

test("a fallback node must be enabled, name a vision model, and list it", () => {
  const selected = selectVisionFallback([
    { id: "plain", models: ["m"] },
    { id: "vision", purpose: "vision_fallback", vision_fallback_enabled: true, vision_model: "v", models: ["v", "x"] },
  ]);
  assert.equal(selected.endpoint.id, "vision");
  assert.equal(selected.model, "v");
});

test("a disabled or inconsistent fallback node is ignored", () => {
  assert.equal(selectVisionFallback([
    { id: "off", purpose: "vision_fallback", vision_fallback_enabled: false, vision_model: "v", models: ["v"] },
  ]), null);
  assert.equal(selectVisionFallback([
    { id: "bad", purpose: "vision_fallback", vision_model: "v", models: ["other"] },
  ]), null);
});

test("an unknown image capability stays optimistic", () => {
  assert.equal(shouldPreprocessImages({ endpoint: {}, upstreamModel: "m" }), false);
});

test("an explicit false capability or a text-only modality triggers the fallback", () => {
  assert.equal(shouldPreprocessImages({
    endpoint: { model_capabilities: { m: { image: false } } },
    upstreamModel: "m",
  }), true);
  assert.equal(shouldPreprocessImages({
    endpoint: { capabilities: { input_modalities: ["text"] } },
    upstreamModel: "m",
  }), true);
  assert.equal(shouldPreprocessImages({
    endpoint: { capabilities: { input_modalities: ["text", "image"] } },
    upstreamModel: "m",
  }), false);
});

test("images are found in all three body dialects", () => {
  for (const body of [
    { messages: [{ role: "user", content: [IMAGE] }] },
    { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }] },
    { input: [{ role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AA==" }] }] },
  ]) {
    assert.equal(containsImages(body), true);
    assert.equal(collectImages(body).length, 1);
  }
});

test("a description replaces every image so none reaches the upstream", () => {
  const body = { messages: [{ role: "user", content: [{ type: "text", text: "看" }, IMAGE] }] };
  const next = replaceImagesWithDescription(body, "一张红色报错框");
  assert.equal(containsImages(next), false);
  assert.match(JSON.stringify(next), /红色报错框/);
  assert.equal(body.messages[0].content[1].type, "image", "the original body must not be mutated");
});

test("multiple images get one full description and readable markers", () => {
  const body = { messages: [{ role: "user", content: [IMAGE, IMAGE] }] };
  const next = replaceImagesWithDescription(body, "详情");
  const parts = next.messages[0].content;
  assert.equal(parts.length, 2);
  assert.match(parts[0].text, /纳入视觉兜底/);
  assert.match(parts[1].text, /详情/);
});

test("image capability errors are recognised only for 4xx", () => {
  assert.equal(isImageCapabilityError(400, "this model does not support image input"), true);
  assert.equal(isImageCapabilityError(500, "image is not supported"), false);
  assert.equal(isImageCapabilityError(400, "rate limited"), false);
});

test("image parts convert to fetchable URLs", () => {
  assert.equal(imagePartToUrl(IMAGE), "data:image/png;base64,AA==");
  assert.equal(imagePartToUrl({ type: "image_url", image_url: { url: "https://x/y.png" } }), "https://x/y.png");
  assert.equal(imagePartToUrl({ type: "input_image", image_url: "https://x/z.png" }), "https://x/z.png");
});

/* ------------------------------------------------------------- orchestrator */

const compiledWith = (visionFallback) => ({ clients: { code: { visionFallback } } });

const blindRoute = {
  client: "code",
  endpoint: { id: "ep_chat", capabilities: { input_modalities: ["text"] } },
  upstreamModel: "m",
};

test("a blind endpoint with a configured fallback gets a description", async () => {
  const vision = createVision({
    compiled: compiledWith([{ id: "ep_vision", purpose: "vision_fallback", vision_model: "v", models: ["v"] }]),
    describe: async () => "一张图",
  });
  const body = { messages: [{ role: "user", content: [IMAGE] }] };
  const next = await vision.prepare({ body, route: blindRoute });
  assert.equal(containsImages(next), false);
  assert.match(JSON.stringify(next), /一张图/);
});

test("a sighted endpoint is left alone", async () => {
  const vision = createVision({
    compiled: compiledWith([{ id: "ep_vision", purpose: "vision_fallback", vision_model: "v", models: ["v"] }]),
    describe: async () => "should not run",
  });
  const body = { messages: [{ role: "user", content: [IMAGE] }] };
  const next = await vision.prepare({ body, route: { ...blindRoute, endpoint: { id: "ep_chat" } } });
  assert.equal(next, body);
});

test("no fallback node means the body is forwarded unchanged", async () => {
  const vision = createVision({ compiled: compiledWith([]), describe: async () => "x" });
  const body = { messages: [{ role: "user", content: [IMAGE] }] };
  assert.equal(await vision.prepare({ body, route: blindRoute }), body);
});

test("a failed description leaves the request untouched", async () => {
  const vision = createVision({
    compiled: compiledWith([{ id: "ep_vision", purpose: "vision_fallback", vision_model: "v", models: ["v"] }]),
    describe: async () => "",
  });
  const body = { messages: [{ role: "user", content: [IMAGE] }] };
  assert.equal(await vision.prepare({ body, route: blindRoute }), body);
});

test("a request with no images never invokes the fallback", async () => {
  let called = false;
  const vision = createVision({
    compiled: compiledWith([{ id: "ep_vision", purpose: "vision_fallback", vision_model: "v", models: ["v"] }]),
    describe: async () => { called = true; return "x"; },
  });
  const body = { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
  assert.equal(await vision.prepare({ body, route: blindRoute }), body);
  assert.equal(called, false);
});
