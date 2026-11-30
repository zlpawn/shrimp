const TAVILY_URL = "https://api.tavily.com";

/**
 * Tavily search provider. Returns a compact text answer plus source links so
 * tool results stay small enough for any context window.
 *
 * The endpoint's `base_url` overrides the public API host, which is what makes
 * a self-hosted Tavily gateway (and the test suite) possible.
 */
export function createTavilyProvider({ apiKey, baseUrl, signal, fetchImpl = fetch } = {}) {
  const url = String(baseUrl || TAVILY_URL).replace(/\/+$/, "");
  return {
    id: "tavily",
    async search(query, options = {}) {
      if (!apiKey) throw new Error("Tavily API key is not configured for this search endpoint.");
      const response = await fetchImpl(`${url}/search`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          search_depth: options.search_depth || "basic",
          max_results: Number(options.max_results) || 5,
          topic: options.topic || "general",
          include_answer: options.include_answer ?? true,
          include_raw_content: options.include_raw_content ?? false,
          ...(options.country ? { country: options.country } : {}),
        }),
        signal,
      });
      if (!response.ok) {
        throw new Error(`Tavily search failed: ${response.status}`);
      }
      return format(await response.json());
    },
  };
}

function format(payload) {
  const lines = [];
  if (payload.answer) lines.push(`Answer: ${payload.answer}`);
  for (const [index, result] of (payload.results || []).entries()) {
    lines.push(`${index + 1}. ${result.title}`);
    if (result.content) lines.push(`   ${truncate(result.content, 600)}`);
    if (result.url) lines.push(`   Source: ${result.url}`);
  }
  return lines.join("\n") || "No results.";
}

function truncate(text, limit) {
  const value = String(text);
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}
