import { CliError } from "./errors.mjs";

/** Global flags accepted anywhere in argv, before or after the command path. */
const GLOBAL_VALUE_FLAGS = new Set([
  "format", "data-dir", "config-file", "secrets-file", "port", "root", "gateway-bin",
]);

const GLOBAL_BOOLEAN_FLAGS = new Set(["pretty", "json", "dry-run", "yes", "help", "test"]);

/**
 * Pull global flags out of argv regardless of position, leaving command tokens.
 * `--format pretty` and `--pretty` are equivalent.
 */
export function extractGlobalFlags(argv = []) {
  const globals = { format: "json", dryRun: false, yes: false, help: false };
  const tokens = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i]);
    if (!token.startsWith("--")) {
      tokens.push(token);
      continue;
    }

    const eq = token.indexOf("=");
    const name = eq > 0 ? token.slice(2, eq) : token.slice(2);
    const inline = eq > 0 ? token.slice(eq + 1) : undefined;

    if (GLOBAL_BOOLEAN_FLAGS.has(name)) {
      // `--dry-run=false` must mean off, not "unparseable, therefore a command
      // argument". Silently dropping it would turn a preview into a real write.
      let value = asBool(inline);
      if (value === undefined && inline === undefined) value = true;
      if (value === undefined) {
        throw new CliError({
          code: "invalid_flag_value",
          message: `--${name} takes a boolean, got '${inline}'`,
          fields: [name],
        });
      }
      Object.assign(globals, booleanFlag(name, value));
      continue;
    }
    if (GLOBAL_VALUE_FLAGS.has(name)) {
      const value = inline ?? argv[i + 1];
      if (value === undefined || (inline === undefined && String(value).startsWith("--"))) {
        throw new CliError({ code: "missing_flag_value", message: `Missing value for --${name}`, fields: [name] });
      }
      if (inline === undefined) i += 1;
      if (name === "format") globals.format = value;
      else globals[camel(name)] = value;
      continue;
    }
    tokens.push(token);
  }

  if (!["json", "pretty"].includes(globals.format)) {
    throw new CliError({ code: "invalid_format", message: `Unknown --format: ${globals.format}` });
  }
  return { globals, tokens };
}

function booleanFlag(name, value = true) {
  switch (name) {
    case "pretty": return { format: value ? "pretty" : "json" };
    case "json": return { format: value ? "json" : "pretty" };
    case "dry-run": return { dryRun: value };
    case "yes": return { yes: value };
    case "help": return { help: value };
    default: return { test: value };
  }
}

function camel(name) {
  return name.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}

/** Leading bare words form the command path; the rest are its arguments. */
export function splitArgv(tokens = []) {
  const path = [];
  for (const token of tokens) {
    if (String(token).startsWith("-")) break;
    path.push(token);
  }
  return { path, rest: tokens.slice(path.length) };
}

/**
 * Parse command tokens against a declared spec.
 *
 * Declared boolean flags also accept a following `true`/`false`/`1`/`0`/`yes`/`no`
 * token, because `--enabled false` is what users type; without this it would set
 * the flag and leave `false` as an ignored positional, applying the opposite of
 * what was asked. Any other leftover positional is an error rather than being
 * silently dropped.
 */
export function parseFlags(tokens = [], spec = {}) {
  const valueFlags = new Set(spec.value || []);
  const booleanFlags = new Set(spec.boolean || []);
  const flags = {};
  const positionals = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = String(tokens[i]);
    if (token === "--") {
      positionals.push(...tokens.slice(i + 1));
      break;
    }
    if (!token.startsWith("-")) {
      positionals.push(token);
      continue;
    }
    if (!token.startsWith("--")) {
      flags[token.slice(1)] = true;
      continue;
    }

    const eq = token.indexOf("=");
    if (eq > 0) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }

    const name = token.slice(2);
    if (booleanFlags.has(name)) {
      const next = tokens[i + 1];
      const bool = next == null ? undefined : asBool(next);
      if (bool !== undefined) {
        flags[name] = bool;
        i += 1;
      } else {
        flags[name] = true;
      }
      continue;
    }
    if (valueFlags.has(name)) {
      const next = tokens[i + 1];
      if (next == null || String(next).startsWith("--")) {
        throw new CliError({ code: "missing_flag_value", message: `Missing value for --${name}`, fields: [name] });
      }
      flags[name] = next;
      i += 1;
      continue;
    }
    flags[name] = true;
  }

  return { flags, positionals };
}

export function flagValue(flags, ...names) {
  for (const name of names) {
    if (flags[name] != null) return flags[name];
  }
  return undefined;
}

export function requireFlag(flags, name, message = `--${name} is required`) {
  const value = flags[name];
  if (value == null || value === "" || value === true) {
    throw new CliError({ code: "missing_flag", message, fields: [name] });
  }
  return value;
}

export function asBool(value) {
  if (value === true || value === "true" || value === "1" || value === "yes") return true;
  if (value === false || value === "false" || value === "0" || value === "no") return false;
  return undefined;
}

export function asJson(value, field) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new CliError({ code: "invalid_json", message: `Invalid JSON for --${field}`, fields: [field] });
  }
}

export function asCsv(value) {
  if (Array.isArray(value)) return value;
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
