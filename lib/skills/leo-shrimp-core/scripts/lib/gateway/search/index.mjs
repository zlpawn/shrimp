import { createTavilyProvider } from "./providers/tavily.mjs";
import { WEB_SEARCH_TOOL } from "./tool-def.mjs";
import { appendSearchTurn, injectSearchTool, toolCallsIn } from "../../adapters/search-turns.mjs";

/**
 * Web search injection: run the tool loop for the caller.
 *
 * The gateway owns `web_search` end to end — it injects the tool, sees the model
 * call it, queries the provider, and feeds the result back — so clients get
 * grounding without implementing retrieval. The loop works in the *client's*
 * protocol (see `adapters/search-turns.mjs`), so a same-protocol request never
 * round-trips through the pivot, and it needs non-streamed turns; the finished
 * answer is replayed as a stream when the client asked for one.
 *
 * A search turn is only taken over when the model called *nothing but*
 * `web_search`. Mixed tool calls (search plus the client's own tools) are
 * returned untouched, because the client owns those tools.
 */
const MAX_LOOPS = 3;

export function createSearch({ compiled, secrets = { api_keys: {} }, env = process.env, fetchImpl = fetch }) {
  return {
    /**
     * Inject the tool and return a `run()` that owns the loop. When no usable
     * search endpoint exists the original body is returned unmodified.
     */
    async prepare({ body, route, protocol = "anthropic" }) {
      const selected = selectSearchEndpoint(compiled, route, secrets, env);
      if (!selected) return { body, injected: false };

      return {
        body: injectSearchTool(body, protocol, WEB_SEARCH_TOOL),
        injected: true,
        protocol,
        endpoints: selected,
        /** Execute the loop; `call(body)` must speak the same dialect. */
        run: ({ call, logger, signal }) =>
          runLoop({ body, protocol, selected, call, logger, signal, fetchImpl }),
      };
    },
  };
}

async function runLoop({ body, protocol, selected, call, logger, signal, fetchImpl }) {
  let current = injectSearchTool(body, protocol, WEB_SEARCH_TOOL);
  let loops = 0;

  while (loops < MAX_LOOPS) {
    const turn = await call(current);
    if (!turn.ok) return { ok: false, response: turn.response };

    const message = turn.message;
    const allCalls = toolCallsIn(message, protocol);
    const calls = allCalls.filter((call) => call.name === WEB_SEARCH_TOOL.name);

    // No search call, or the model wants other tools too: the client's turn.
    if (!calls.length || calls.length !== allCalls.length) {
      return { ok: true, message, loops, stop: calls.length ? "mixed_tool_calls" : "completed" };
    }

    const results = [];
    for (const toolCall of calls) {
      const started = Date.now();
      const output = await execute(toolCall, selected, signal, fetchImpl);
      results.push({ call: toolCall, output });
      logger?.info("web_search", {
        endpoint: selected.endpoint.id,
        provider: selected.provider,
        query: toolCall.input?.query || null,
        latency_ms: Date.now() - started,
        ok: !output.startsWith("Search failed"),
      });
    }

    current = appendSearchTurn(current, protocol, message, results);
    loops += 1;
  }

  // One last turn so the model can answer with the results it already has.
  const final = await call(current);
  if (!final.ok) return { ok: false, response: final.response };
  return { ok: true, message: final.message, loops, stop: "max_loops" };
}

async function execute(call, selected, signal, fetchImpl) {
  const provider = createTavilyProvider({
    apiKey: selected.apiKey,
    // A search endpoint may point at a self-hosted Tavily; unset means public.
    baseUrl: selected.endpoint.base_url,
    signal,
    fetchImpl,
  });
  try {
    return await provider.search(String(call.input?.query ?? ""), selected.endpoint.options || {});
  } catch (error) {
    return `Search failed: ${error.message}`;
  }
}

function selectSearchEndpoint(compiled, route, secrets, env) {
  const client = compiled.clients?.[route.client];
  const candidates = (client?.webSearch || []).filter((endpoint) => endpoint.enabled !== false);
  const ordered = candidates.filter((endpoint) => endpoint.is_default === true).concat(candidates);
  for (const endpoint of ordered) {
    const provider = String(endpoint.provider || "").toLowerCase();
    if (provider !== "tavily") continue;
    const apiKey = resolveApiKey(endpoint, secrets, env);
    if (apiKey) return { endpoint, provider, apiKey };
  }
  return null;
}

/**
 * A Tavily key may live in the endpoint's stored secret (the same slot every
 * other endpoint uses), in the endpoint's own `api_key` / `api_key_env`, or in
 * the process environment.
 */
function resolveApiKey(endpoint, secrets, env) {
  const stored = String(secrets?.api_keys?.[endpoint.id] || "");
  if (stored) return stored.startsWith("env:") ? String(env[stored.slice(4)] || "") : stored;

  const inline = String(endpoint.api_key || "");
  if (inline.startsWith("env:")) return String(env[inline.slice(4)] || "");
  if (inline) return inline;
  if (endpoint.api_key_env) return String(env[endpoint.api_key_env] || "");
  return String(env.TAVILY_API_KEY || "");
}
