import http from "node:http";
import { loadWorkspace } from "../config/workspace.mjs";
import { compileConfig } from "../config/compile.mjs";
import { createLogger } from "./logger.mjs";
import { resolveServerPaths } from "./paths.mjs";
import { createUpstream } from "./upstream.mjs";
import { createSearch } from "./search/index.mjs";
import { createVision } from "./vision.mjs";
import { createImageDescriber } from "./vision-describer.mjs";
import { routeRequest } from "../../routes.mjs";

/**
 * Server bootstrap: load config once, compile, then serve. The config snapshot
 * is swapped through POST /v1/config/save, which re-reads from disk.
 */
export function createGatewayServer({ env = process.env } = {}) {
  const paths = resolveServerPaths(env);
  const logger = createLogger({ filePath: paths.logFile });
  const state = { compiled: null, workspace: null, upstream: null, search: null, vision: null, reloads: 0 };

  function reload() {
    state.workspace = loadWorkspace(paths);
    state.compiled = compileConfig(state.workspace.config);
    state.upstream = createUpstream({
      server: state.compiled.server,
      secrets: state.workspace.secrets,
      env,
    });
    state.search = createSearch({
      compiled: state.compiled,
      secrets: state.workspace.secrets,
      env,
    });
    state.vision = createVision({
      compiled: state.compiled,
      describe: createImageDescriber({
        upstream: state.upstream,
        env,
        // A silent fallback failure is indistinguishable from "the model chose
        // to ignore the image"; log it so the cause is visible.
        onFailure: (detail) => logger.warn("vision_fallback_failed", detail),
      }),
    });
    state.reloads += 1;
    return state.compiled;
  }
  reload();

  const server = http.createServer(async (req, res) => {
    try {
      await routeRequest({ req, res, state, paths, logger, env, reload });
    } catch (error) {
      logger.error("request_failed", { method: req.method, url: req.url, message: error?.message });
      if (!res.headersSent) {
        res.writeHead(error?.statusCode || 500, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: { type: error?.code || "gateway_error", message: error?.message || String(error) } }));
      } else {
        res.end();
      }
    }
  });

  return { server, state, paths, logger, reload };
}

export async function startServer({ env = process.env } = {}) {
  const { server, state, paths, logger } = createGatewayServer({ env });
  const port = Number(env.SHRIMP_PORT || env.GATEWAY_PORT || state.compiled.server?.port || 8787);
  const host = env.SHRIMP_HOST || state.compiled.server?.host || "127.0.0.1";

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  logger.info("gateway_started", {
    host,
    port,
    data_dir: paths.dataDir,
    clients: Object.keys(state.compiled.clients || {}),
    instance_id: env.SHRIMP_INSTANCE_ID || null,
  });

  return { server, port, host, state, paths, logger };
}
