import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function waitForHealth(port, child) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) {
      throw new Error(`Gateway exited before becoming healthy (code ${child.exitCode})`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {
      // The gateway has not started listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for gateway health");
}

test("Chat Completions images survive conversion to Responses input", async (t) => {
  let capturedBody;
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      capturedBody = JSON.parse(raw);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        id: "resp_mock",
        object: "response",
        created_at: Math.floor(Date.now() / 1000),
        model: capturedBody.model,
        status: "completed",
        output_text: "OK",
        output: [{
          id: "msg_mock",
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "OK", annotations: [] }],
        }],
        usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
      }));
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-adapter-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      unknown: {
        endpoints: [{
          name: "mock-responses",
          type: "openai-responses",
          base_url: `http://127.0.0.1:${mockPort}/responses`,
          api_key: "env:MOCK_API_KEY",
          models: ["mock-responses-upstream"],
          model_mapping: { "mock-responses-model": "mock-responses-upstream" },
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
      MOCK_API_KEY: "test-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const imageUrl = "data:image/png;base64,iVBORw0KGgo=";
  const result = await fetch(`http://127.0.0.1:${gatewayPort}/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: "Bearer client-key",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "mock-responses-model",
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "Describe this image." },
          { type: "image_url", image_url: { url: imageUrl } },
        ],
      }],
      tools: [{
        type: "function",
        function: {
          name: "shell",
          description: "Run a shell command",
          parameters: {
            type: "object",
            properties: { command: { type: "string" } },
            required: ["command"],
          },
        },
      }],
      max_tokens: 16,
    }),
  });

  assert.equal(result.status, 200);
  assert.deepEqual(capturedBody.input[0], {
    role: "user",
    content: [
      { type: "input_text", text: "Describe this image." },
      { type: "input_image", image_url: imageUrl },
    ],
  });
  assert.deepEqual(capturedBody.tools, [{
    type: "function",
    name: "shell",
    description: "Run a shell command",
    parameters: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
  }]);
});

test("Claude Code discovers generated gateway ids and routes them to the exact endpoint model", async (t) => {
  let capturedBody;
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      capturedBody = JSON.parse(raw);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        id: "msg_mock",
        type: "message",
        role: "assistant",
        model: capturedBody.model,
        content: [{ type: "text", text: "OK" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 3, output_tokens: 1 },
      }));
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-code-routing-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      code: {
        endpoints: [{
          id: "ep_exact",
          name: "huoshan-codingplan",
          type: "anthropic",
          base_url: `http://127.0.0.1:${mockPort}`,
          api_key: "env:MOCK_API_KEY",
          models: ["minimax-m3"],
          model_mapping: {},
        }],
      },
      desktop: { endpoints: [] },
      codex: { endpoints: [] },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
      CLAUDE_CODE_SYNC_DISABLED: "1",
      MOCK_API_KEY: "test-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const discovery = await fetch(`http://127.0.0.1:${gatewayPort}/code/v1/models`);
  assert.equal(discovery.status, 200);
  const payload = await discovery.json();
  assert.deepEqual(payload.data, [{
    id: "anthropic.gateway.ep_exact.minimax-m3",
    object: "model",
    created: payload.data[0]?.created,
    owned_by: "ep_exact",
    display_name: "minimax-m3",
  }]);

  const result = await fetch(`http://127.0.0.1:${gatewayPort}/code/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer all",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "anthropic.gateway.ep_exact.minimax-m3",
      max_tokens: 16,
      messages: [{ role: "user", content: "Reply OK." }],
    }),
  });

  assert.equal(result.status, 200);
  assert.equal(capturedBody.model, "minimax-m3");
});

test("Claude Desktop receives Grok Responses function calls as tool_use blocks", async (t) => {
  const capturedBodies = [];
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      capturedBodies.push(JSON.parse(raw));
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (capturedBodies.length > 1) {
        const events = [
          ["response.output_text.delta", {
            type: "response.output_text.delta",
            output_index: 0,
            content_index: 0,
            delta: "Done",
          }],
          ["response.completed", {
            type: "response.completed",
            response: {
              id: "resp_done",
              status: "completed",
              usage: { input_tokens: 15, output_tokens: 1, total_tokens: 16 },
            },
          }],
        ];
        for (const [event, data] of events) {
          response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
        response.end();
        return;
      }
      const events = [
        ["response.created", {
          type: "response.created",
          response: { id: "resp_tool", status: "in_progress" },
        }],
        ["response.output_item.added", {
          type: "response.output_item.added",
          output_index: 0,
          item: {
            id: "fc_shell",
            type: "function_call",
            call_id: "call_shell",
            name: "shell",
            arguments: "",
          },
        }],
        ["response.function_call_arguments.delta", {
          type: "response.function_call_arguments.delta",
          output_index: 0,
          item_id: "fc_shell",
          delta: "{\"command\":\"ls\"}",
        }],
        ["response.output_item.done", {
          type: "response.output_item.done",
          output_index: 0,
          item: {
            id: "fc_shell",
            type: "function_call",
            call_id: "call_shell",
            name: "shell",
            arguments: "{\"command\":\"ls\"}",
          },
        }],
        ["response.completed", {
          type: "response.completed",
          response: {
            id: "resp_tool",
            status: "completed",
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          },
        }],
      ];
      for (const [event, data] of events) {
        response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
      response.end();
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-grok-tool-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const authFile = path.join(tempDir, "auth.json");
  await writeFile(authFile, JSON.stringify({
    "https://auth.x.ai": {
      key: "test-session-key",
      user_id: "test-user",
      expires_at: "2099-01-01T00:00:00.000Z",
    },
  }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      desktop: {
        endpoints: [{
          name: "mock-grok",
          type: "grok",
          base_url: `http://127.0.0.1:${mockPort}`,
          auth_path: authFile,
          proxy: "",
          models: ["grok-4.5"],
          model_mapping: { "claude-opus-4-7": "grok-4.5" },
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const result = await fetch(`http://127.0.0.1:${gatewayPort}/desktop/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer client-key",
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-opus-4-7",
      max_tokens: 64,
      stream: true,
      messages: [{ role: "user", content: "Run ls." }],
      tools: [{
        name: "shell",
        description: "Run a shell command",
        input_schema: {
          type: "object",
          properties: { command: { type: "string" } },
          required: ["command"],
        },
      }],
    }),
  });

  assert.equal(result.status, 200);
  const stream = await result.text();
  assert.match(stream, /"type":"tool_use"/);
  assert.match(stream, /"name":"shell"/);
  assert.match(stream, /"partial_json":"\{\\"command\\":\\"ls\\"\}"/);
  assert.match(stream, /"stop_reason":"tool_use"/);
  assert.equal(capturedBodies[0].tools[0].name, "shell");

  const followUp = await fetch(`http://127.0.0.1:${gatewayPort}/desktop/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer client-key",
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-opus-4-7",
      max_tokens: 64,
      stream: true,
      messages: [
        { role: "user", content: "Run ls." },
        {
          role: "assistant",
          content: [{
            type: "tool_use",
            id: "call_shell",
            name: "shell",
            input: { command: "ls" },
          }],
        },
        {
          role: "user",
          content: [{
            type: "tool_result",
            tool_use_id: "call_shell",
            content: "file.txt",
          }],
        },
      ],
      tools: [{
        name: "shell",
        description: "Run a shell command",
        input_schema: {
          type: "object",
          properties: { command: { type: "string" } },
          required: ["command"],
        },
      }],
    }),
  });

  assert.equal(followUp.status, 200);
  assert.match(await followUp.text(), /"text":"Done"/);
  assert.deepEqual(capturedBodies[1].input.slice(1), [
    {
      type: "function_call",
      call_id: "call_shell",
      name: "shell",
      arguments: "{\"command\":\"ls\"}",
    },
    {
      type: "function_call_output",
      call_id: "call_shell",
      output: "file.txt",
    },
  ]);
});

test("Codex receives full non-streaming Grok Responses output", async (t) => {
  let capturedPath;
  let capturedBody;
  const reasoning = {
    id: "rs_codex",
    type: "reasoning",
    summary: [{ type: "summary_text", text: "Inspect the workspace." }],
  };
  const toolCall = {
    id: "fc_codex",
    type: "function_call",
    call_id: "call_codex",
    name: "shell_command",
    arguments: "{\"command\":\"ls\"}",
  };
  const usage = { input_tokens: 9, output_tokens: 4, total_tokens: 13 };
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      capturedPath = request.url;
      capturedBody = JSON.parse(raw);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const events = [
        ["response.created", {
          type: "response.created",
          response: {
            id: "resp_codex",
            model: "grok-4.5",
            status: "in_progress",
          },
        }],
        ["response.output_item.done", {
          type: "response.output_item.done",
          output_index: 0,
          item: reasoning,
        }],
        ["response.output_item.done", {
          type: "response.output_item.done",
          output_index: 1,
          item: toolCall,
        }],
        ["response.completed", {
          type: "response.completed",
          response: {
            id: "resp_codex",
            model: "grok-4.5",
            status: "completed",
            usage,
          },
        }],
      ];
      for (const [event, data] of events) {
        response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
      response.end("data: [DONE]\n\n");
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-codex-grok-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const authFile = path.join(tempDir, "auth.json");
  await writeFile(authFile, JSON.stringify({
    "https://auth.x.ai": {
      key: "test-session-key",
      user_id: "test-user",
      expires_at: "2099-01-01T00:00:00.000Z",
    },
  }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      codex: {
        endpoints: [{
          name: "mock-codex-grok",
          type: "grok",
          base_url: `http://127.0.0.1:${mockPort}`,
          auth_path: authFile,
          proxy: "",
          models: ["grok-4.5"],
          model_mapping: { "grok-codex": "grok-4.5" },
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const result = await fetch(`http://127.0.0.1:${gatewayPort}/codex/v1/responses`, {
    method: "POST",
    headers: {
      authorization: "Bearer client-key",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "grok-codex",
      stream: false,
      input: "Inspect files.",
      tools: [{
        type: "function",
        name: "shell_command",
        description: "Run a shell command",
        parameters: {
          type: "object",
          properties: { command: { type: "string" } },
          required: ["command"],
        },
      }],
    }),
  });

  assert.equal(result.status, 200);
  assert.equal(capturedPath, "/responses");
  assert.equal(capturedBody.model, "grok-4.5");
  assert.equal(capturedBody.stream, true);
  const response = await result.json();
  assert.equal(response.status, "completed");
  assert.deepEqual(response.output, [reasoning, toolCall]);
  assert.deepEqual(response.usage, usage);
});

test("Grok requests are concurrent by default when max_concurrency is omitted", async (t) => {
  let activeRequests = 0;
  let maxActiveRequests = 0;
  const mock = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      activeRequests += 1;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      setTimeout(() => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: "response.output_text.delta",
            output_index: 0,
            content_index: 0,
            delta: "OK",
          })}\n\n`,
        );
        response.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: "resp_concurrent",
              status: "completed",
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
          })}\n\n`,
        );
        response.end();
        activeRequests -= 1;
      }, 150);
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-grok-concurrency-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const authFile = path.join(tempDir, "auth.json");
  await writeFile(authFile, JSON.stringify({
    "https://auth.x.ai": {
      key: "test-session-key",
      user_id: "test-user",
      expires_at: "2099-01-01T00:00:00.000Z",
    },
  }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      desktop: {
        endpoints: [{
          name: "mock-grok",
          type: "grok",
          base_url: `http://127.0.0.1:${mockPort}`,
          auth_path: authFile,
          proxy: "",
          models: ["grok-4.5"],
          model_mapping: { "claude-opus-4-7": "grok-4.5" },
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const requestBody = JSON.stringify({
    model: "claude-opus-4-7",
    max_tokens: 16,
    stream: true,
    messages: [{ role: "user", content: "Reply OK." }],
  });
  const makeRequest = () => fetch(`http://127.0.0.1:${gatewayPort}/desktop/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer client-key",
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: requestBody,
  }).then(async (response) => {
    assert.equal(response.status, 200);
    await response.text();
  });

  await Promise.all([makeRequest(), makeRequest()]);
  assert.equal(maxActiveRequests, 2);
});

test("Chat Completions client receives Responses function calls and reasoning in stream", async (t) => {
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const events = [
        ["response.created", { type: "response.created", response: { id: "resp_test", status: "in_progress" } }],
        ["response.reasoning.delta", { type: "response.reasoning.delta", delta: "Thinking..." }],
        ["response.output_item.added", {
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "fc_calc", call_id: "call_123", type: "function_call", name: "calculate", arguments: "" },
        }],
        ["response.function_call_arguments.delta", {
          type: "response.function_call_arguments.delta",
          output_index: 0,
          item_id: "call_123",
          delta: '{"x": 10',
        }],
        ["response.function_call_arguments.delta", {
          type: "response.function_call_arguments.delta",
          output_index: 0,
          item_id: "call_123",
          delta: ', "y": 20}',
        }],
        ["response.output_item.done", {
          type: "response.output_item.done",
          output_index: 0,
          item: { id: "fc_calc", call_id: "call_123", type: "function_call", name: "calculate", arguments: '{"x": 10, "y": 20}' },
        }],
        ["response.completed", {
          type: "response.completed",
          response: { id: "resp_test", status: "completed", usage: { input_tokens: 10, output_tokens: 15, total_tokens: 25 } },
        }],
      ];
      for (const [event, data] of events) {
        response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
      response.end();
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-wb-responses-stream-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      "work-buddy": {
        protocol: "openai",
        endpoints: [{
          name: "mock-responses-ep",
          type: "openai-responses",
          base_url: `http://127.0.0.1:${mockPort}`,
          api_key: "env:MOCK_API_KEY",
          models: ["responses-test-model"],
          model_mapping: {},
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
      MOCK_API_KEY: "test-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const response = await fetch(`http://127.0.0.1:${gatewayPort}/work-buddy/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-key",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "responses-test-model",
      stream: true,
      messages: [{ role: "user", content: "Calculate 10 + 20" }],
      tools: [{
        type: "function",
        function: {
          name: "calculate",
          parameters: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } } },
        },
      }],
    }),
  });

  assert.equal(response.status, 200);
  const text = await response.text();
  const lines = text.split("\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]");
  const chunks = lines.map((l) => JSON.parse(l.slice(6)));

  let accumulatedReasoning = "";
  let toolCallName = "";
  let accumulatedArgs = "";
  let finalFinishReason = null;

  for (const chunk of chunks) {
    const choice = chunk.choices?.[0];
    if (choice?.delta?.reasoning_content) {
      accumulatedReasoning += choice.delta.reasoning_content;
    }
    if (choice?.delta?.tool_calls) {
      for (const tc of choice.delta.tool_calls) {
        if (tc.function?.name) toolCallName = tc.function.name;
        if (tc.function?.arguments) accumulatedArgs += tc.function.arguments;
      }
    }
    if (choice?.finish_reason) {
      finalFinishReason = choice.finish_reason;
    }
  }

  assert.equal(accumulatedReasoning, "Thinking...");
  assert.equal(toolCallName, "calculate");
  assert.equal(accumulatedArgs, '{"x": 10, "y": 20}');
  assert.equal(finalFinishReason, "tool_calls");
});

test("Chat Completions client receives Responses function calls and reasoning in non-stream", async (t) => {
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        id: "resp_json_test",
        object: "response",
        created_at: Math.floor(Date.now() / 1000),
        model: "responses-test-model",
        status: "completed",
        output: [
          { type: "reasoning", summary: [{ type: "summary_text", text: "Deliberating..." }] },
          {
            type: "function_call",
            id: "fc_search_1",
            call_id: "call_search_123",
            name: "web_search",
            arguments: JSON.stringify({ query: "weather today" }),
          },
        ],
        usage: { input_tokens: 5, output_tokens: 10, total_tokens: 15 },
      }));
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-wb-responses-nonstream-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      "work-buddy": {
        protocol: "openai",
        endpoints: [{
          name: "mock-responses-ep",
          type: "openai-responses",
          base_url: `http://127.0.0.1:${mockPort}`,
          api_key: "env:MOCK_API_KEY",
          models: ["responses-test-model"],
          model_mapping: {},
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
      MOCK_API_KEY: "test-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const response = await fetch(`http://127.0.0.1:${gatewayPort}/work-buddy/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-key",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "responses-test-model",
      stream: false,
      messages: [{ role: "user", content: "What is the weather?" }],
    }),
  });

  assert.equal(response.status, 200);
  const data = await response.json();

  assert.equal(data.choices[0]?.message?.reasoning_content, "Deliberating...");
  assert.equal(data.choices[0]?.finish_reason, "tool_calls");
  assert.deepEqual(data.choices[0]?.message?.tool_calls, [{
    id: "call_search_123",
    type: "function",
    function: {
      name: "web_search",
      arguments: JSON.stringify({ query: "weather today" }),
    },
  }]);
});

test("Chat Completions client receives Anthropic tool_calls and reasoning in stream", async (t) => {
  const mock = http.createServer((request, response) => {
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    const events = [
      { event: "message_start", data: { type: "message_start", message: { id: "msg_test", usage: { input_tokens: 25 } } } },
      { event: "ping", data: { type: "ping" } },
      { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Analyzing code..." } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
      { event: "content_block_start", data: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "I will read the file." } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
      { event: "content_block_start", data: { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "call_read_001", name: "read_file", input: {} } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"file": ' } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"test.js"}' } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 2 } },
      { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 30 } } },
      { event: "message_stop", data: { type: "message_stop" } },
    ];

    for (const item of events) {
      if (item.event) response.write(`event: ${item.event}\n`);
      response.write(`data: ${JSON.stringify(item.data)}\n\n`);
    }
    response.end();
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-anthropic-stream-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      zcode: {
        protocol: "openai",
        endpoints: [{
          name: "mock-anthropic-ep",
          type: "anthropic",
          base_url: `http://127.0.0.1:${mockPort}`,
          api_key: "env:MOCK_API_KEY",
          models: ["anthropic-test-model"],
          model_mapping: { "GLM-5.3-ait": "anthropic-test-model" },
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
      MOCK_API_KEY: "test-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const response = await fetch(`http://127.0.0.1:${gatewayPort}/zcode/chat/completions`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-key",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "GLM-5.3-ait",
      stream: true,
      messages: [{ role: "user", content: "Read test.js" }],
      tools: [{
        type: "function",
        function: {
          name: "read_file",
          parameters: { type: "object", properties: { file: { type: "string" } } },
        },
      }],
    }),
  });

  assert.equal(response.status, 200);
  const text = await response.text();
  const lines = text.split("\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]");
  const chunks = lines.map((l) => JSON.parse(l.slice(6)));

  let accumulatedReasoning = "";
  let accumulatedContent = "";
  let toolCallName = "";
  let toolCallId = "";
  let accumulatedArgs = "";
  let finalFinishReason = null;

  for (const chunk of chunks) {
    const choice = chunk.choices?.[0];
    if (choice?.delta?.reasoning_content) {
      accumulatedReasoning += choice.delta.reasoning_content;
    }
    if (choice?.delta?.content) {
      accumulatedContent += choice.delta.content;
    }
    if (choice?.delta?.tool_calls) {
      for (const tc of choice.delta.tool_calls) {
        if (tc.id) toolCallId = tc.id;
        if (tc.function?.name) toolCallName = tc.function.name;
        if (tc.function?.arguments) accumulatedArgs += tc.function.arguments;
      }
    }
    if (choice?.finish_reason) {
      finalFinishReason = choice.finish_reason;
    }
  }

  assert.equal(accumulatedReasoning, "Analyzing code...");
  assert.equal(accumulatedContent, "I will read the file.");
  assert.equal(toolCallName, "read_file");
  assert.equal(toolCallId, "call_read_001");
  assert.equal(accumulatedArgs, '{"file": "test.js"}');
  assert.equal(finalFinishReason, "tool_calls");
});



// Regression: the OpenAI Chat -> Anthropic stream converter used to drop
// delta.tool_calls entirely and still report stop_reason "tool_use". Claude Code
// then failed with "The model's tool call could not be parsed (retry also
// failed)." This test replays the exact fragment shape GLM streams upstream.
test("Claude Code receives OpenAI Chat streamed tool calls as parseable tool_use blocks", async (t) => {
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      const body = JSON.parse(raw);
      assert.equal(body.stream, true);
      assert.equal(body.tools?.[0]?.function?.name, "get_weather");
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta, finishReason = null, usage) => `data: ${JSON.stringify({
        id: "chatcmpl-mock",
        object: "chat.completion.chunk",
        created: 1,
        model: "glm-5.3-mock",
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...(usage ? { usage } : {}),
      })}\n\n`;
      response.write(chunk({ role: "assistant", content: "" }));
      response.write(chunk({
        tool_calls: [{ id: "chatcmpl-tool-1", type: "function", function: { name: "get_weather", arguments: "" }, index: 0 }],
        content: "",
      }));
      response.write(chunk({
        tool_calls: [{ function: { name: "", arguments: "{\"city\": \"Beijing\"}" }, index: 0 }],
        content: "",
      }, "stop", { prompt_tokens: 12, completion_tokens: 7 }));
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-chat-tool-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      code: {
        endpoints: [{
          id: "ep_chat_tool",
          name: "mock-openai-chat",
          type: "openai-chat",
          base_url: `http://127.0.0.1:${mockPort}/v1`,
          api_key: "env:MOCK_API_KEY",
          models: ["glm-5.3-mock"],
          model_mapping: {},
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
      CLAUDE_CODE_SYNC_DISABLED: "1",
      MOCK_API_KEY: "test-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const result = await fetch(`http://127.0.0.1:${gatewayPort}/code/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer all",
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "anthropic.gateway.ep_chat_tool.glm-5.3-mock",
      max_tokens: 64,
      stream: true,
      tools: [{
        name: "get_weather",
        description: "Get the weather for a city",
        input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      }],
      messages: [{ role: "user", content: "Weather in Beijing?" }],
    }),
  });
  const rawBody = await result.text();
  assert.equal(result.status, 200, rawBody.slice(0, 500));
  const stream = rawBody;

  const blocks = [];
  let stopReason = null;
  for (const rawEvent of stream.split("\n\n")) {
    if (!rawEvent.trim()) continue;
    const eventName = /event: (.+)/.exec(rawEvent)?.[1];
    const data = JSON.parse(/data: (.+)/.exec(rawEvent)?.[1] || "{}");
    if (eventName === "content_block_start") {
      blocks[data.index] = { ...data.content_block, partialJson: "", text: "" };
    }
    if (eventName === "content_block_delta") {
      const block = blocks[data.index];
      if (data.delta.type === "input_json_delta") block.partialJson += data.delta.partial_json;
      if (data.delta.type === "text_delta") block.text += data.delta.text;
    }
    if (eventName === "message_delta") stopReason = data.delta.stop_reason;
  }

  assert.equal(stopReason, "tool_use");
  const toolBlocks = blocks.filter((block) => block?.type === "tool_use");
  assert.equal(toolBlocks.length, 1);
  assert.equal(toolBlocks[0].name, "get_weather");
  assert.equal(toolBlocks[0].id, "chatcmpl-tool-1");
  // The client parses this exact string, so it must be valid JSON.
  assert.deepEqual(JSON.parse(toolBlocks[0].partialJson), { city: "Beijing" });
  // No placeholder text block should be injected when a tool call streamed.
  assert.equal(blocks.some((block) => block?.type === "text" && block.text.includes("[upstream returned no text]")), false);
});

test("Claude Code round-trips Gemini OpenAI-chat thought_signature and injects validator bypass for uncached history", async (t) => {
  const capturedRequests = [];
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      const body = JSON.parse(raw);
      capturedRequests.push(body);
      if (capturedRequests.length === 1) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta, finishReason = null, usage) => `data: ${JSON.stringify({
          id: "chatcmpl-gemini-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finishReason }],
          ...(usage ? { usage } : {}),
        })}\n\n`;
        response.write(chunk({
          role: "assistant",
          tool_calls: [{
            index: 0,
            id: "call_gemini_websearch_1",
            type: "function",
            function: { name: "WebSearch", arguments: "" },
            extra_content: { google: { thought_signature: "sig_gemini_real_token_1" } },
          }],
        }));
        response.write(chunk({
          tool_calls: [{ index: 0, function: { arguments: "{\"query\":\"shrimp\"}" } }],
        }, "tool_calls", { prompt_tokens: 10, completion_tokens: 5 }));
        response.write("data: [DONE]\n\n");
        response.end();
        return;
      }

      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({
        id: "chatcmpl-gemini-2",
        object: "chat.completion.chunk",
        created: 2,
        model: "gemini-4-neon",
        choices: [{ index: 0, delta: { role: "assistant", content: "Done searching." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 4 },
      })}\n\n`);
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-gemini-sig-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      code: {
        endpoints: [{
          id: "ep_gemini_chat",
          name: "gemini-api",
          type: "openai-chat",
          base_url: `http://127.0.0.1:${mockPort}/v1`,
          api_key: "env:MOCK_API_KEY",
          models: ["gemini-4-neon"],
          model_mapping: {},
        }],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
      CLAUDE_CODE_SYNC_DISABLED: "1",
      MOCK_API_KEY: "test-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const turn1 = await fetch(`http://127.0.0.1:${gatewayPort}/code/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer all",
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "anthropic.gateway.ep_gemini_chat.gemini-4-neon",
      max_tokens: 64,
      stream: true,
      tools: [{
        name: "WebSearch",
        description: "Search the web",
        input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      }],
      messages: [{ role: "user", content: "Search shrimp" }],
    }),
  });
  assert.equal(turn1.status, 200);
  await turn1.text();

  const turn2 = await fetch(`http://127.0.0.1:${gatewayPort}/code/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer all",
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "anthropic.gateway.ep_gemini_chat.gemini-4-neon",
      max_tokens: 64,
      stream: true,
      tools: [{
        name: "WebSearch",
        description: "Search the web",
        input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      }],
      messages: [
        { role: "user", content: "Earlier turn from another model" },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "call_prior_uncached", name: "WebSearch", input: { query: "old" } }],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call_prior_uncached", content: "old result" }],
        },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "call_gemini_websearch_1", name: "WebSearch", input: { query: "shrimp" } }],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call_gemini_websearch_1", content: "fresh result" }],
        },
      ],
    }),
  });
  assert.equal(turn2.status, 200);
  await turn2.text();

  assert.equal(capturedRequests.length, 2);
  const replay = capturedRequests[1];
  const uncachedAssistant = replay.messages[1];
  const cachedAssistant = replay.messages[3];
  assert.equal(
    uncachedAssistant.tool_calls[0].extra_content?.google?.thought_signature,
    "skip_thought_signature_validator",
  );
  assert.equal(
    cachedAssistant.tool_calls[0].extra_content?.google?.thought_signature,
    "sig_gemini_real_token_1",
  );
});

test("Anthropic streaming request keeps true SSE streaming when gateway web_search is configured", async (t) => {
  const capturedBodies = [];
  const mock = http.createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      capturedBodies.push(JSON.parse(raw));
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      response.write(`data: ${JSON.stringify({
        id: "chatcmpl_stream_keep",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: "Hello " }, finish_reason: null }],
      })}\n\n`);
      response.write(`data: ${JSON.stringify({
        id: "chatcmpl_stream_keep",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { content: "streaming!" }, finish_reason: "stop" }],
      })}\n\n`);
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  const mockPort = await listen(mock);
  t.after(() => mock.close());

  const reservation = http.createServer();
  const gatewayPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));

  const tempDir = await mkdtemp(path.join(tmpdir(), "local-ai-gateway-anthropic-stream-websearch-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const configFile = path.join(tempDir, "gateway.config.json");
  await writeFile(configFile, JSON.stringify({
    server: { host: "127.0.0.1", port: gatewayPort },
    clients: {
      code: {
        endpoints: [
          {
            id: "ep_od_mock",
            name: "opendesign",
            type: "openai-chat",
            base_url: `http://127.0.0.1:${mockPort}/v1`,
            auth: "bearer",
            api_key: "env:MOCK_API_KEY",
            models: [],
            model_mapping: { "deepseek-v4.1-flash-od": "deepseek-v4.1-flash" },
          },
          {
            id: "ep_tavily_mock",
            name: "tavily-search",
            purpose: "web_search",
            provider: "tavily",
            enabled: true,
            is_default: true,
          },
        ],
      },
    },
  }));

  const gateway = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_CONFIG_FILE: configFile,
      GATEWAY_NO_OPEN: "1",
      GATEWAY_PORT: String(gatewayPort),
      CLAUDE_3P_SYNC_DISABLED: "1",
      MOCK_API_KEY: "test-key",
      TAVILY_API_KEY: "tvly-test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (gateway.exitCode == null) gateway.kill();
  });
  await waitForHealth(gatewayPort, gateway);

  const response = await fetch(`http://127.0.0.1:${gatewayPort}/code/v1/messages`, {
    method: "POST",
    headers: {
      authorization: "Bearer all",
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "deepseek-v4.1-flash-od",
      max_tokens: 64,
      stream: true,
      messages: [{ role: "user", content: "Hi" }],
    }),
  });

  assert.equal(response.status, 200);
  const sseText = await response.text();
  assert.equal(capturedBodies.length, 1);
  assert.equal(capturedBodies[0].stream, true);
  assert.match(sseText, /Hello /);
  assert.match(sseText, /streaming!/);
});
