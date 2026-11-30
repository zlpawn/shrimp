import { parseFlags, flagValue, asBool } from "../cli/args.mjs";
import { CliError } from "../cli/errors.mjs";
import {
  assertServerEntryExists, gatewayStatus, readLog, resolveCliPort, startGateway, stopGateway,
} from "../runtime/process.mjs";

export function registerProcessCommands(registry) {
  registry.register({
    name: "start",
    group: "runtime",
    aliases: ["up"],
    description: "Start the gateway in the background and wait for health",
    mutating: true,
    handler: async ({ context, globals }) => {
      assertServerEntryExists();
      const port = resolveCliPort({ globals, env: context.env, paths: context.paths });
      if (globals.dryRun) return { dryRun: true, wouldStart: { port, dataDir: context.dataDir } };
      return startGateway({ paths: context.paths, port, env: context.env, logRoot: context.cwd });
    },
  });

  registry.register({
    name: "stop",
    group: "runtime",
    aliases: ["down"],
    description: "Stop the gateway (SIGTERM, then SIGKILL with --force)",
    mutating: true,
    handler: async ({ context, args }) => {
      const { flags } = parseFlags(args, { boolean: ["force"] });
      return stopGateway({ paths: context.paths, force: asBool(flags.force) ?? false });
    },
  });

  registry.register({
    name: "restart",
    group: "runtime",
    aliases: ["reboot"],
    description: "Stop then start the gateway",
    mutating: true,
    handler: async ({ context, globals }) => {
      assertServerEntryExists();
      const port = resolveCliPort({ globals, env: context.env, paths: context.paths });
      const stopped = await stopGateway({ paths: context.paths, force: true });
      const started = await startGateway({ paths: context.paths, port, env: context.env, logRoot: context.cwd });
      return { stopped, started };
    },
  });

  registry.register({
    name: "status",
    group: "runtime",
    aliases: ["st", "ps"],
    description: "Show whether the gateway is running, with health details",
    handler: ({ context, globals }) => gatewayStatus({
      paths: context.paths,
      port: resolveCliPort({ globals, env: context.env, paths: context.paths }),
    }),
  });

  registry.register({
    name: "logs",
    group: "runtime",
    aliases: ["log"],
    description: "Tail the gateway log (default: last 40 lines)",
    handler: ({ context, args }) => {
      const { flags } = parseFlags(args, { value: ["lines", "n"] });
      const lines = Number(flagValue(flags, "lines", "n") || 40);
      return readLog(context.paths, { lines });
    },
  });

  registry.register({
    name: "reload",
    group: "runtime",
    description: "Make a running gateway pick up config changes (save, else restart)",
    mutating: true,
    handler: async ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: ["mode"] });
      const mode = flagValue(flags, "mode") || "auto";
      if (!["auto", "save", "restart"].includes(mode)) {
        throw new CliError({ code: "invalid_mode", message: `Unknown --mode '${mode}'` });
      }
      const status = await gatewayStatus({
        paths: context.paths,
        port: resolveCliPort({ globals, env: context.env, paths: context.paths }),
      });
      if (!status.running) return { reloaded: false, reason: "not_running", mode };

      if (mode !== "restart") {
        const saved = await postConfigSave(status.metadata.port, context.env);
        if (saved.ok) return { reloaded: true, via: "config_save", ...saved.body };
      }
      if (mode === "save") {
        throw new CliError({ type: "runtime", code: "save_failed", message: "POST /v1/config/save failed; retry with --mode restart." });
      }

      const stopped = await stopGateway({ paths: context.paths, force: true });
      const started = await startGateway({ paths: context.paths, port: status.metadata.port, env: context.env, logRoot: context.cwd });
      return { reloaded: true, via: "restart", stopped, started };
    },
  });
}

/** `config/save` is behind the gateway API key when one is configured. */
async function postConfigSave(port, env = {}) {
  const key = env.SHRIMP_API_KEY || env.GATEWAY_API_KEY || "";
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/config/save`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: "{}",
      signal: AbortSignal.timeout(3000),
    });
    return { ok: response.ok, body: response.ok ? await response.json().catch(() => ({})) : { status: response.status } };
  } catch (error) {
    return { ok: false, body: { error: error.message } };
  }
}
