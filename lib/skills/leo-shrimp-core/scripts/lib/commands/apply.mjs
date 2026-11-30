import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseFlags, flagValue } from "../cli/args.mjs";
import { CliError } from "../cli/errors.mjs";
import { compileConfig, exposedModels } from "../config/compile.mjs";
import { requireClient } from "../config/workspace.mjs";
import { readJson, writeJson } from "../config/store.mjs";
import { resolveCliPort } from "../runtime/process.mjs";

/**
 * `client apply` writes the gateway into a client application's own config, so
 * "pure CLI operation" closes without hand-editing app settings.
 *
 * Each target declares its file and format:
 *   claude-code  ~/.claude/settings.json   JSON, endpoint lives in `env`
 *   codex        ~/.codex/config.toml      TOML, provider block
 *
 * Both are merge-in-place: unrelated settings survive. `--dry-run` returns the
 * exact content that would be written, without touching disk.
 */
const TARGETS = {
  "claude-code": {
    client: "code",
    file: () => path.join(os.homedir(), ".claude", "settings.json"),
    render: claudeCodeSettings,
    merge: mergeJson,
  },
  codex: {
    client: "codex",
    file: () => path.join(os.homedir(), ".codex", "config.toml"),
    render: codexToml,
    merge: mergeTomlBlock,
  },
};

export function registerApplyCommands(registry) {
  registry.register({
    name: "client.apply",
    group: "client",
    aliases: ["c apply", "apply"],
    description: "Write the gateway into a client app's config (claude-code | codex)",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, {
        value: ["client", "target", "url", "settings"],
        boolean: ["force"],
      });
      const targetName = String(flagValue(flags, "target") || args[0] || "").toLowerCase();
      const target = TARGETS[targetName];
      if (!target) {
        throw new CliError({
          type: "usage",
          code: "unknown_target",
          message: `Unknown apply target '${targetName || ""}'. Allowed: ${Object.keys(TARGETS).join(", ")}.`,
        });
      }

      const workspace = context.openWorkspace();
      const compiled = compileConfig(workspace.config);
      const client = flagValue(flags, "client") || target.client;
      const clientConfig = requireClient(workspace, client);

      // `--port` is a global value flag, stripped from argv before this handler
      // runs; reading it from `flags` would always yield undefined.
      const port = resolveCliPort({ globals, env: context.env, paths: context.paths });
      const baseUrl = String(flagValue(flags, "url") || `http://127.0.0.1:${port}`).replace(/\/+$/, "");
      const settingsPath = String(flagValue(flags, "settings") || target.file());
      const models = exposedModels(compiled, client);

      if (!models.length) {
        throw new CliError({
          type: "conflict",
          code: "no_models",
          message: `Client '${client}' exposes no models; add an endpoint or model_mapping first.`,
        });
      }

      const content = target.render({ baseUrl, client, clientConfig, models });

      if (globals.dryRun) {
        return { target: targetName, client, settings: settingsPath, dry_run: true, content };
      }

      const existed = fs.existsSync(settingsPath);
      try {
        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        const next = target.merge(existed ? fs.readFileSync(settingsPath, "utf8") : "", content);
        fs.writeFileSync(settingsPath, next, "utf8");
      } catch (error) {
        throw new CliError({
          type: "runtime",
          code: "apply_failed",
          message: `Cannot write ${targetName} settings (${settingsPath}): ${error.message}`,
        });
      }

      return {
        target: targetName,
        client,
        settings: settingsPath,
        created: !existed,
        models,
        base_url: baseUrl,
        dry_run: false,
      };
    },
  });
}

/* ------------------------------------------------------------- claude code */

/**
 * Claude Code reads its endpoint from settings.json `env` and appends
 * `/v1/messages` to ANTHROPIC_BASE_URL, so the gateway is addressed by client
 * prefix. Slot names map to what Claude Code's /model picker shows.
 */
function claudeCodeSettings({ baseUrl, client, clientConfig }) {
  const slots = clientConfig?.model_slots || {};
  const env = {
    ANTHROPIC_BASE_URL: `${baseUrl}/${client}`,
    ANTHROPIC_AUTH_TOKEN: "shrimp",
  };
  for (const [slot, value] of Object.entries(slots)) {
    if (value) env[`ANTHROPIC_DEFAULT_${slot.toUpperCase()}_MODEL`] = value;
  }
  return { env };
}

/** Merge only our keys; every other key the user owns stays untouched. */
function mergeJson(existing, patch) {
  const base = existing.trim() ? JSON.parse(existing) : {};
  const env = { ...(base.env || {}), ...patch.env };
  return `${JSON.stringify({ ...base, env }, null, 2)}\n`;
}

/* -------------------------------------------------------------------- codex */

/**
 * Codex addresses a provider as `<base_url>/responses`, so base_url carries the
 * client prefix and /v1. The block is fenced with markers so re-applying
 * replaces it instead of appending a duplicate provider.
 */
function codexToml({ baseUrl, client, clientConfig }) {
  const wire = clientConfig?.protocol === "openai" ? "chat" : "responses";
  return [
    "[model_providers.shrimp]",
    'name = "Shrimp Gateway"',
    `base_url = "${baseUrl}/${client}/v1"`,
    `wire_api = "${wire}"`,
    "requires_openai_auth = false",
    "",
  ].join("\n");
}

const TOML_BEGIN = "# >>> leo-shrimp (managed block, edits are overwritten) >>>";
const TOML_END = "# <<< leo-shrimp <<<";

function mergeTomlBlock(existing, block) {
  const fenced = `${TOML_BEGIN}\n${block}${TOML_END}\n`;
  const pattern = new RegExp(`${escapeRegExp(TOML_BEGIN)}[\\s\\S]*?${escapeRegExp(TOML_END)}\\n?`);
  if (pattern.test(existing)) return existing.replace(pattern, fenced);
  const trimmed = existing.replace(/\s*$/, "");
  return trimmed ? `${trimmed}\n\n${fenced}` : fenced;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
