import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parseCliArgs, executeCommand, formatCliError, normalizeCliParams, compareSemver } from "../scripts/cli/lib/cli.mjs";
import { LanternServer } from "../scripts/cli/lib/server.mjs";

function postJson(url, data) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const postData = JSON.stringify(data);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: "POST",
        agent: false,
        headers: {
          "Content-Type": "application/json",
          Connection: "close",
          "Content-Length": Buffer.byteLength(postData),
        },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      }
    );
    req.on("error", reject);
    req.write(postData);
    req.end();
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent: false, headers: { Connection: "close" } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.on("error", reject);
  });
}

test("CLI: parseCliArgs parses commands, flags, and positionals", () => {
  const parsed1 = parseCliArgs(["click", "--text", "Sign In", "--tabId", "42"]);
  assert.equal(parsed1.command, "click");
  assert.equal(parsed1.params.text, "Sign In");
  assert.equal(parsed1.params.tabId, "42");

  const parsed2 = parseCliArgs(["goto", "https://google.com"]);
  assert.equal(parsed2.command, "goto");
  assert.deepEqual(parsed2.positional, ["https://google.com"]);

  const parsed3 = parseCliArgs(["help"]);
  assert.equal(parsed3.command, "help");

  // Boolean flags with positionals
  const parsed4 = parseCliArgs(["new-tab", "--force", "https://example.com"]);
  assert.equal(parsed4.command, "new-tab");
  assert.equal(parsed4.params.force, true);
  assert.deepEqual(parsed4.positional, ["https://example.com"]);

  const parsed5 = parseCliArgs(["claim", "--focus", "123"]);
  assert.equal(parsed5.command, "claim");
  assert.equal(parsed5.params.focus, true);
  assert.deepEqual(parsed5.positional, ["123"]);

  const parsed6 = parseCliArgs(["start-task", "--same-window", "My Task"]);
  assert.equal(parsed6.command, "start-task");
  assert.equal(parsed6.params["same-window"], true);
  assert.deepEqual(parsed6.positional, ["My Task"]);

  // Key=Value syntax
  const parsed7 = parseCliArgs(["goto", "--url=https://github.com", "--focus"]);
  assert.equal(parsed7.command, "goto");
  assert.equal(parsed7.params.url, "https://github.com");
  assert.equal(parsed7.params.focus, true);
});

test("CLI: canonicalizes documented kebab, camel, and lowercase aliases", () => {
  const cases = [
    [["screenshot", "--full-page"], { fullPage: true }],
    [["screenshot", "--fullPage"], { fullPage: true }],
    [["reload", "--bypass-cache"], { bypassCache: true }],
    [["reload", "--bypassCache"], { bypassCache: true }],
    [["reload", "--bypasscache"], { bypassCache: true }],
    [["start-task", "--same-window"], { sameWindow: true }],
    [["start-task", "--sameWindow"], { sameWindow: true }],
    [["start-task", "--samewindow"], { sameWindow: true }],
    [["end-task", "--close-group"], { closeGroup: true }],
    [["end-task", "--closeGroup"], { closeGroup: true }],
    [["end-task", "--closegroup"], { closeGroup: true }],
    [["wait", "--timeout-ms", "123"], { timeoutMs: "123" }],
    [["wait", "--timeoutMs", "123"], { timeoutMs: "123" }],
    [["claim", "--move-window"], { moveWindow: true }],
    [["claim", "--allow-cross-window"], { moveWindow: true }],
  ];

  for (const [argv, expected] of cases) {
    const parsed = parseCliArgs(argv);
    assert.deepEqual(normalizeCliParams(parsed.params), expected, argv.join(" "));
  }
});

test("CLI: screenshot full-page alias reaches the protocol as true", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-shot-ext" });
    const pollPromise = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const parsed = parseCliArgs(["screenshot", "--full-page"]);
    const callPromise = executeCommand(parsed.command, parsed.params, parsed.positional, { port: bridge.port });
    const poll = await pollPromise;
    assert.deepEqual(poll.body.cmd.params, { fullPage: true });
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: poll.body.cmd.id,
      ok: true,
      result: { data: "", fullPage: true },
    });
    await callPromise;
  } finally {
    await bridge.stop();
  }
});

test("CLI: omitted optional booleans stay omitted while explicit false is preserved", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-omitted-ext" });
    for (const [params, expected] of [
      [{ title: "omit" }, { title: "omit" }],
      [{ title: "false", sameWindow: "false", focus: "false" }, { title: "false", sameWindow: false, focus: false }],
    ]) {
      const pollPromise = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
      const callPromise = executeCommand("start-task", params, [], { port: bridge.port });
      const poll = await pollPromise;
      assert.deepEqual(poll.body.cmd.params, expected);
      await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
        id: poll.body.cmd.id,
        ok: true,
        result: { started: true },
      });
      await callPromise;
    }
  } finally {
    await bridge.stop();
  }
});

test("CLI: new-tab and goto do not synthesize omitted force or focus flags", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-nav-omitted" });
    for (const [command, positional, expected] of [
      ["new-tab", ["https://example.com"], { url: "https://example.com" }],
      ["goto", ["https://example.com/next"], { url: "https://example.com/next" }],
    ]) {
      const pollPromise = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
      const callPromise = executeCommand(command, {}, positional, { port: bridge.port });
      const poll = await pollPromise;
      assert.deepEqual(poll.body.cmd.params, expected);
      await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
        id: poll.body.cmd.id,
        ok: true,
        result: { ok: true },
      });
      await callPromise;
    }
  } finally {
    await bridge.stop();
  }
});

test("CLI: wait sends requested timeout plus transport allowance to the Bridge", async () => {
  let receivedBody;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      receivedBody = JSON.parse(body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: { waited: true } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await executeCommand("wait", { text: "Ready", timeoutMs: "30000" }, [], {
      port: server.address().port,
    });
    assert.equal(receivedBody.params.timeoutMs, 30000);
    assert.equal(receivedBody.timeoutMs, 32000);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("CLI: server command uses parsed host and port parameters", async () => {
  const result = await executeCommand(
    "server",
    { host: "127.0.0.1", port: "0" },
    [],
    { host: "0.0.0.0", port: 1 }
  );
  try {
    assert.equal(result.server.host, "127.0.0.1");
    assert.notEqual(result.server.port, 1);
  } finally {
    await result.server.stop();
  }
});

test("CLI: structured Lantern errors retain code, message, and candidates", () => {
  const error = new Error("outside");
  error.lanternError = {
    code: "tab_outside_task",
    message: "outside",
    candidates: [{ tabId: 2 }],
  };
  assert.deepEqual(formatCliError(error), {
    ok: false,
    error: {
      code: "tab_outside_task",
      message: "outside",
      candidates: [{ tabId: 2 }],
    },
  });
});

test("CLI: executeCommand help, health, and doctor", async () => {
  const helpResult = await executeCommand("help");
  assert.ok(helpResult.help.includes("Usage: leo-lantern"));
  assert.ok(helpResult.help.includes("screenshot"));
  assert.ok(helpResult.help.includes("cookies"));
  assert.ok(helpResult.help.includes("sameWindow=false"));

  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    const healthResult = await executeCommand("health", {}, [], { port: bridge.port });
    assert.equal(healthResult.ok, true);
    assert.equal(healthResult.bridge, true);
    assert.equal(healthResult.port, bridge.port);

    const doctorResult = await executeCommand("doctor", {}, [], { port: bridge.port });
    assert.equal(doctorResult.ok, true);
    assert.equal(doctorResult.bridge.port, bridge.port);
  } finally {
    await bridge.stop();
  }
});

test("CLI: click command posts to /cmd", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-ext" });
    const pollPromise = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const clickPromise = executeCommand("click", { text: "登录" }, [], { port: bridge.port });
    const poll = await pollPromise;
    assert.equal(poll.body.cmd.type, "dom.click");
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: poll.body.cmd.id,
      ok: true,
      result: { clicked: true, tag: "button", text: "登录" },
    });
    const click = await clickPromise;
    assert.equal(click.ok, true);
    assert.equal(click.result.clicked, true);
  } finally {
    await bridge.stop();
  }
});

test("CLI: target-aware click and fill preserve the target union", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  const targetCases = [
    ["click", { target: { kind: "ref", ref: 12, generation: "gen-1" }, tabId: "9" }],
    ["fill", { target: { kind: "semantic", role: "textbox", name: "Email" }, value: "x", tabId: "9" }],
  ];
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-target-ext" });
    for (const [command, rawParams] of targetCases) {
      const parsed = parseCliArgs([
        command,
        "--target",
        JSON.stringify(rawParams.target),
        ...(rawParams.value ? ["--value", rawParams.value] : []),
        "--tabId",
        rawParams.tabId,
      ]);
      const params = { ...parsed.params, tabId: rawParams.tabId, target: rawParams.target };
      const pollPromise = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
      const callPromise = executeCommand(command, params, [], { port: bridge.port });
      const poll = await pollPromise;
      assert.equal(poll.body.cmd.type, command === "click" ? "dom.click" : "dom.fill");
      assert.deepEqual(poll.body.cmd.params, params);
      await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
        id: poll.body.cmd.id,
        ok: true,
        result: { matches_n: 1 },
      });
      await callPromise;
    }
  } finally {
    await bridge.stop();
  }
});

test("CLI: maps start-task/claim/end-task and force new-tab flags", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-task-ext" });

    const pollStart = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const startPromise = executeCommand(
      "start-task",
      { title: "deploy", "same-window": "false", focus: "0" },
      [],
      { port: bridge.port }
    );
    const startPoll = await pollStart;
    assert.equal(startPoll.body.cmd.type, "task.start");
    assert.equal(startPoll.body.cmd.params.title, "deploy");
    assert.equal(startPoll.body.cmd.params.sameWindow, false);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: startPoll.body.cmd.id,
      ok: true,
      result: { started: true, task: { taskId: "task_1", title: "deploy" } },
    });
    const started = await startPromise;
    assert.equal(started.ok, true);

    const pollClaim = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const claimPromise = executeCommand("claim", { tabId: "99", focus: "1", moveWindow: "true" }, [], { port: bridge.port });
    const claimPoll = await pollClaim;
    assert.equal(claimPoll.body.cmd.type, "tabs.claim");
    assert.equal(claimPoll.body.cmd.params.tabId, "99");
    assert.equal(claimPoll.body.cmd.params.focus, true);
    assert.equal(claimPoll.body.cmd.params.moveWindow, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: claimPoll.body.cmd.id,
      ok: true,
      result: { claimed: true, task: { taskId: "task_1", claimedTabId: 99 } },
    });
    await claimPromise;

    const pollNew = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const newPromise = executeCommand(
      "new-tab",
      { force: "true", focus: "0" },
      ["https://example.com"],
      { port: bridge.port }
    );
    const newPoll = await pollNew;
    assert.equal(newPoll.body.cmd.type, "tabs.new");
    assert.equal(newPoll.body.cmd.params.url, "https://example.com");
    assert.equal(newPoll.body.cmd.params.force, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: newPoll.body.cmd.id,
      ok: true,
      result: { id: 100, forced: true },
    });
    await newPromise;

    const pollEnd = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const endPromise = executeCommand("end-task", { "close-group": "1" }, [], { port: bridge.port });
    const endPoll = await pollEnd;
    assert.equal(endPoll.body.cmd.type, "task.end");
    assert.equal(endPoll.body.cmd.params.closeGroup, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: endPoll.body.cmd.id,
      ok: true,
      result: { ended: true, task: null },
    });
    await endPromise;
  } finally {
    await bridge.stop();
  }
});

test("CLI: start-task defaults sameWindow to undefined when flag omitted", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-task-ext-def" });

    const pollStart = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const startPromise = executeCommand(
      "start-task",
      { title: "isolated" },
      [],
      { port: bridge.port }
    );
    const startPoll = await pollStart;
    assert.equal(startPoll.body.cmd.type, "task.start");
    assert.equal(startPoll.body.cmd.params.title, "isolated");
    assert.equal(startPoll.body.cmd.params.sameWindow, undefined);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: startPoll.body.cmd.id,
      ok: true,
      result: { started: true, sameWindow: false, task: { taskId: "task_iso", title: "isolated" } },
    });
    const started = await startPromise;
    assert.equal(started.ok, true);
    assert.equal(started.result.sameWindow, false);
  } finally {
    await bridge.stop();
  }
});

test("CLI: maps page-drive and network commands", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  const cases = [
    ["state", { tabId: "9" }, [], "dom.state", { tabId: "9" }],
    [
      "find",
      { target: { kind: "css", selector: "button.primary" }, tabId: "9" },
      [],
      "dom.find",
      { target: { kind: "css", selector: "button.primary" }, tabId: "9" },
    ],
    ["wait", { text: "Ready", "timeout-ms": "123", tabId: "9" }, [], "dom.wait", { text: "Ready", timeoutMs: 123, tabId: "9" }],
    ["content", { "max-chars": "55", tabId: "9" }, [], "dom.content", { maxChars: "55", tabId: "9" }],
    ["press", { selector: "#q" }, ["Enter"], "dom.press", { key: "Enter", selector: "#q" }],
    ["reload", { "bypass-cache": "1", tabId: "9" }, [], "tabs.reload", { bypassCache: true, tabId: "9" }],
    ["net-start", { tabId: "9" }, [], "cdp.net-start", { tabId: "9" }],
    ["net-get", { grep: "/api/", tabId: "9" }, [], "cdp.net-get", { grep: "/api/", tabId: "9" }],
    ["net-stop", { grep: "deploy", tabId: "9" }, [], "cdp.net-stop", { grep: "deploy", tabId: "9" }],
  ];
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "page-drive-ext" });
    for (const [command, params, positional, expectedType, expectedParams] of cases) {
      const pollPromise = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
      const callPromise = executeCommand(command, params, positional, { port: bridge.port });
      const poll = await pollPromise;
      assert.equal(poll.body.cmd.type, expectedType);
      assert.deepEqual(poll.body.cmd.params, expectedParams);
      await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
        id: poll.body.cmd.id,
        ok: true,
        result: { ok: true },
      });
      await callPromise;
    }
  } finally {
    await bridge.stop();
  }
});

test("CLI: cookies command formats (json, txt, out)", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  const tmpFile = path.join(os.tmpdir(), `test-cookies-${Date.now()}.txt`);
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cookies-ext" });

    // 1. JSON format (default)
    const pollPromise1 = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const callPromise1 = executeCommand("cookies", { domain: "example.com" }, [], { port: bridge.port });
    const poll1 = await pollPromise1;
    assert.equal(poll1.body.cmd.type, "cookies.export");
    assert.equal(poll1.body.cmd.params.domain, "example.com");
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: poll1.body.cmd.id,
      ok: true,
      result: {
        cookies: [
          { domain: ".example.com", name: "sid", value: "s123", path: "/", secure: true, expires: 1800000000 },
        ],
      },
    });
    const res1 = await callPromise1;
    assert.equal(res1.ok, true);
    assert.equal(res1.result.cookies.length, 1);

    // 2. TXT / Netscape format
    const pollPromise2 = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const callPromise2 = executeCommand("cookies", { domain: "example.com", format: "txt" }, [], { port: bridge.port });
    const poll2 = await pollPromise2;
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: poll2.body.cmd.id,
      ok: true,
      result: {
        cookies: [
          { domain: ".example.com", name: "token", value: "tok456", path: "/api", secure: false, expirationDate: 1800000000 },
        ],
      },
    });
    const res2 = await callPromise2;
    assert.equal(res2.ok, true);
    assert.ok(res2.rawText.includes("# Netscape HTTP Cookie File"));
    assert.ok(res2.rawText.includes(".example.com\tTRUE\t/api\tFALSE\t1800000000\ttoken\ttok456"));

    // 3. TXT with --out FILE
    const pollPromise3 = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const callPromise3 = executeCommand("cookies", { domain: "example.com", format: "txt", out: tmpFile }, [], { port: bridge.port });
    const poll3 = await pollPromise3;
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: poll3.body.cmd.id,
      ok: true,
      result: {
        cookies: [
          { domain: ".example.com", name: "user", value: "alice", path: "/", secure: true, expires: 1800000000 },
        ],
      },
    });
    const res3 = await callPromise3;
    assert.equal(res3.ok, true);
    assert.equal(res3.savedTo, tmpFile);
    assert.equal(fs.existsSync(tmpFile), true);
    const content = fs.readFileSync(tmpFile, "utf-8");
    assert.ok(content.includes("# Netscape HTTP Cookie File"));
    assert.ok(content.includes("alice"));
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    await bridge.stop();
  }
});

test("CLI: click and fill with --ref shorthand map to ref target", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-ref-ext" });

    // 1. click --ref 10
    const pollClick = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const clickPromise = executeCommand("click", { ref: "10" }, [], { port: bridge.port });
    const pollClickRes = await pollClick;
    assert.equal(pollClickRes.body.cmd.type, "dom.click");
    assert.deepEqual(pollClickRes.body.cmd.params.target, { kind: "ref", ref: 10 });
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: pollClickRes.body.cmd.id,
      ok: true,
      result: { clicked: true, ref: 10 },
    });
    const clickRes = await clickPromise;
    assert.equal(clickRes.ok, true);

    // 2. fill --ref 10 --val "test"
    const pollFill = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const fillPromise = executeCommand("fill", { ref: "10", val: "test" }, [], { port: bridge.port });
    const pollFillRes = await pollFill;
    assert.equal(pollFillRes.body.cmd.type, "dom.fill");
    assert.deepEqual(pollFillRes.body.cmd.params.target, { kind: "ref", ref: 10 });
    assert.equal(pollFillRes.body.cmd.params.value, "test");
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: pollFillRes.body.cmd.id,
      ok: true,
      result: { filled: true },
    });
    const fillRes = await fillPromise;
    assert.equal(fillRes.ok, true);
  } finally {
    await bridge.stop();
  }
});

test("CLI: eval wraps script in isolated scope and standardizes response structure", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-eval-ext" });

    const pollEval = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const evalPromise = executeCommand("eval", { script: "const a = 1; a + 1" }, [], { port: bridge.port });
    const poll = await pollEval;
    assert.equal(poll.body.cmd.type, "page.eval");
    assert.ok(poll.body.cmd.params.script.includes("eval("));
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: poll.body.cmd.id,
      ok: true,
      result: { evalResult: 2, hasResult: true, resultType: "number", task: { taskId: "t1" } },
    });
    const res = await evalPromise;
    assert.equal(res.ok, true);
    assert.equal(res.evalResult, 2);
    assert.equal(res.hasResult, true);
    assert.equal(res.resultType, "number");
  } finally {
    await bridge.stop();
  }
});

test("CLI: wait with --idle and --idle-ms passes stability parameters", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-wait-ext" });

    const pollWait = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const waitPromise = executeCommand("wait", { idle: true, "idle-ms": "1500" }, [], { port: bridge.port });
    const poll = await pollWait;
    assert.equal(poll.body.cmd.type, "dom.wait");
    assert.equal(poll.body.cmd.params.idle, true);
    assert.equal(poll.body.cmd.params.idleMs, 1500);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: poll.body.cmd.id,
      ok: true,
      result: { waited: true, idle: true, stableMs: 1500 },
    });
    const res = await waitPromise;
    assert.equal(res.ok, true);
    assert.equal(res.result.idle, true);
  } finally {
    await bridge.stop();
  }
});

test("CLI: upload command sends cdp.upload with file list and selector", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-upload-ext" });

    const pollWait = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const uploadPromise = executeCommand("upload", { sel: "input.upload" }, ["file1.png", "file2.png"], { port: bridge.port });
    const poll = await pollWait;
    assert.equal(poll.body.cmd.type, "cdp.upload");
    assert.deepEqual(poll.body.cmd.params.files, [path.resolve("file1.png"), path.resolve("file2.png")]);
    assert.equal(poll.body.cmd.params.selector, "input.upload");
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: poll.body.cmd.id,
      ok: true,
      result: { uploaded: true, filesCount: 2, selector: "input.upload" },
    });
    const res = await uploadPromise;
    assert.equal(res.ok, true);
    assert.equal(res.result.uploaded, true);
    assert.equal(res.result.filesCount, 2);
  } finally {
    await bridge.stop();
  }
});

test("CLI: compareSemver correctly ranks version strings", () => {
  assert.equal(compareSemver("1.4.2", "1.4.1"), 1);
  assert.equal(compareSemver("1.4.1", "1.4.2"), -1);
  assert.equal(compareSemver("1.4.2", "1.4.2"), 0);
  assert.equal(compareSemver("2.0.0", "1.9.9"), 1);
  assert.equal(compareSemver("1.4", "1.4.0"), 0);
});

test("CLI: setup command deploys extension and returns guide", async () => {
  const res = await executeCommand("setup", {}, []);
  assert.equal(res.ok, true);
  assert.ok(["leo-lantern", "leo-live-inspector"].includes(res.skill));
  assert.ok(res.extensionPath.includes("extension"));
  assert.ok(Array.isArray(res.guide));
  assert.ok(res.guide.length >= 3);
});

test("CLI: click and find forward --within and --nth scope and preserve ambiguous candidates", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-scope-ext" });

    const pollFind = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const findPromise = executeCommand("find", { text: "领域空间", within: ".ant-menu", nth: "0" }, [], { port: bridge.port });
    const pollFindRes = await pollFind;
    assert.deepEqual(pollFindRes.body.cmd.params.target, {
      kind: "semantic",
      text: "领域空间",
      match: "contains",
      within: ".ant-menu",
      nth: 0,
    });
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: pollFindRes.body.cmd.id,
      ok: true,
      result: { elements: [] },
    });
    await findPromise;

    const pollClick = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const clickPromise = executeCommand("click", { text: "领域空间", within: ".ant-menu", nth: "1" }, [], { port: bridge.port });
    const pollClickRes = await pollClick;
    assert.equal(pollClickRes.body.cmd.type, "dom.click");
    assert.equal(pollClickRes.body.cmd.params.within, ".ant-menu");
    assert.equal(pollClickRes.body.cmd.params.nth, 1);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: pollClickRes.body.cmd.id,
      ok: true,
      result: {
        clicked: false,
        reason: "ambiguous_match",
        matches_n: 2,
        candidates: [{ ref: 5, tag: "a", selector: "a.menu-item" }],
      },
    });
    const clickRes = await clickPromise;
    assert.equal(clickRes.ok, false);
    assert.equal(clickRes.candidates.length, 1);
  } finally {
    await bridge.stop();
  }
});

test("CLI: click, fill, press, and eval forward --cdp option to bridge", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-cdp-ext" });

    // Click with --cdp
    const pollClick = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const clickPromise = executeCommand("click", { text: "提交", cdp: true }, [], { port: bridge.port });
    const clickReq = await pollClick;
    assert.equal(clickReq.body.cmd.type, "dom.click");
    assert.equal(clickReq.body.cmd.params.cdp, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: clickReq.body.cmd.id,
      ok: true,
      result: { clicked: true, method: "cdp", cdp: true },
    });
    const clickRes = await clickPromise;
    assert.equal(clickRes.result.cdp, true);

    // Fill with --cdp
    const pollFill = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const fillPromise = executeCommand("fill", { sel: "#username", val: "leo", cdp: true }, [], { port: bridge.port });
    const fillReq = await pollFill;
    assert.equal(fillReq.body.cmd.type, "dom.fill");
    assert.equal(fillReq.body.cmd.params.cdp, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: fillReq.body.cmd.id,
      ok: true,
      result: { verified: true, actual: "leo", method: "cdp", cdp: true },
    });
    const fillRes = await fillPromise;
    assert.equal(fillRes.result.cdp, true);

    // Press with --cdp
    const pollPress = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const pressPromise = executeCommand("press", { key: "Enter", cdp: true }, [], { port: bridge.port });
    const pressReq = await pollPress;
    assert.equal(pressReq.body.cmd.type, "dom.press");
    assert.equal(pressReq.body.cmd.params.cdp, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: pressReq.body.cmd.id,
      ok: true,
      result: { pressed: true, cdp: true },
    });
    const pressRes = await pressPromise;
    assert.equal(pressRes.result.cdp, true);

    // Eval with --cdp
    const pollEval = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const evalPromise = executeCommand("eval", { script: "1+1", cdp: true }, [], { port: bridge.port });
    const evalReq = await pollEval;
    assert.equal(evalReq.body.cmd.type, "page.eval");
    assert.equal(evalReq.body.cmd.params.cdp, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: evalReq.body.cmd.id,
      ok: true,
      result: { evalResult: 2, hasResult: true, resultType: "number" },
    });
    const evalRes = await evalPromise;
    assert.equal(evalRes.evalResult, 2);
  } finally {
    await bridge.stop();
  }
});

test("CLI: start-task forwards --force-new-window to bridge", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-win-ext" });
    const poll = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const p = executeCommand("start-task", { title: "新窗口任务", "force-new-window": true }, [], { port: bridge.port });
    const req = await poll;
    assert.equal(req.body.cmd.type, "task.start");
    assert.equal(req.body.cmd.params.title, "新窗口任务");
    assert.equal(req.body.cmd.params.forceNewWindow, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: req.body.cmd.id,
      ok: true,
      result: { started: true },
    });
    const res = await p;
    assert.equal(res.result.started, true);
  } finally {
    await bridge.stop();
  }
});

test("CLI: end-task forwards --close-tabs=false and --close-window to bridge", async () => {
  const bridge = new LanternServer({ port: 0 });
  await bridge.start();
  try {
    await postJson(`http://127.0.0.1:${bridge.port}/ext/hello`, { id: "cli-end-ext" });
    const poll = getJson(`http://127.0.0.1:${bridge.port}/ext/poll?waitMs=5000`);
    const p = executeCommand("end-task", { "close-tabs": "false", "close-window": true }, [], { port: bridge.port });
    const req = await poll;
    assert.equal(req.body.cmd.type, "task.end");
    assert.equal(req.body.cmd.params.closeTabs, false);
    assert.equal(req.body.cmd.params.closeWindow, true);
    await postJson(`http://127.0.0.1:${bridge.port}/ext/result`, {
      id: req.body.cmd.id,
      ok: true,
      result: { ended: true, closedWindow: true },
    });
    const res = await p;
    assert.equal(res.result.ended, true);
    assert.equal(res.result.closedWindow, true);
  } finally {
    await bridge.stop();
  }
});
