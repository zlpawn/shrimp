import { parseFlags, flagValue, asBool, asCsv, asJson, requireFlag } from "../cli/args.mjs";
import { CliError } from "../cli/errors.mjs";
import {
  addEndpoint, buildEndpoint, getEndpoint, listEndpoints, removeEndpoint,
  setDefaultEndpoint, setEndpointEnabled, summarizeEndpoint, updateEndpoint,
} from "../config/mutations.mjs";

const VALUE_FLAGS = ["client", "id", "name", "type", "purpose", "provider", "base-url", "auth", "models",
  "model-mapping", "upstream-model", "vision-model", "embedding-model", "dimensions", "options",
  "api-key", "api-key-env", "proxy-mode", "proxy-url", "key-strategy",
  "capabilities", "model-capabilities", "model-labels"];
const BOOLEAN_FLAGS = ["enabled", "default", "is-default", "expose-models", "vision-fallback-enabled"];

export function registerEndpointCommands(registry) {
  registry.register({
    name: "endpoint.list",
    group: "endpoint",
    aliases: ["ep ls", "ep list"],
    description: "List endpoints (optionally filtered by client or purpose)",
    params: [{ name: "client" }, { name: "purpose" }],
    handler: ({ context, args }) => {
      const { flags } = parseFlags(args, { value: ["client", "purpose"] });
      const items = listEndpoints(context.openWorkspace(), flags);
      return { items, count: items.length };
    },
  });

  registry.register({
    name: "endpoint.get",
    group: "endpoint",
    aliases: ["ep get"],
    description: "Get one endpoint including its full config object",
    params: [{ name: "id", required: true }],
    handler: ({ context, args }) => {
      const id = endpointId(args);
      return getEndpoint(context.openWorkspace(), id);
    },
  });

  registry.register({
    name: "endpoint.add",
    group: "endpoint",
    aliases: ["ep add"],
    description: "Add an endpoint (chat, embedding, vision_fallback, web_search, media)",
    mutating: true,
    dryRun: true,
    params: VALUE_FLAGS.map((name) => ({ name })),
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: VALUE_FLAGS, boolean: BOOLEAN_FLAGS });
      const client = requireFlag(flags, "client");
      const endpoint = buildEndpoint(readEndpointInput(flags));
      const workspace = context.openWorkspace();
      addEndpoint(workspace, {
        client,
        endpoint,
        apiKey: flagValue(flags, "api-key"),
        apiKeyEnv: flagValue(flags, "api-key-env"),
      });
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { endpoint: summarizeEndpoint(client, endpoint, workspace.secrets), ...saved };
    },
  });

  registry.register({
    name: "endpoint.update",
    group: "endpoint",
    aliases: ["ep set", "ep update"],
    description: "Update fields on an existing endpoint",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: VALUE_FLAGS, boolean: BOOLEAN_FLAGS });
      const id = endpointId(args, flags);
      const workspace = context.openWorkspace();
      const endpoint = updateEndpoint(workspace, {
        id,
        patch: {
          ...readEndpointInput(flags, { partial: true }),
          // Secret rotation is part of updating an endpoint; the command would
          // otherwise report success while the old key stayed in place.
          api_key: flagValue(flags, "api-key"),
          api_key_env: flagValue(flags, "api-key-env"),
        },
      });
      const saved = workspace.save({ dryRun: globals.dryRun });
      const { client } = getEndpoint(workspace, id);
      return { endpoint: summarizeEndpoint(client, endpoint, workspace.secrets), ...saved };
    },
  });

  registry.register({
    name: "endpoint.remove",
    group: "endpoint",
    aliases: ["ep rm", "ep del"],
    description: "Remove an endpoint and its stored secret",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: ["id"] });
      const id = endpointId(args, flags);
      if (!globals.yes) {
        throw new CliError({ type: "conflict", code: "confirmation_required", message: `Refusing to remove ${id} without --yes` });
      }
      const workspace = context.openWorkspace();
      const removed = removeEndpoint(workspace, id);
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { removed: summarizeEndpoint(removed.client, removed.endpoint, {}), ...saved };
    },
  });

  registry.register({
    name: "endpoint.default",
    group: "endpoint",
    aliases: ["ep default"],
    description: "Mark an endpoint as the default for its purpose",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags } = parseFlags(args, { value: ["id"] });
      const id = endpointId(args, flags);
      const workspace = context.openWorkspace();
      const found = setDefaultEndpoint(workspace, id);
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { endpoint: summarizeEndpoint(found.client, found.endpoint, workspace.secrets), ...saved };
    },
  });

  for (const [action, enabled] of [["enable", true], ["disable", false]]) {
    registry.register({
      name: `endpoint.${action}`,
      group: "endpoint",
      aliases: [`ep ${action === "enable" ? "on" : "off"}`],
      description: `${action === "enable" ? "Enable" : "Disable"} an endpoint`,
      mutating: true,
      dryRun: true,
      handler: ({ context, args, globals }) => {
        const { flags } = parseFlags(args, { value: ["id"] });
        const id = endpointId(args, flags);
        const workspace = context.openWorkspace();
        const found = setEndpointEnabled(workspace, id, enabled);
        const saved = workspace.save({ dryRun: globals.dryRun });
        return { endpoint: summarizeEndpoint(found.client, found.endpoint, workspace.secrets), ...saved };
      },
    });
  }
}

function endpointId(args, flags = {}) {
  const id = flagValue(flags, "id") || args[0];
  if (!id || String(id).startsWith("-")) {
    throw new CliError({ code: "missing_flag", message: "--id is required", fields: ["id"] });
  }
  return id;
}

function readEndpointInput(flags, { partial = false } = {}) {
  const input = {};
  const map = {
    name: "name", type: "type", purpose: "purpose", provider: "provider", auth: "auth",
    "base-url": "base_url", "upstream-model": "upstream_model", "vision-model": "vision_model",
    "embedding-model": "embedding_model", "proxy-mode": "proxy_mode", "proxy-url": "proxy_url",
    "key-strategy": "key_strategy",
  };
  for (const [flag, field] of Object.entries(map)) {
    if (flags[flag] !== undefined) input[field] = flags[flag];
  }
  if (flags.models !== undefined) input.models = asCsv(flags.models);
  if (flags["model-mapping"] !== undefined) input.model_mapping = asJson(flags["model-mapping"], "model-mapping");
  if (flags.options !== undefined) input.options = asJson(flags.options, "options");
  if (flags.capabilities !== undefined) input.capabilities = asJson(flags.capabilities, "capabilities");
  if (flags["model-capabilities"] !== undefined) input.model_capabilities = asJson(flags["model-capabilities"], "model-capabilities");
  if (flags["model-labels"] !== undefined) input.model_labels = asJson(flags["model-labels"], "model-labels");
  if (flags.dimensions !== undefined) input.dimensions = flags.dimensions;
  if (flags["expose-models"] !== undefined) input.expose_models = asBool(flags["expose-models"]) ?? true;
  if (flags["vision-fallback-enabled"] !== undefined) {
    input.vision_fallback_enabled = asBool(flags["vision-fallback-enabled"]) ?? true;
  }
  if (flags.enabled !== undefined) input.enabled = asBool(flags.enabled) ?? true;
  if (flags.default !== undefined || flags["is-default"] !== undefined) {
    input.is_default = asBool(flags.default ?? flags["is-default"]) ?? true;
  }
  if (!partial && !input.name) {
    throw new CliError({ code: "missing_flag", message: "--name is required", fields: ["name"] });
  }
  return input;
}
