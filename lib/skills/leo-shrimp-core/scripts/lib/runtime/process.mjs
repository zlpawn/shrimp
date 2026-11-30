import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CliError } from "../cli/errors.mjs";

/**
 * Process control for the gateway server. The server is spawned detached with
 * its own session so it survives the CLI exit; state lives in the pid file.
 */

const STARTUP_TIMEOUT_MS = 10_000;

export function readPid(pidPath) {
  if (!fs.existsSync(pidPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pidPath, "utf8"));
  } catch {
    return null;
  }
}

export function isRunning(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

export async function fetchHealth({ host = "127.0.0.1", port, timeoutMs = 1000 } = {}) {
  try {
    const response = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return { ok: false, status: response.status };
    return { ok: true, body: await response.json() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Is the process behind this pid file actually ours? A pid file outlives its
 * process (reboot, crash, another user's PID reuse), and signalling a stranger
 * is far worse than refusing to stop. The instance id we wrote at spawn time is
 * echoed by /health, so it is the only reliable identity check.
 */
export async function isOurGateway(metadata) {
  if (!metadata?.pid || !isRunning(metadata.pid)) return false;
  if (!metadata.instanceId) return false;
  const health = await fetchHealth({ port: metadata.port });
  return Boolean(health.ok) && health.body?.instance_id === metadata.instanceId;
}

export function serverEntry() {
  return path.resolve(import.meta.dirname, "../../server/main.mjs");
}

export async function startGateway({ paths, port, env = process.env, logRoot }) {
  const existing = readPid(paths.pidPath);
  if (existing && isRunning(existing.pid)) {
    const health = await fetchHealth({ port: existing.port });
    if (health.ok) return { alreadyRunning: true, ...existing, health: health.body };
    throw new CliError({
      type: "conflict",
      code: "stale_pid",
      message: `PID ${existing.pid} recorded in ${paths.pidPath} is alive but not answering health on ${existing.port}.`,
      hint: "Run `leo-shrimp stop --force` and start again.",
    });
  }

  // The port may belong to a gateway started outside this data dir. Failing here
  // is clearer than spawning a child that dies with EADDRINUSE while /health of
  // the other process makes the start look successful.
  const occupant = await fetchHealth({ port });
  if (occupant.ok) {
    throw new CliError({
      type: "conflict",
      code: "port_in_use",
      message: `Port ${port} already serves /health (instance ${occupant.body?.instance_id ?? "unknown"}).`,
      hint: "Stop the other gateway or start with a different --port.",
    });
  }

  const instanceId = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const stdoutFd = fs.openSync(paths.stdoutPath, "a");
  const stderrFd = fs.openSync(paths.stderrPath, "a");

  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [serverEntry()], {
    cwd: logRoot || paths.dataDir,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", stdoutFd, stderrFd],
    env: buildServerEnv({ env, paths, port, instanceId }),
  });
  child.unref();
  fs.closeSync(stdoutFd);
  fs.closeSync(stderrFd);

  const metadata = { pid: child.pid, port, instanceId, dataDir: paths.dataDir, startedAt: new Date().toISOString() };
  fs.writeFileSync(paths.pidPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");

  // The child can exit immediately (bad config, port race). Report that instead
  // of polling health for ten seconds and then blaming a timeout.
  let exited = null;
  child.once("exit", (code, signal) => { exited = { code, signal }; });

  const health = await waitForHealth(port, () => exited);
  if (!health.ok) {
    try { process.kill(child.pid, "SIGTERM"); } catch {}
    fs.rmSync(paths.pidPath, { force: true });
    throw new CliError({
      type: "runtime",
      code: "startup_failed",
      message: exited
        ? `Gateway exited during startup (code ${exited.code ?? "none"}, signal ${exited.signal ?? "none"}).`
        : `Gateway failed to become healthy on port ${port}.`,
      hint: `Check ${paths.stderrPath}`,
    });
  }
  return { alreadyRunning: false, ...metadata, health: health.body };
}

export function buildServerEnv({ env, paths, port, instanceId }) {
  return {
    ...env,
    SHRIMP_CONFIG_FILE: paths.configPath,
    SHRIMP_SECRETS_FILE: paths.secretsPath,
    SHRIMP_DATA_DIR: paths.dataDir,
    SHRIMP_PORT: String(port),
    SHRIMP_INSTANCE_ID: instanceId,
    SHRIMP_LOG_FILE: paths.logPath,
  };
}

export async function stopGateway({ paths, force = false }) {
  const metadata = readPid(paths.pidPath);
  if (!metadata) return { stopped: false, reason: "not_running" };
  if (!isRunning(metadata.pid)) {
    fs.rmSync(paths.pidPath, { force: true });
    return { stopped: false, reason: "stale_pid_cleaned", pid: metadata.pid };
  }

  // The pid may have been recycled since the file was written. Never signal a
  // process we cannot prove is ours — a stray SIGKILL to a user's editor or
  // build is unrecoverable.
  if (!(await isOurGateway(metadata))) {
    fs.rmSync(paths.pidPath, { force: true });
    return { stopped: false, reason: "stale_pid_cleaned", pid: metadata.pid };
  }

  const exited = await signalAndWait(metadata.pid, force);
  fs.rmSync(paths.pidPath, { force: true });
  return { stopped: true, pid: metadata.pid, forced: force && !exited };
}

async function signalAndWait(pid, force) {
  process.kill(pid, "SIGTERM");
  if (await waitForExit(pid, 5000)) return true;
  if (!force) {
    throw new CliError({
      type: "runtime",
      code: "stop_timeout",
      message: `Gateway PID ${pid} did not exit; re-run with --force to SIGKILL.`,
    });
  }
  try { process.kill(pid, "SIGKILL"); } catch {}
  return waitForExit(pid, 2000);
}

/**
 * Status is pid-file driven: without a pid file we report not running. A
 * healthy foreign process on the configured port is reported separately so it
 * is never mistaken for ours (the original gateway may be running there).
 */
export async function gatewayStatus({ paths, port }) {
  const metadata = readPid(paths.pidPath);
  if (!metadata) {
    const health = port ? await fetchHealth({ port }) : null;
    return {
      running: false,
      ...(health?.ok ? { foreignGatewayOnPort: port, foreignHealth: health.body } : {}),
    };
  }
  const alive = isRunning(metadata.pid);
  const health = alive ? await fetchHealth({ port: metadata.port }) : null;
  const ours = Boolean(health?.ok) && health.body?.instance_id === metadata.instanceId;
  return {
    running: alive && ours,
    metadata,
    health: health?.body || null,
    ...(health?.ok && !ours ? { foreignGatewayOnPort: metadata.port } : {}),
  };
}

/** Port for CLI lifecycle commands: explicit flag > env > config > 8787. */
export function resolveCliPort({ globals, env, paths }) {
  const flagPort = Number(globals.port);
  if (flagPort) return flagPort;
  const envPort = Number(env.SHRIMP_PORT || env.GATEWAY_PORT);
  if (envPort) return envPort;
  try {
    const config = JSON.parse(fs.readFileSync(paths.configPath, "utf8").replace(/^﻿/, ""));
    const configPort = Number(config?.server?.port);
    if (configPort) return configPort;
  } catch {
    // Fall through to the default when the config is missing or malformed.
  }
  return 8787;
}

/** Tail the app log without loading the whole file. */
export function readLog(paths, { lines = 40 } = {}) {
  const file = fs.existsSync(paths.logPath) ? paths.logPath : paths.stdoutPath;
  if (!fs.existsSync(file)) return { file, lines: [], exists: false };
  const content = fs.readFileSync(file, "utf8").trimEnd().split(/\r?\n/);
  return { file, lines: content.slice(-lines), exists: true };
}

function waitForHealth(port, hasExited) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  return (async () => {
    while (Date.now() < deadline) {
      if (hasExited?.()) return { ok: false, exited: hasExited() };
      const health = await fetchHealth({ port, timeoutMs: 500 });
      if (health.ok) return health;
      await sleep(100);
    }
    return { ok: false };
  })();
}

function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return (async () => {
    while (Date.now() < deadline) {
      if (!isRunning(pid)) return true;
      await sleep(80);
    }
    return !isRunning(pid);
  })();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function assertServerEntryExists() {
  const entry = serverEntry();
  if (!fs.existsSync(entry)) {
    throw new CliError({
      type: "runtime",
      code: "server_missing",
      message: `Server entry not found at ${entry}.`,
    });
  }
  return entry;
}

