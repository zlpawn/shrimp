import { parseFlags, flagValue } from "../cli/args.mjs";
import { CliError } from "../cli/errors.mjs";
import { getPath, parseValue, setPath, deletePath } from "../config/store.mjs";

export function registerConfigCommands(registry) {
  registry.register({
    name: "config.get",
    group: "config",
    aliases: ["cfg get", "config show"],
    description: "Read config (whole object, or one dotted path with --path)",
    handler: ({ context, args }) => {
      const { flags } = parseFlags(args, { value: ["path"] });
      const dotted = flagValue(flags, "path") || args[0];
      const workspace = context.openWorkspace();
      if (dotted) return { path: dotted, value: getPath(workspace.config, dotted) ?? null };
      return {
        config: workspace.config,
        paths: { config: context.paths.configPath, secrets: context.paths.secretsPath },
        valid: workspace.validate().length === 0,
      };
    },
  });

  registry.register({
    name: "config.set",
    group: "config",
    aliases: ["cfg set"],
    description: "Set one config value by dotted path (e.g. server.port 8787)",
    mutating: true,
    dryRun: true,
    params: [{ name: "path", required: true }, { name: "value", required: true }],
    handler: ({ context, args, globals }) => {
      const { flags, positionals } = parseFlags(args, { value: ["path"] });
      const dotted = flagValue(flags, "path") || positionals[0];
      const rawValue = positionals[1];
      if (!dotted || rawValue === undefined) {
        throw new CliError({ code: "missing_argument", message: "Usage: leo-shrimp config set <dotted.path> <value>" });
      }
      if (dotted.startsWith("clients.") && /\.endpoints(\.|$)/.test(dotted)) {
        throw new CliError({
          code: "use_endpoint_command",
          message: "Use `endpoint add/update` to change endpoints; it validates purpose/provider rules.",
          hint: "Known endpoint commands: ep add, ep set, ep rm, ep default, ep on/off",
        });
      }
      const workspace = context.openWorkspace();
      const previous = getPath(workspace.config, dotted) ?? null;
      setPath(workspace.config, dotted, parseValue(rawValue));
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { path: dotted, previous, value: getPath(workspace.config, dotted), ...saved };
    },
  });

  registry.register({
    name: "config.unset",
    group: "config",
    aliases: ["cfg unset"],
    description: "Delete one config key by dotted path",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: ["path"] });
      const dotted = flagValue(flags, "path") || args[0];
      if (!dotted) throw new CliError({ code: "missing_argument", message: "Usage: leo-shrimp config unset <dotted.path>" });
      const workspace = context.openWorkspace();
      const removed = deletePath(workspace.config, dotted);
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { path: dotted, removed, ...saved };
    },
  });

  registry.register({
    name: "config.validate",
    group: "config",
    aliases: ["cfg validate", "validate", "cfg check"],
    description: "Validate the gateway config against the schema",
    handler: ({ context }) => {
      const workspace = context.openWorkspace();
      const issues = workspace.validate();
      return {
        valid: issues.length === 0,
        path: context.paths.configPath,
        clients: Object.keys(workspace.config.clients || {}),
        endpoint_count: Object.values(workspace.config.clients || {})
          .reduce((sum, body) => sum + (body?.endpoints?.length || 0), 0),
        issues,
      };
    },
  });

  registry.register({
    name: "config.paths",
    group: "config",
    aliases: ["cfg paths"],
    description: "Show resolved data dir, config and secrets paths",
    handler: ({ context }) => ({ dataDir: context.dataDir, ...context.paths }),
  });
}

