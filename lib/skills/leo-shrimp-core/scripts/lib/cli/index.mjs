import { createRegistry } from "./registry.mjs";
import { extractGlobalFlags, splitArgv } from "./args.mjs";
import { errorEnvelope, render, successEnvelope } from "./output.mjs";
import { toCliError } from "./errors.mjs";
import { createContext } from "./context.mjs";
import { registerEndpointCommands } from "../commands/endpoint.mjs";
import { registerConfigCommands } from "../commands/config.mjs";
import { registerSecretCommands } from "../commands/secret.mjs";
import { registerClientCommands } from "../commands/client.mjs";
import { registerModelCommands } from "../commands/model.mjs";
import { registerProcessCommands } from "../commands/process.mjs";
import { registerInitCommands } from "../commands/init.mjs";
import { registerApplyCommands } from "../commands/apply.mjs";

export function buildRegistry() {
  const registry = createRegistry();
  registerInitCommands(registry);
  registerConfigCommands(registry);
  registerEndpointCommands(registry);
  registerSecretCommands(registry);
  registerClientCommands(registry);
  registerApplyCommands(registry);
  registerModelCommands(registry);
  registerProcessCommands(registry);
  return registry;
}

/**
 * CLI entry: parse globals, resolve the command, run it, print one envelope.
 * Exit code is derived from the error type; stdout stays machine-readable.
 */
export async function runCli(argv = process.argv.slice(2), { io = console, env = process.env, cwd = process.cwd(), registry } = {}) {
  const started = Date.now();
  let format = "json";
  let command = "";
  try {
    const { globals, tokens } = extractGlobalFlags(argv);
    format = globals.format;
    const { path, rest } = splitArgv(tokens);
    command = path.join(".");

    const cmdRegistry = registry || buildRegistry();
    if (!path.length || path[0] === "help" || globals.help) {
      const help = cmdRegistry.helpData();
      io.log(render(successEnvelope({ command: "help", data: help }), "pretty"));
      return { exitCode: 0 };
    }

    const context = createContext({ globals, env, cwd });
    const { command: resolvedName, data } = await cmdRegistry.dispatch(path, {
      args: rest,
      flags: {},
      globals,
      context,
    });
    command = resolvedName;
    const envelope = successEnvelope({
      command: resolvedName,
      data,
      meta: { duration_ms: Date.now() - started, dry_run: Boolean(globals.dryRun) },
    });
    io.log(render(envelope, format));
    return { exitCode: 0, envelope };
  } catch (rawError) {
    const error = toCliError(rawError);
    const envelope = errorEnvelope({ command, error: error.toJSON() });
    io.error(render(envelope, format));
    return { exitCode: error.exitCode, envelope };
  }
}
