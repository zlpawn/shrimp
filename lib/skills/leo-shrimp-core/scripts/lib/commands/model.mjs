import { parseFlags, flagValue } from "../cli/args.mjs";
import { CliError } from "../cli/errors.mjs";
import { compileConfig, exposedModels } from "../config/compile.mjs";
import { requireClient } from "../config/workspace.mjs";
import { resolveRoute } from "../gateway/router.mjs";

export function registerModelCommands(registry) {
  registry.register({
    name: "model.list",
    group: "model",
    aliases: ["models"],
    description: "List models a client exposes, resolved to their endpoint and upstream model",
    params: [{ name: "client" }],
    handler: ({ context, args }) => {
      const { flags } = parseFlags(args, { value: ["client"] });
      const client = flagValue(flags, "client") || args[0];
      const workspace = context.openWorkspace();
      const compiled = compileConfig(workspace.config);

      if (client) {
        requireClient(workspace, client);
        const models = exposedModels(compiled, client).map((id) => describe(compiled, client, id));
        return { client, models, count: models.length };
      }
      return {
        clients: Object.keys(compiled.clients).map((name) => {
          const models = exposedModels(compiled, name).map((id) => describe(compiled, name, id));
          return { client: name, models, count: models.length };
        }),
      };
    },
  });

  registry.register({
    name: "model.resolve",
    group: "model",
    aliases: ["resolve"],
    description: "Show which endpoint and upstream model a request model routes to",
    params: [{ name: "model", required: true }, { name: "client" }],
    handler: ({ context, args }) => {
      const { flags, positionals } = parseFlags(args, { value: ["client", "model"] });
      const model = flagValue(flags, "model") || positionals[0];
      if (!model) throw new CliError({ code: "missing_argument", message: "Usage: leo-shrimp model resolve <model> [--client <name>]" });
      const client = flagValue(flags, "client") || "code";
      const compiled = compileConfig(context.openWorkspace().config);
      const route = resolveRoute(compiled, { client, model });
      return {
        client,
        requested_model: model,
        matched_by: route.kind,
        endpoint: { id: route.endpoint.id, name: route.endpoint.name, type: route.endpoint.type || null },
        upstream_model: route.upstreamModel,
        base_url: route.endpoint.base_url || null,
      };
    },
  });
}

function describe(compiled, client, id) {
  try {
    const route = resolveRoute(compiled, { client, model: id });
    return { id, endpoint: route.endpoint.id, upstream: route.upstreamModel, matched_by: route.kind };
  } catch {
    return { id, endpoint: null, upstream: null, matched_by: "unroutable" };
  }
}
