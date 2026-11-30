/**
 * HTTP plumbing shared by every route: JSON bodies, response helpers, CORS.
 * No routing knowledge here — routes live in routes.mjs.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-api-key, anthropic-version, x-request-id, x-gateway-client, anthropic-beta",
};

export async function readJson(req) {
  const text = await readText(req);
  if (!text.trim()) return {};
  return JSON.parse(text);
}

export function readText(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function sendJson(res, status, body) {
  if (res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS });
  res.end(JSON.stringify(body));
}

export function sendSseHeaders(res) {
  if (res.writableEnded) return;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    ...CORS_HEADERS,
  });
}

/** Write one SSE frame; the event name defaults to the payload's `type`. */
export function writeSse(res, payload, eventName) {
  if (res.writableEnded) return;
  const name = eventName ?? (typeof payload === "object" ? payload?.type : undefined);
  const prefix = name ? `event: ${name}\n` : "";
  res.write(`${prefix}data: ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
}

export function endSse(res) {
  if (!res.writableEnded) res.end();
}

/** Copy an upstream SSE body byte-for-byte, honouring client disconnect. */
export async function relayStream(res, readable, signal) {
  if (!readable) {
    endSse(res);
    return;
  }
  const reader = readable.getReader();
  try {
    while (true) {
      if (signal?.aborted || res.writableEnded) break;
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value || new Uint8Array()));
    }
  } finally {
    // An abandoned client turn must stop pulling from the provider, otherwise
    // generation (and billing) continues to completion for nobody.
    await reader.cancel?.().catch?.(() => {});
  }
  endSse(res);
}

export function sendError(res, error) {
  const status = error?.statusCode >= 400 && error?.statusCode < 600 ? error.statusCode : 500;
  sendJson(res, status, {
    error: {
      type: error?.code || "gateway_error",
      message: error?.message || String(error),
    },
  });
}

export function requestApiKey(req) {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return req.headers["x-api-key"] || "";
}

export function requestId(req) {
  return req.headers["x-request-id"] || cryptoRandomId();
}

function cryptoRandomId() {
  return `req_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/**
 * Abort signal for one request. It must be created before the body is read:
 * `req`'s "close" has already fired by the time a handler awaits the body, so
 * listening later never fires and the signal stays inert. The response's
 * "close" is the real disconnect signal, and `writableEnded` tells a normal
 * finish from an abandoned one.
 */
export function createRequestSignal(req, res) {
  const controller = new AbortController();
  const abort = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on("close", abort);
  req.on("aborted", abort);
  return controller.signal;
}
