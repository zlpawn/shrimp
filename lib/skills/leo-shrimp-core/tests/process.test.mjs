import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gatewayStatus, resolveCliPort } from "../scripts/lib/runtime/process.mjs";

async function dataDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "leo-shrimp-status-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("port precedence: flag > env > config > 8787", async (t) => {
  const dir = await dataDir(t);
  const paths = { configPath: path.join(dir, "gateway.config.json") };
  await writeFile(paths.configPath, JSON.stringify({ server: { port: 9001 } }));

  assert.equal(resolveCliPort({ globals: { port: 7000 }, env: { SHRIMP_PORT: "8000" }, paths }), 7000);
  assert.equal(resolveCliPort({ globals: {}, env: { SHRIMP_PORT: "8000" }, paths }), 8000);
  assert.equal(resolveCliPort({ globals: {}, env: {}, paths }), 9001);
});

test("missing config falls back to 8787", async (t) => {
  const dir = await dataDir(t);
  const paths = { configPath: path.join(dir, "missing.json") };
  assert.equal(resolveCliPort({ globals: {}, env: {}, paths }), 8787);
});

test("no pid file means not running, even if something answers on the port", async (t) => {
  const dir = await dataDir(t);
  const paths = { pidPath: path.join(dir, "gateway.pid.json") };
  const status = await gatewayStatus({ paths, port: 8787 });
  assert.equal(status.running, false);
  assert.equal(status.metadata, undefined);
});
