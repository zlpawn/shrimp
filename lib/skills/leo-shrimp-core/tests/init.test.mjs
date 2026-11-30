import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const CLI = path.resolve(import.meta.dirname, "../scripts/cli.mjs");

function run(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: result.status, out: JSON.parse(result.stdout), err: result.stderr };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shrimp-init-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("init writes a starter config that already validates", (t) => {
  const dir = tempDir(t);
  const { out } = run(["init", "--data-dir", dir]);
  assert.equal(out.ok, true);
  assert.equal(out.data.created.length, 2);

  const validate = run(["config", "validate", "--data-dir", dir]);
  assert.equal(validate.out.data.valid, true);

  const config = JSON.parse(fs.readFileSync(path.join(dir, "gateway.config.json"), "utf8"));
  assert.deepEqual(Object.keys(config.clients), ["code", "desktop", "codex"]);
  assert.equal(config.clients.codex.protocol, "responses");
  assert.equal(config.clients.code.model_slots.opus, "claude-opus");
});

test("the secrets file is created with owner-only permissions", (t) => {
  const dir = tempDir(t);
  run(["init", "--data-dir", dir]);
  const mode = fs.statSync(path.join(dir, "gateway.secrets.json")).mode & 0o777;
  assert.equal(mode, 0o600);
});

test("init never overwrites an existing config", (t) => {
  const dir = tempDir(t);
  run(["init", "--data-dir", dir]);
  const before = fs.readFileSync(path.join(dir, "gateway.config.json"), "utf8");

  const { out } = run(["init", "--data-dir", dir]);
  assert.equal(out.data.created.length, 0);
  assert.equal(out.data.existing.length, 2);
  assert.equal(fs.readFileSync(path.join(dir, "gateway.config.json"), "utf8"), before);
});

test("init --dry-run reports without writing", (t) => {
  const dir = tempDir(t);
  const { out } = run(["init", "--data-dir", dir, "--dry-run"]);
  assert.equal(out.data.dry_run, true);
  assert.equal(out.data.created.length, 2);
  assert.equal(fs.existsSync(path.join(dir, "gateway.config.json")), false);
});

test("init returns the next steps for a fresh install", (t) => {
  const dir = tempDir(t);
  const { out } = run(["init", "--data-dir", dir]);
  assert.equal(out.data.next.length, 3);
  assert.match(out.data.next[0], /endpoint add/);
});
