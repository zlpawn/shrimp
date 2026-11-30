import fs from "node:fs";
import path from "node:path";
import { CliError } from "../cli/errors.mjs";
import { parseFlags, asBool } from "../cli/args.mjs";

/**
 * A fresh config that already routes: three client groups pointed at the same
 * local placeholder, plus the model slots Claude Code's picker expects. The
 * user only has to add endpoints and keys, not learn the schema first.
 */
const TEMPLATE_CONFIG = {
  server: { host: "127.0.0.1", port: 8787 },
  clients: {
    code: {
      display_name: "Claude Code",
      model_slots: { opus: "claude-opus", sonnet: "claude-sonnet", haiku: "claude-haiku" },
      endpoints: [],
    },
    desktop: { display_name: "Claude Desktop", endpoints: [] },
    codex: { display_name: "Codex", protocol: "responses", endpoints: [] },
  },
};

export function registerInitCommands(registry) {
  registry.register({
    name: "init",
    group: "config",
    aliases: ["bootstrap"],
    description: "Create a starter gateway.config.json and empty secrets file if missing",
    mutating: true,
    dryRun: true,
    handler: ({ context, globals, args }) => {
      const { flags } = parseFlags(args, { boolean: ["force"] });
      const force = asBool(flags.force) || asBool(globals.force);
      const created = [];
      const existing = [];
      const skipped = [];

      for (const [filePath, body, mode] of filesToWrite(context.paths)) {
        if (fs.existsSync(filePath) && !force) {
          existing.push(filePath);
          skipped.push(filePath);
          continue;
        }
        created.push(filePath);
        if (globals.dryRun) continue;
        try {
          fs.mkdirSync(path.dirname(filePath), { recursive: true });
          fs.writeFileSync(filePath, body, { encoding: "utf8", ...(mode ? { mode } : {}) });
        } catch (error) {
          throw new CliError({ type: "runtime", code: "init_failed", message: `${filePath}: ${error.message}` });
        }
      }

      return {
        created,
        existing,
        dry_run: Boolean(globals.dryRun),
        next: created.length
          ? [
              "leo-shrimp endpoint add --client code --name <name> --type anthropic --base-url <url> --models <model> --default",
              "leo-shrimp secret set --endpoint-id <id> --api-key-env <ENV_VAR>",
              "leo-shrimp start",
            ]
          : [],
      };
    },
  });
}

function filesToWrite(paths) {
  return [
    [paths.configPath, `${JSON.stringify(TEMPLATE_CONFIG, null, 2)}\n`],
    [paths.secretsPath, `${JSON.stringify({ api_keys: {} }, null, 2)}\n`, 0o600],
  ];
}
