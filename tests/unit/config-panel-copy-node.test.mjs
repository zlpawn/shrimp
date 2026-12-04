import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import esbuild from "esbuild";

const ROOT = path.resolve(".");

test("copy-node module keeps copy rules in focused pure helpers", async () => {
  const source = await readFile(
    path.join(ROOT, "desktop/src/modules/copy-node.ts"),
    "utf8",
  ).catch(() => "");

  assert.match(source, /export function inferCopiedEndpointType/);
  assert.match(source, /export function buildEndpointCopyDraft/);
  assert.match(source, /draft\.is_default\s*=\s*false/);
  assert.match(source, /credentialIdFactory/);
  assert.match(source, /api_key_values/);
});

test("endpoint type reserves credential metadata without requiring label", async () => {
  const source = await readFile(
    path.join(ROOT, "desktop/src/core/types.ts"),
    "utf8",
  );

  assert.match(
    source,
    /interface Credential\s*\{[\s\S]*id:\s*string;[\s\S]*label\?:\s*string;/,
  );
  assert.match(source, /api_key\?:\s*string/);
  assert.match(source, /api_keys\?:\s*Credential\[\]/);
  assert.match(source, /key_strategy\?:\s*KeyStrategy/);
  assert.match(source, /api_key_values\?:\s*Record<string,\s*string>/);
});

test("copy UI is preview-first and never auto-saves", async () => {
  const [app, index, module] = await Promise.all([
    readFile(path.join(ROOT, "desktop/src/app.ts"), "utf8"),
    readFile(path.join(ROOT, "desktop/index.html"), "utf8"),
    readFile(path.join(ROOT, "desktop/src/modules/copy-node.ts"), "utf8"),
  ]);

  assert.match(app + index, /复制节点/);
  assert.match(module, /export function openCopyNodeModal/);
  assert.match(module, /export async function revealEndpointSecrets/);
  assert.match(
    app,
    /selectedEndpoint\s*=\s*\{\s*client:\s*targetClient,\s*index:\s*0\s*\}/,
  );
  assert.doesNotMatch(module, /\/v1\/config\/save/);
  assert.match(module, /credential_id/);
  assert.doesNotMatch(module, /multiKeyDisabled/);
});

test("copy source client uses the shared mini-tool select UI", async () => {
  const [copyModule, selectModule] = await Promise.all([
    readFile(path.join(ROOT, "desktop/src/modules/copy-node.ts"), "utf8"),
    readFile(path.join(ROOT, "desktop/src/components/ui-select.ts"), "utf8")
      .catch(() => ""),
  ]);

  assert.match(copyModule, /renderUiSelectHtml/);
  assert.match(copyModule, /个可复制节点/);
  assert.doesNotMatch(
    copyModule,
    /<select id="copy-node-source-client"/,
  );
  assert.match(selectModule, /export function renderUiSelectHtml/);
  assert.match(selectModule, /ui-select-option-description/);
});

test("copy draft preserves single and multi-key custom labels", async (t) => {
  const prevWindow = globalThis.window;
  globalThis.window ??= {};
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "desktop/src/modules/copy-node.ts")],
    bundle: true,
    write: false,
    format: "esm",
  });
  const modUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`;
  const mod = await import(modUrl);

  const singleCopy = mod.buildEndpointCopyDraft(
    {
      id: "ep_src_1",
      name: "Src",
      type: "anthropic",
      base_url: "https://example.invalid",
      api_key_label: "  个人主力  ",
      models: [],
    },
    { client: "codex" },
    { single: "sk-single" },
    () => "ep_new_1",
  );
  assert.equal(singleCopy.api_key_label, "个人主力");
  assert.equal(singleCopy.api_key, "sk-single");

  let seq = 0;
  const multiCopy = mod.buildEndpointCopyDraft(
    {
      id: "ep_src_2",
      name: "Multi",
      type: "anthropic",
      base_url: "https://example.invalid",
      api_keys: [
        { id: "cred_1", label: "主号" },
        { id: "cred_2" },
      ],
      models: [],
    },
    { client: "code" },
    { credentials: { cred_1: "sk-1", cred_2: "sk-2" } },
    () => "ep_new_2",
    () => `cred_new_${++seq}`,
  );
  assert.deepEqual(multiCopy.api_keys, [
    { id: "cred_new_1", label: "主号" },
    { id: "cred_new_2" },
  ]);
  assert.deepEqual(multiCopy.api_key_values, {
    cred_new_1: "sk-1",
    cred_new_2: "sk-2",
  });
});
