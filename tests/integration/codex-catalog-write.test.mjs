import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");
process.env.NO_PROXY = process.env.NO_PROXY ? `${process.env.NO_PROXY},127.0.0.1,localhost` : "127.0.0.1,localhost";
process.env.no_proxy = process.env.NO_PROXY;

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function closeServer(server) {
  if (!server.listening) return;
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections?.();
  });
}

async function waitForHealth(port, child) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) {
      throw new Error(`Gateway exited before health check: ${child.exitCode}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Gateway health check timed out.");
}

test("saving config rewrites the Codex model catalog file", async (t) => {
  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await closeServer(reservation);

  const tempDir = await mkdtemp(path.join(tmpdir(), "codex-catalog-write-"));
  t.after(() => rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const configPath = path.join(tempDir, "gateway.config.json");
  const secretsPath = path.join(tempDir, "gateway.secrets.json");
  const catalogPath = path.join(tempDir, "gateway-model-catalog.json");
  await writeFile(configPath, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      codex: {
        sync_catalog: true,
        endpoints: [{
          id: "ep_chat",
          name: "chat",
          type: "openai-chat",
          base_url: "https://example.invalid/chat/completions",
          api_key: "env:TEST_KEY",
          models: ["third-party-a"],
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configPath,
      GATEWAY_SECRETS_FILE: secretsPath,
      CODEX_WRITE_MODEL_CATALOG: "",
      CODEX_WRITE_MODEL_CATALOG_DISABLED: "",
      GATEWAY_PORT: String(gatewayPort),
      GATEWAY_NO_OPEN: "1",
      CLAUDE_3P_SYNC_DISABLED: "1",
      CODEX_MODEL_CATALOG_PATH: catalogPath,
      CODEX_MODELS_LIVE_DISABLED: "1",
      TEST_KEY: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (gateway.exitCode == null) {
      const exited = once(gateway, "exit");
      gateway.kill();
      await exited;
    }
  });
  await waitForHealth(gatewayPort, gateway);

  const before = JSON.parse(await readFile(catalogPath, "utf8"));
  assert.equal(
    before.models.some((model) => model.slug === "third-party-a"),
    true,
  );

  const save = await fetch(`http://127.0.0.1:${gatewayPort}/v1/config/save`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      server: { host: "127.0.0.1", port: gatewayPort },
      clients: {
        codex: {
          sync_catalog: true,
          endpoints: [{
            id: "ep_chat",
            name: "chat",
            type: "openai-chat",
            base_url: "https://example.invalid/chat/completions",
            api_key: "env:TEST_KEY",
            models: ["third-party-b"],
          }],
        },
      },
      dreamSkin: { codexAppPath: "/Applications/Codex.app" },
    }),
  });
  assert.equal(save.status, 200);
  const payload = await save.json();
  assert.equal(payload.success, true);
  assert.equal(payload.codex_model_catalog?.exists, true);
  assert.equal(
    String(payload.codex_model_catalog?.path || "").replaceAll("\\", "/"),
    catalogPath.replaceAll("\\", "/"),
  );

  const after = JSON.parse(await readFile(catalogPath, "utf8"));
  assert.equal(
    after.models.some((model) => model.slug === "third-party-b"),
    true,
  );
  assert.equal(
    after.models.some((model) => model.slug === "third-party-a"),
    false,
  );

  const savedConfig = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(savedConfig.clients.codex.endpoints[0].api_key, undefined);
  const savedSecrets = JSON.parse(await readFile(secretsPath, "utf8"));
  assert.equal(savedSecrets.api_keys.ep_chat, "env:TEST_KEY");
  assert.equal(savedConfig.dreamSkin.codexAppPath, "/Applications/Codex.app");

  const configApi = await fetch(`http://127.0.0.1:${gatewayPort}/v1/config`);
  assert.equal(configApi.status, 200);
  const configPayload = await configApi.json();
  assert.equal(configPayload.clients.codex.endpoints[0].api_key, undefined);
  assert.equal(configPayload.clients.codex.endpoints[0].has_api_key, true);
  assert.equal(configPayload.codex_model_catalog?.exists, true);
  assert.match(
    String(configPayload.codex_model_catalog?.path_posix || ""),
    /gateway-model-catalog\.json$/,
  );
  assert.equal(configPayload.dreamSkin.codexAppPath, "/Applications/Codex.app");

  const settingsSave = await fetch(`http://127.0.0.1:${gatewayPort}/v1/dream-skin/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ codexAppPath: "/Applications/ChatGPT.app" }),
  });
  assert.equal(settingsSave.status, 200);
  assert.deepEqual(await settingsSave.json(), {
    codexAppPath: "/Applications/ChatGPT.app",
  });

  const afterSettingsConfig = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(afterSettingsConfig.dreamSkin.codexAppPath, "/Applications/ChatGPT.app");
  assert.equal(afterSettingsConfig.clients.codex.endpoints.length, 1);
  assert.equal(afterSettingsConfig.clients.codex.endpoints[0].id, "ep_chat");
  const afterSettingsSecrets = JSON.parse(await readFile(secretsPath, "utf8"));
  assert.equal(afterSettingsSecrets.api_keys.ep_chat, "env:TEST_KEY");

  const unconfirmedReveal = await fetch(
    `http://127.0.0.1:${gatewayPort}/v1/config/secret?id=ep_chat`,
  );
  assert.equal(unconfirmedReveal.status, 403);

  const reveal = await fetch(
    `http://127.0.0.1:${gatewayPort}/v1/config/secret?id=ep_chat`,
    {
      headers: {
        "sec-fetch-site": "same-origin",
        "x-gateway-secret-intent": "reveal",
      },
    },
  );
  assert.equal(reveal.status, 200);
  assert.match(reveal.headers.get("cache-control") || "", /no-store/);
  assert.equal(reveal.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await reveal.json(), { api_key: "env:TEST_KEY" });
});

test("saving a Codex node does not touch config.toml or the catalog unless sync is on", async (t) => {
  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await closeServer(reservation);

  const tempDir = await mkdtemp(path.join(tmpdir(), "codex-catalog-default-off-"));
  t.after(() => rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const homeDir = path.join(tempDir, "home");
  const codexDir = path.join(homeDir, ".codex");
  await mkdir(codexDir, { recursive: true });
  const tomlPath = path.join(codexDir, "config.toml");
  const toml = 'model = "keep-me"\n';
  await writeFile(tomlPath, toml);
  const catalogPath = path.join(codexDir, "gateway-model-catalog.json");
  const configPath = path.join(tempDir, "gateway.config.json");
  const endpoint = {
    id: "ep_chat",
    name: "chat",
    type: "openai-chat",
    base_url: "https://example.invalid/v1",
    models: ["third-party-a"],
  };
  await writeFile(configPath, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: { codex: { endpoints: [endpoint] } },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      GATEWAY_CONFIG_FILE: configPath,
      GATEWAY_SECRETS_FILE: path.join(tempDir, "gateway.secrets.json"),
      GATEWAY_PORT: String(gatewayPort),
      GATEWAY_NO_OPEN: "1",
      CLAUDE_3P_SYNC_DISABLED: "1",
      CODEX_MODEL_CATALOG_PATH: catalogPath,
      CODEX_MODELS_LIVE_DISABLED: "1",
      CODEX_WRITE_MODEL_CATALOG: "",
      CODEX_WRITE_MODEL_CATALOG_DISABLED: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (gateway.exitCode == null) {
      const exited = once(gateway, "exit");
      gateway.kill();
      await exited;
    }
  });
  await waitForHealth(gatewayPort, gateway);

  await assert.rejects(readFile(catalogPath, "utf8"));
  assert.equal(await readFile(tomlPath, "utf8"), toml);

  const saveOff = await fetch(`http://127.0.0.1:${gatewayPort}/v1/config/save`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gateway-config-client": "codex",
    },
    body: JSON.stringify({
      server: { host: "127.0.0.1", port: gatewayPort },
      clients: { codex: { endpoints: [endpoint] } },
    }),
  });
  assert.equal(saveOff.status, 200);
  const offPayload = await saveOff.json();
  assert.equal(offPayload.codex_model_catalog?.write_enabled, false);
  await assert.rejects(readFile(catalogPath, "utf8"));
  assert.equal(await readFile(tomlPath, "utf8"), toml);

  const saveOn = await fetch(`http://127.0.0.1:${gatewayPort}/v1/config/save`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gateway-config-client": "codex",
    },
    body: JSON.stringify({
      server: { host: "127.0.0.1", port: gatewayPort },
      clients: { codex: { sync_catalog: true, endpoints: [endpoint] } },
    }),
  });
  assert.equal(saveOn.status, 200);
  const onPayload = await saveOn.json();
  assert.equal(onPayload.codex_model_catalog?.write_enabled, true);
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  assert.equal(catalog.models.some((model) => model.slug === "third-party-a"), true);
  assert.equal(await readFile(tomlPath, "utf8"), toml);
});

test("catalog combines a non-empty Desktop cache with newer bundled Codex models", async (t) => {
  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await closeServer(reservation);

  const tempDir = await mkdtemp(path.join(tmpdir(), "codex-catalog-sources-"));
  t.after(() => rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const homeDir = path.join(tempDir, "home");
  const codexDir = path.join(homeDir, ".codex");
  const binDir = path.join(tempDir, "bin");
  await mkdir(codexDir, { recursive: true });
  await mkdir(binDir, { recursive: true });
  await writeFile(path.join(codexDir, "models_cache.json"), JSON.stringify({
    models: [{
      slug: "gpt-5.5",
      display_name: "GPT-5.5 from cache",
      visibility: "list",
      supported_in_api: true,
    }],
  }));
  const fakeCodex = path.join(binDir, process.platform === "win32" ? "codex.cmd" : "codex");
  await writeFile(fakeCodex, process.platform === "win32"
    ? `@echo off\necho {"models":[{"slug":"gpt-6-astra","display_name":"GPT-6-Astra","visibility":"list","supported_in_api":true}]}\n`
    : `#!/bin/sh\nprintf '%s\\n' '{"models":[{"slug":"gpt-6-astra","display_name":"GPT-6-Astra","visibility":"list","supported_in_api":true}]}'\n`);
  if (process.platform !== "win32") await chmod(fakeCodex, 0o755);

  const configPath = path.join(tempDir, "gateway.config.json");
  const catalogPath = path.join(tempDir, "gateway-model-catalog.json");
  await writeFile(configPath, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      codex: {
        sync_catalog: true,
        endpoints: [{
          id: "ep_chat",
          name: "chat",
          type: "openai-chat",
          base_url: "https://example.invalid/chat/completions",
          api_key: "env:TEST_KEY",
          models: ["third-party-a"],
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      CODEX_WRITE_MODEL_CATALOG: "",
      CODEX_WRITE_MODEL_CATALOG_DISABLED: "",
      HOME: homeDir,
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ""}`,
      CODEX_CLI_PATH: fakeCodex,
      GATEWAY_CONFIG_FILE: configPath,
      GATEWAY_SECRETS_FILE: path.join(tempDir, "gateway.secrets.json"),
      GATEWAY_PORT: String(gatewayPort),
      GATEWAY_NO_OPEN: "1",
      CLAUDE_3P_SYNC_DISABLED: "1",
      CODEX_MODEL_CATALOG_PATH: catalogPath,
      CODEX_MODELS_LIVE_DISABLED: "1",
      TEST_KEY: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (gateway.exitCode == null) {
      const exited = once(gateway, "exit");
      gateway.kill();
      await exited;
    }
  });
  await waitForHealth(gatewayPort, gateway);

  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  const slugs = catalog.models.map((model) => model.slug);
  assert.equal(slugs.includes("gpt-5.5"), true);
  assert.equal(slugs.includes("gpt-6-astra"), true);
  assert.equal(slugs.includes("third-party-a"), true);
});

test("codex catalog script combines cached, bundled, and custom models", async (t) => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "codex-catalog-script-sources-"));
  t.after(() => rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const homeDir = path.join(tempDir, "home");
  const codexDir = path.join(homeDir, ".codex");
  const binDir = path.join(tempDir, "bin");
  await mkdir(codexDir, { recursive: true });
  await mkdir(binDir, { recursive: true });
  await writeFile(path.join(codexDir, "models_cache.json"), JSON.stringify({
    models: [{ slug: "gpt-5.5", display_name: "GPT-5.5 from cache" }],
  }));
  const fakeCodex = path.join(binDir, process.platform === "win32" ? "codex.cmd" : "codex");
  await writeFile(fakeCodex, process.platform === "win32"
    ? `@echo off\necho {"models":[{"slug":"gpt-6-astra","display_name":"GPT-6-Astra"}]}\n`
    : `#!/bin/sh\nprintf '%s\\n' '{"models":[{"slug":"gpt-6-astra","display_name":"GPT-6-Astra"}]}'\n`);
  if (process.platform !== "win32") await chmod(fakeCodex, 0o755);

  const configPath = path.join(tempDir, "gateway.config.json");
  const catalogPath = path.join(tempDir, "gateway-model-catalog.json");
  await writeFile(configPath, JSON.stringify({
    server: { host: "127.0.0.1", port: 8787 },
    clients: {
      codex: {
        endpoints: [{
          id: "ep_chat",
          name: "chat",
          type: "openai-chat",
          models: ["third-party-a"],
        }],
      },
    },
  }));

  const child = spawnSync(process.execPath, ["scripts/codex-catalog.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: homeDir,
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ""}`,
      CODEX_CLI_PATH: fakeCodex,
      GATEWAY_CONFIG_FILE: configPath,
      CODEX_MODEL_CATALOG_PATH: catalogPath,
    },
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);

  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  const slugs = catalog.models.map((model) => model.slug);
  assert.equal(slugs.includes("gpt-5.5"), true);
  assert.equal(slugs.includes("gpt-6-astra"), true);
  assert.equal(slugs.includes("third-party-a"), true);
});

test("saving duplicate public model ids returns conflict suggestions", async (t) => {
  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await closeServer(reservation);
  const tempDir = await mkdtemp(path.join(tmpdir(), "gateway-conflict-save-"));
  t.after(() => rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const configPath = path.join(tempDir, "gateway.config.json");
  await writeFile(configPath, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: { desktop: { endpoints: [] }, codex: { endpoints: [] } },
  }));
  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configPath,
      GATEWAY_SECRETS_FILE: path.join(tempDir, "gateway.secrets.json"),
      GATEWAY_PORT: String(gatewayPort),
      GATEWAY_NO_OPEN: "1",
      CLAUDE_3P_SYNC_DISABLED: "1",
      CODEX_WRITE_MODEL_CATALOG_DISABLED: "1",
      CODEX_MODELS_LIVE_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (gateway.exitCode == null) {
      const exited = once(gateway, "exit");
      gateway.kill();
      await exited;
    }
  });
  await waitForHealth(gatewayPort, gateway);

  const response = await fetch(`http://127.0.0.1:${gatewayPort}/v1/config/save`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      server: { host: "127.0.0.1", port: gatewayPort },
      clients: {
        desktop: {
          endpoints: [
            {
              id: "ep_ark",
              name: "Volcengine",
              models: ["glm-5.2"],
              model_mapping: { "claude-opus-4-7": "glm-5.2" },
            },
            {
              id: "ep_husky",
              name: "Husky API",
              models: ["minimax-m3"],
              model_mapping: { "claude-opus-4-7": "minimax-m3" },
            },
          ],
        },
      },
    }),
  });
  assert.equal(response.status, 400);
  const payload = await response.json();
  const issue = payload.error.issues.find((item) => item.code === "duplicate_public_model");
  assert.equal(issue.model_id, "claude-opus-4-7");
  assert.deepEqual(
    issue.occurrences.map((item) => item.suggestion),
    ["claude-opus-4-7", "claude-opus-4-6"],
  );
});
