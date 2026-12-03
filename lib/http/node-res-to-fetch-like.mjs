import { Readable } from "node:stream";

const BODY_STREAMED = "grok response body already streamed";

/**
 * Adapt a node https.IncomingMessage into the fetch-like shape the gateway
 * expects ({ ok, status, headers.get, body, text, json, clone }).
 */
export function nodeResToFetchLike(res) {
  let webBody = null;
  let buffered = null;
  let bufferedPromise = null;

  function ensureBuffered() {
    if (buffered) return Promise.resolve(buffered);
    if (bufferedPromise) return bufferedPromise;
    if (webBody) return Promise.reject(new Error(BODY_STREAMED));
    bufferedPromise = new Promise((resolve, reject) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        buffered = Buffer.concat(chunks);
        bufferedPromise = null;
        resolve(buffered);
      });
      res.on("error", (err) => {
        bufferedPromise = null;
        reject(err);
      });
    });
    return bufferedPromise;
  }

  function createShell() {
    return {
      status: res.statusCode,
      ok: res.statusCode >= 200 && res.statusCode < 300,
      headers: {
        get(name) {
          return res.headers[String(name).toLowerCase()] || null;
        },
      },
      get body() {
        if (buffered) {
          return Readable.toWeb(Readable.from(buffered));
        }
        if (!webBody) webBody = Readable.toWeb(res);
        return webBody;
      },
      clone() {
        if (webBody) throw new Error(BODY_STREAMED);
        return createShell();
      },
      async text() {
        const buf = await ensureBuffered();
        return buf.toString("utf8");
      },
      async json() {
        return JSON.parse(await this.text());
      },
    };
  }

  return createShell();
}