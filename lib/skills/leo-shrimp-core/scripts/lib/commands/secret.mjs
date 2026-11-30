import { parseFlags, flagValue, requireFlag } from "../cli/args.mjs";
import { CliError } from "../cli/errors.mjs";
import { findEndpoint } from "../config/workspace.mjs";

export function registerSecretCommands(registry) {
  registry.register({
    name: "secret.list",
    group: "secret",
    aliases: ["key list", "key ls"],
    description: "List secret state per endpoint (never the value)",
    handler: ({ context }) => {
      const workspace = context.openWorkspace();
      const items = [];
      for (const [client, body] of Object.entries(workspace.config.clients || {})) {
        for (const endpoint of body?.endpoints || []) {
          items.push({
            endpoint_id: endpoint.id,
            client,
            name: endpoint.name,
            secret_state: secretState(workspace.secrets.api_keys?.[endpoint.id]),
          });
        }
      }
      return { items, count: items.length };
    },
  });

  registry.register({
    name: "secret.get",
    group: "secret",
    aliases: ["key get"],
    description: "Show one endpoint's secret state",
    handler: ({ context, args }) => {
      const endpointId = requireEndpointId(args);
      const workspace = context.openWorkspace();
      ensureEndpoint(workspace, endpointId);
      return { endpoint_id: endpointId, secret_state: secretState(workspace.secrets.api_keys?.[endpointId]) };
    },
  });

  registry.register({
    name: "secret.set",
    group: "secret",
    aliases: ["key set"],
    description: "Set an endpoint API key, or an env: reference with --api-key-env",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags, positionals } = parseFlags(args, { value: ["endpoint-id", "id", "api-key", "api-key-env"] });
      const endpointId = flagValue(flags, "endpoint-id", "id") || positionals[0];
      if (!endpointId) throw new CliError({ code: "missing_flag", message: "--endpoint-id is required", fields: ["endpoint-id"] });
      const apiKey = flagValue(flags, "api-key");
      const apiKeyEnv = flagValue(flags, "api-key-env");
      if (!apiKey && !apiKeyEnv) {
        throw new CliError({ code: "missing_flag", message: "Provide --api-key or --api-key-env", fields: ["api-key", "api-key-env"] });
      }
      const workspace = context.openWorkspace();
      ensureEndpoint(workspace, endpointId);
      workspace.secrets.api_keys[endpointId] = apiKeyEnv ? `env:${apiKeyEnv}` : apiKey;
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { endpoint_id: endpointId, secret_state: secretState(workspace.secrets.api_keys[endpointId]), ...saved };
    },
  });

  registry.register({
    name: "secret.unset",
    group: "secret",
    aliases: ["key unset", "key rm"],
    description: "Remove an endpoint's stored secret",
    mutating: true,
    dryRun: true,
    handler: ({ context, args, globals }) => {
      const { flags, positionals } = parseFlags(args, { value: ["endpoint-id", "id"] });
      const endpointId = flagValue(flags, "endpoint-id", "id") || positionals[0];
      if (!endpointId) throw new CliError({ code: "missing_flag", message: "--endpoint-id is required", fields: ["endpoint-id"] });
      const workspace = context.openWorkspace();
      ensureEndpoint(workspace, endpointId);
      const existed = workspace.secrets.api_keys[endpointId] != null;
      delete workspace.secrets.api_keys[endpointId];
      const saved = workspace.save({ dryRun: globals.dryRun });
      return { endpoint_id: endpointId, removed: existed, ...saved };
    },
  });
}

function requireEndpointId(args) {
  const { flags, positionals } = parseFlags(args, { value: ["id", "endpoint-id"] });
  const id = flagValue(flags, "endpoint-id", "id") || positionals[0];
  if (!id) throw new CliError({ code: "missing_flag", message: "--endpoint-id is required", fields: ["endpoint-id"] });
  return id;
}

function ensureEndpoint(workspace, id) {
  if (!findEndpoint(workspace, id)) {
    throw new CliError({ type: "not_found", code: "endpoint_not_found", message: `Endpoint not found: ${id}` });
  }
}

function secretState(value) {
  if (value == null || value === "") return "missing";
  return String(value).startsWith("env:") ? String(value) : "stored";
}
