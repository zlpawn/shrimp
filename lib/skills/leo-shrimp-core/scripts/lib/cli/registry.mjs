import { CliError } from "./errors.mjs";

/**
 * Minimal command registry. A command is a descriptor plus a handler that
 * receives `{ args, flags, globals, context }` and returns plain data.
 * Dotted names follow the `group.action` convention; spaces and aliases resolve.
 */
export function createRegistry() {
  const commands = new Map();
  const aliases = new Map();

  function register(descriptor) {
    if (!descriptor?.name) throw new Error("command name is required");
    const entry = {
      group: "general",
      aliases: [],
      params: [],
      mutating: false,
      dryRun: false,
      description: "",
      ...descriptor,
    };
    commands.set(entry.name, entry);
    aliases.set(entry.name.replaceAll(".", " "), entry.name);
    for (const alias of entry.aliases) aliases.set(alias.replaceAll(".", " "), entry.name);
    return entry;
  }

  function resolve(path = []) {
    for (let len = path.length; len >= 1; len -= 1) {
      const spaced = path.slice(0, len).join(" ").toLowerCase();
      const name = aliases.get(spaced);
      if (name) return { command: commands.get(name), name, rest: path.slice(len) };
    }
    return null;
  }

  function list() {
    return [...commands.values()].filter((c) => !c.hidden).sort((a, b) => a.name.localeCompare(b.name));
  }

  function helpData() {
    const groups = new Map();
    for (const command of list()) {
      if (!groups.has(command.group)) groups.set(command.group, []);
      groups.get(command.group).push({
        name: command.name.replaceAll(".", " "),
        description: command.description,
        aliases: command.aliases.slice(0, 3),
      });
    }
    return {
      usage: "leo-shrimp <command> [args] [flags]",
      tips: [
        "Default output is JSON for agents; add --pretty for humans.",
        "Global flags: --format json|pretty, --data-dir <dir>, --config-file <file>, --port <n>, --dry-run, --yes.",
        "Every mutating command supports --dry-run unless its schema says otherwise.",
      ],
      groups: [...groups.entries()].map(([name, commands]) => ({ name, commands })),
    };
  }

  async function dispatch(path, { args = [], flags = {}, globals = {}, context = {} } = {}) {
    const resolved = resolve(path);
    if (!resolved) {
      throw new CliError({
        type: "usage",
        code: "unknown_command",
        message: `Unknown command: ${path.join(" ")}`,
        hint: "Run `leo-shrimp help` for the command list.",
      });
    }
    if (globals.dryRun && resolved.command.mutating && !resolved.command.dryRun) {
      throw new CliError({
        type: "usage",
        code: "dry_run_unsupported",
        message: `${resolved.name} does not support --dry-run`,
      });
    }
    const data = await resolved.command.handler({
      args: [...resolved.rest, ...args],
      flags,
      globals,
      context,
    });
    return { command: resolved.name, data: data ?? {} };
  }

  return { register, resolve, list, helpData, dispatch };
}
