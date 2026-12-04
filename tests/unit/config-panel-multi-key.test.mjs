import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import esbuild from "esbuild";

const ROOT = path.resolve(".");

test("multi-key editor is isolated and keeps single-key fallback", async () => {
  const source = await readFile(
    path.join(ROOT, "desktop/src/modules/multi-key-editor.ts"),
    "utf8",
  ).catch(() => "");
  assert.match(source, /endpoint\.api_keys\?\.length/);
  assert.match(source, /添加更多密钥/);
  assert.match(source, /故障转移/);
  assert.match(source, /轮询/);
  assert.match(source, /随机/);
  assert.match(source, /secret-preview/);
});

test("transient values are removed after a successful save", async () => {
  const source = await readFile(path.join(ROOT, "desktop/src/app.ts"), "utf8");
  assert.match(source, /delete endpoint\.api_key_values/);
});

test("unsupported capability runtimes do not advertise multi-key routing", async () => {
  const source = await readFile(
    path.join(ROOT, "desktop/src/modules/multi-key-editor.ts"),
    "utf8",
  ).catch(() => "");
  assert.match(source, /supportsMultiKeyRuntime/);
  assert.match(source, /purpose/);
});

test("single and multi-key editors share masked previews and replacement copy", async () => {
  const source = await readFile(
    path.join(ROOT, "desktop/src/modules/multi-key-editor.ts"),
    "utf8",
  );

  assert.match(source, /single\?:\s*CredentialPreview/);
  assert.match(source, /single-key-preview/);
  assert.match(source, /KEEP_EXISTING_KEY_PLACEHOLDER/);
  assert.equal(
    (source.match(/输入新密钥，留空保留现有密钥/g) || []).length,
    1,
  );
  assert.doesNotMatch(source, /留空表示保留现有密钥/);
});

test("single and multi-key editors support custom key naming and migration", async (t) => {
  const prevWindow = globalThis.window;
  globalThis.window ??= {};
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "desktop/src/modules/multi-key-editor.ts")],
    bundle: true,
    write: false,
    format: "esm",
  });
  const modUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`;
  const mod = await import(modUrl);

  const singleEndpoint = {
    id: "ep_1",
    name: "Test",
    type: "anthropic",
    base_url: "https://example.invalid",
    api_key: "sk-1",
    api_key_label: "  主号  ",
    models: [],
  };
  const singleHtml = mod.renderEndpointKeyEditor("code", 0, singleEndpoint);
  assert.match(singleHtml, /api-key-label-code-0/);
  assert.match(singleHtml, /updateEndpoint\('code', 0, 'api_key_label'/);
  assert.match(singleHtml, /value="\s*主号\s*"/);

  const secondId = mod.addCredential(singleEndpoint);
  assert.equal("api_key_label" in singleEndpoint, false);
  assert.equal(singleEndpoint.api_keys.length, 2);
  assert.equal(singleEndpoint.api_keys[0].label, "主号");
  assert.equal(singleEndpoint.api_keys[1].id, secondId);

  mod.setCredentialLabel(singleEndpoint, secondId, "  备用号  ");
  const multiHtml = mod.renderEndpointKeyEditor("code", 0, singleEndpoint);
  assert.match(multiHtml, /updateApiKeyLabel\('code', 0/);
  assert.match(multiHtml, /备用号/);

  mod.normalizeEndpointKeyLabels(singleEndpoint);
  assert.equal(singleEndpoint.api_keys[1].label, "备用号");

  mod.setCredentialLabel(singleEndpoint, secondId, "");
  assert.equal("label" in singleEndpoint.api_keys[1], false);
});
