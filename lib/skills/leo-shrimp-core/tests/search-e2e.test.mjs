import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const SERVER = path.resolve(import.meta.dirname, "../scripts/server/main.mjs");

/**
 * The search loop through the real server: a chat client, a chat upstream, and
 * a local Tavily stand-in. Asserts that the gateway takes the turn, queries the
 * provider, and returns the model's final answer in the client's own dialect.
 */
test("a chat client's search turn is taken over end to end", async (t) => {
  const upstreamCalls = [];

  const upstream = http.createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      upstreamCalls.push(body);
      const hasSearchTool = (body.tools || []).some((tool) => tool.function?.name === "web_search");
      const hasToolResult = (body.messages || []).some((message) => message.role === "tool");

      res.writeHead(200, { "content-type": "application/json" });
      if (hasSearchTool && !hasToolResult) {
        res.end(JSON.stringify({ id: "c1", object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: null,
            tool_calls: [{ id: "call_1", type: "function",
              function: { name: "web_search", arguments: '{"query":"weather"}' } }] },
            finish_reason: "tool_calls" }] }));
        return;
      }
      const result = hasToolResult ? body.messages.at(-1).content : "no-search";
      res.end(JSON.stringify({ id: "c2", object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: `grounded:${String(result).slice(0, 20)}` },
          finish_reason: "stop" }] }));
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => upstream.close());

  // A Tavily stand-in; the endpoint's base_url replaces the public host.
  const tavilyQueries = [];
  const tavily = http.createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      tavilyQueries.push(JSON.parse(raw || "{}").query);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        answer: "Sunny, 22C",
        results: [{ title: "Weather", content: "Sunny", url: "https://w.example" }],
      }));
    });
  });
  tavily.listen(0, "127.0.0.1");
  await once(tavily, "listening");
  t.after(() => tavily.close());

  const dir = await mkdtemp(path.join(tmpdir(), "leo-shrimp-search-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "gateway.config.json"), JSON.stringify({
    server: { host: "127.0.0.1", port: 0, proxy: { enabled: false } },
    clients: {
      deeptutor: { protocol: "openai", endpoints: [
        { id: "ep_chat", name: "c", type: "openai-chat", base_url: `http://127.0.0.1:${upstream.address().port}`, models: ["m"], is_default: true },
        { id: "ep_search", name: "s", purpose: "web_search", provider: "tavily", enabled: true,
          base_url: `http://127.0.0.1:${tavily.address().port}`, options: { max_results: 2 } },
      ] },
    },
  }));
  await writeFile(path.join(dir, "gateway.secrets.json"), JSON.stringify({ api_keys: { ep_search: "tv-1" } }));

  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, SHRIMP_DATA_DIR: dir, SHRIMP_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(() => { if (child.exitCode == null) child.kill(); });
  await waitForHealth(port, child, () => stderr);

  const response = await fetch(`http://127.0.0.1:${port}/deeptutor/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "weather?" }] }),
  });
  const completion = await response.json();

  assert.equal(completion.object, "chat.completion", "the answer must come back in the client's dialect");
  assert.match(completion.choices[0].message.content, /^grounded:Answer: Sunny/, "the search result must reach the model");
  assert.deepEqual(tavilyQueries, ["weather"], "the provider must be queried with the model's query");
  assert.equal(upstreamCalls.length, 2, "one tool round plus one answer round");
  assert.ok(upstreamCalls[0].tools.some((tool) => tool.function?.name === "web_search"), "the tool is injected in chat shape");
  assert.equal(upstreamCalls[1].messages.at(-1).role, "tool", "the result is fed back as role:tool");
});

async function freePort() {
  const reservation = http.createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  return port;
}

async function waitForHealth(port, child, stderr) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`gateway exited (${child.exitCode}): ${stderr()}`);
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`timed out waiting for /health: ${stderr()}`);
}
