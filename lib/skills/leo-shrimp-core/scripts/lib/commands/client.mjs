import crypto from "node:crypto";
import { parseFlags, flagValue, requireFlag } from "../cli/args.mjs";
import { CliError } from "../cli/errors.mjs";
import { requireClient } from "../config/workspace.mjs";

export function registerClientCommands(registry) {
  registry.register({
    name: "client.list",
    group: "client",
    aliases: ["c ls"],
    description: "List clients with endpoint counts",
    handler: ({ context }) => {
      const workspace = context.openWorkspace();
      const items = Object.entries(workspace.config.clients || {}).map(([name, body]) => summarize(name, body));
      return { items, count: items.length };
    },
  });

  registry.register({
    name: "client.get",
    group: "client",
    aliases: ["c get"],
    description: "Get one client and its endpoints",
    handler: ({ context, args }) => {
      const { flags } = parseFlags(args, { value: ["client"] });
      const name = flagValue(flags, "client") || args[0];
      if (!name) throw new CliError({ code: "missing_flag", message: "--client is required", fields: ["client"] });
      const workspace = context.openWorkspace();
      const body = requireClient(workspace, name);
      return {
        ...summarize(name, body),
        model_slots: body.model_slots || {},
        endpoints: (body.endpoints || []).map((endpoint) => ({
          id: endpoint.id,
          name: endpoint.name,
          purpose: endpoint.purpose || "chat",
          type: endpoint.type || null,
          enabled: endpoint.enabled !== false,
          secret_state: secretState(workspace.secrets.api_keys?.[endpoint.id]),
        })),
      };
    },
  });

  registry.register({
    name: "client.add",
    group: "client",
    aliases: ["c add"],
    description: "Add a client group (optionally copy endpoints from another with --from)",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: ["client", "from", "protocol", "display-name"] });
      const name = requireFlag(flags, "client");
      const workspace = context.openWorkspace();
      if (workspace.config.clients?.[name]) {
        throw new CliError({ type: "conflict", code: "client_exists", message: `Client '${name}' already exists.` });
      }
      const body = { endpoints: [] };
      if (flags.protocol) body.protocol = flags.protocol;
      if (flags["display-name"]) body.display_name = flags["display-name"];

      if (flags.from) {
        const source = requireClient(workspace, flags.from);
        body.endpoints = cloneEndpoints(source.endpoints || [], workspace);
      }
      workspace.config.clients = { ...(workspace.config.clients || {}), [name]: body };
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { client: summarize(name, body), ...saved };
    },
  });

  registry.register({
    name: "client.rename",
    group: "client",
    aliases: ["c rename"],
    description: "Rename a client's display label (the key stays stable for URLs)",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: ["client", "name"] });
      const name = requireFlag(flags, "client");
      const displayName = requireFlag(flags, "name");
      const workspace = context.openWorkspace();
      const body = requireClient(workspace, name);
      body.display_name = displayName;
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { client: summarize(name, body), ...saved };
    },
  });

  registry.register({
    name: "client.remove",
    group: "client",
    aliases: ["c rm"],
    description: "Remove a client and its endpoints' secrets",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: ["client"] });
      const name = requireFlag(flags, "client");
      if (!globals.yes) {
        throw new CliError({ type: "conflict", code: "confirmation_required", message: `Refusing to remove client '${name}' without --yes` });
      }
      const workspace = context.openWorkspace();
      const body = requireClient(workspace, name);
      for (const endpoint of body.endpoints || []) delete workspace.secrets.api_keys?.[endpoint.id];
      delete workspace.config.clients[name];
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { removed: name, ...saved };
    },
  });

  registry.register({
    name: "client.copy",
    group: "client",
    aliases: ["c copy"],
    description: "Copy endpoints from one client to another (--mode replace|merge|fill-empty)",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: ["from", "to", "mode"] });
      const from = requireFlag(flags, "from");
      const to = requireFlag(flags, "to");
      const mode = flags.mode || "replace";
      if (!["replace", "merge", "fill-empty"].includes(mode)) {
        throw new CliError({ code: "invalid_mode", message: `Unknown --mode '${mode}'` });
      }
      const workspace = context.openWorkspace();
      const source = requireClient(workspace, from);
      const target = workspace.config.clients[to] || { endpoints: [] };
      if (mode === "fill-empty" && target.endpoints?.length) {
        return { copied: 0, kept: target.endpoints.length, mode };
      }
      const cloned = cloneEndpoints(source.endpoints || [], workspace);
      const kept = mode === "merge" ? target.endpoints || [] : [];
      workspace.config.clients[to] = { ...target, endpoints: [...kept, ...cloned] };
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { copied: cloned.length, kept: kept.length, mode, ...saved };
    },
  });

  registry.register({
    name: "client.slots.get",
    group: "client",
    aliases: ["slots get"],
    description: "Get a client's model slots (Claude Code opus/sonnet/haiku/fable)",
    handler: ({ context, args }) => {
      const { flags } = parseFlags(args, { value: ["client"] });
      const name = flagValue(flags, "client") || args[0] || "code";
      const workspace = context.openWorkspace();
      return { client: name, slots: requireClient(workspace, name).model_slots || {} };
    },
  });

  registry.register({
    name: "client.slots.set",
    group: "client",
    aliases: ["slots set"],
    description: "Set a client's model slots; pass an empty value to clear one",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const slots = ["opus", "sonnet", "haiku", "fable"];
      const { flags } = parseFlags(args, { value: ["client", ...slots] });
      const name = flagValue(flags, "client") || "code";
      const workspace = context.openWorkspace();
      const body = requireClient(workspace, name);
      body.model_slots = { ...(body.model_slots || {}) };
      for (const slot of slots) {
        if (flags[slot] === undefined) continue;
        if (flags[slot] === "") delete body.model_slots[slot];
        else body.model_slots[slot] = flags[slot];
      }
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { client: name, slots: body.model_slots, ...saved };
    },
  });
}

function summarize(name, body) {
  return {
    client: name,
    display_name: body?.display_name || name,
    protocol: body?.protocol || (name === "codex" || name === "deeptutor" ? "openai" : "anthropic"),
    endpoint_count: body?.endpoints?.length || 0,
  };
}

function secretState(value) {
  if (value == null || value === "") return "missing";
  return String(value).startsWith("env:") ? String(value) : "stored";
}

/** Deep-clone endpoints under fresh ids so secrets follow the copy. */
function cloneEndpoints(endpoints, workspace) {
  return endpoints.map((endpoint) => {
    const copy = structuredClone(endpoint);
    const previousId = copy.id;
    copy.id = `ep_${crypto.randomUUID()}`;
    const secret = workspace.secrets.api_keys?.[previousId];
    if (secret != null) workspace.secrets.api_keys[copy.id] = secret;
    return copy;
  });
}
