import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCli } from "../scripts/lib/cli/index.mjs";

/** Run the CLI against a throwaway data dir and capture its envelopes. */
async function withCli(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "leo-shrimp-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "gateway.config.json"), JSON.stringify({
    server: { port: 8787 },
    clients: { code: { endpoints: [] } },
  }));

  const logs = [];
  const errors = [];
  const io = { log: (line) => logs.push(line), error: (line) => errors.push(line) };
  const run = async (...argv) => {
    const result = await runCli([...argv, "--data-dir", dir], { io, env: {}, cwd: dir });
    const envelope = result.envelope ?? JSON.parse(logs.at(-1) ?? "null");
    return { result, envelope, dir };
  };
  const readConfig = async () => JSON.parse(await readFile(path.join(dir, "gateway.config.json"), "utf8"));
  return { run, readConfig, dir, logs, errors };
}

test("endpoint add writes a chat endpoint", async (t) => {
  const { run, readConfig } = await withCli(t);
  const { result, envelope } = await run("endpoint", "add", "--client", "code", "--name", "ds",
    "--type", "anthropic", "--base-url", "https://api.example.com", "--models", "m1,m2");
  assert.equal(result.exitCode, 0);
  assert.equal(envelope.data.endpoint.name, "ds");

  const config = await readConfig();
  assert.deepEqual(config.clients.code.endpoints[0].models, ["m1", "m2"]);
});

test("endpoint add rejects a web_search endpoint without a provider", async (t) => {
  const { run } = await withCli(t);
  const { result, envelope } = await run("endpoint", "add", "--client", "code", "--name", "s", "--purpose", "web_search");
  assert.equal(result.exitCode, 2);
  assert.match(envelope.error.message, /provider/i);
});

test("endpoint add accepts a complete web_search endpoint", async (t) => {
  const { run, readConfig } = await withCli(t);
  const { result, envelope } = await run("endpoint", "add", "--client", "code", "--name", "tavily",
    "--purpose", "web_search", "--provider", "tavily");
  assert.equal(result.exitCode, 0);
  assert.equal(envelope.data.endpoint.purpose, "web_search");

  const config = await readConfig();
  assert.equal(config.clients.code.endpoints[0].provider, "tavily");
});

test("secret set stores an env reference, and secret state reports it", async (t) => {
  const { run } = await withCli(t);
  const added = await run("endpoint", "add", "--client", "code", "--name", "ds", "--type", "anthropic", "--base-url", "https://x");
  const id = added.envelope.data.endpoint.id;

  const set = await run("secret", "set", "--endpoint-id", id, "--api-key-env", "ARK_KEY");
  assert.equal(set.envelope.data.secret_state, "env:ARK_KEY");

  const state = await run("secret", "get", "--endpoint-id", id);
  assert.equal(state.envelope.data.secret_state, "env:ARK_KEY");
});

test("--dry-run validates without writing", async (t) => {
  const { run, readConfig } = await withCli(t);
  const before = await readConfig();
  const { envelope } = await run("endpoint", "add", "--client", "code", "--name", "d", "--type", "anthropic",
    "--base-url", "https://x", "--dry-run");
  assert.equal(envelope.data.dryRun, true);
  assert.deepEqual(await readConfig(), before);
});

test("invalid config is refused on save", async (t) => {
  const { run } = await withCli(t);
  const { result, envelope } = await run("endpoint", "add", "--client", "code", "--name", "m",
    "--purpose", "audio_tts", "--provider", "codex-subscription");
  assert.equal(result.exitCode, 2);
  assert.match(envelope.error.message, /cannot serve audio_tts/);
});

test("config set rejects endpoint paths and points at endpoint commands", async (t) => {
  const { run } = await withCli(t);
  const { result, envelope } = await run("config", "set", "clients.code.endpoints.0.name", "x");
  assert.equal(result.exitCode, 2);
  assert.equal(envelope.error.code, "use_endpoint_command");
});

test("config set and unset round-trip a dotted key", async (t) => {
  const { run, readConfig } = await withCli(t);
  await run("config", "set", "server.proxy.enabled", "true");
  assert.equal((await readConfig()).server.proxy.enabled, true);
  await run("config", "unset", "server.proxy.enabled");
  assert.deepEqual((await readConfig()).server.proxy, {});
});

test("model list resolves public names to their endpoint", async (t) => {
  const { run } = await withCli(t);
  await run("endpoint", "add", "--client", "code", "--name", "ds", "--type", "anthropic", "--base-url", "https://x", "--models", "m1");
  const { envelope } = await run("model", "list", "--client", "code");
  assert.deepEqual(envelope.data.models[0], { id: "m1", endpoint: envelope.data.models[0].endpoint, upstream: "m1", matched_by: "models" });
});
