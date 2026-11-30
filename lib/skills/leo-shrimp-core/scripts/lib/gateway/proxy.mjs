import net from "node:net";
import tls from "node:tls";
import { URL } from "node:url";

/**
 * Proxy resolution and raw tunnel creation. Zero dependencies: HTTP CONNECT and
 * SOCKS5 are implemented directly on node:net/node:tls.

 * Precedence per endpoint: proxy_mode "disabled" > "custom" url > endpoint.proxy
 * > global server.proxy > none.
 */

export function resolveProxyUrl(endpoint = {}, server = {}) {
  const mode = String(endpoint.proxy_mode || "global").toLowerCase();
  if (mode === "disabled") return "";
  if (mode === "custom" && endpoint.proxy_url) return String(endpoint.proxy_url).trim();
  if (typeof endpoint.proxy === "string" && endpoint.proxy.trim()) return endpoint.proxy.trim();
  const proxy = server.proxy;
  if (!proxy?.enabled) return "";
  return buildProxyUrl(proxy);
}

export function buildProxyUrl(proxy = {}) {
  const protocol = String(proxy.protocol || "http").toLowerCase();
  if (!["http", "https", "socks5"].includes(protocol)) {
    throw new Error(`Unsupported proxy protocol: ${protocol}`);
  }
  const host = String(proxy.host || "127.0.0.1").trim();
  const port = Number(proxy.port) || 7897;
  const auth = proxy.username
    ? `${encodeURIComponent(proxy.username)}${proxy.password ? `:${encodeURIComponent(proxy.password)}` : ""}@`
    : "";
  return `${protocol}://${auth}${host}:${port}`;
}

/**
 * Open a TCP socket to `host:port` honouring an optional proxy URL.
 * Returns a socket that is ready for TLS wrapping (https) or plain HTTP writes.
 */
export async function openSocket({ host, port, proxyUrl, timeoutMs = 30_000 }) {
  if (!proxyUrl) return connectDirect({ host, port, timeoutMs });

  const proxy = new URL(proxyUrl);
  const proxyHost = proxy.hostname;
  const proxyPort = Number(proxy.port) || defaultProxyPort(proxy.protocol);
  const socket = await connectDirect({ host: proxyHost, port: proxyPort, timeoutMs });

  if (proxy.protocol === "socks5:") {
    await socks5Handshake(socket, { host, port, auth: proxyAuth(proxy) });
    return socket;
  }
  await httpConnect(socket, { host, port, auth: proxyAuth(proxy) });
  return socket;
}

function defaultProxyPort(protocol) {
  if (protocol === "socks5:") return 1080;
  if (protocol === "https:") return 443;
  return 8080;
}

function proxyAuth(proxy) {
  if (!proxy.username) return null;
  return {
    username: decodeURIComponent(proxy.username),
    password: decodeURIComponent(proxy.password || ""),
  };
}

function connectDirect({ host, port, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Proxy connection timed out: ${host}:${port}`));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.setTimeout(0);
      resolve(socket);
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

/** HTTP CONNECT tunnel; reads until the 200 header, leaving the socket clean. */
function httpConnect(socket, { host, port, auth }) {
  return new Promise((resolve, reject) => {
    const authority = `${host}:${port}`;
    const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
    if (auth) {
      const token = Buffer.from(`${auth.username}:${auth.password}`).toString("base64");
      lines.push(`Proxy-Authorization: Basic ${token}`);
    }
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);

    let buffered = "";
    const onData = (chunk) => {
      buffered += chunk.toString("latin1");
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buffered.length > 16_384) fail(new Error("Proxy CONNECT response too large"));
        return;
      }
      socket.off("data", onData);
      const statusLine = buffered.slice(0, buffered.indexOf("\r\n"));
      const status = Number(statusLine.split(" ")[1]);
      if (status !== 200) fail(new Error(`Proxy CONNECT failed: ${statusLine}`));
      else resolve(socket);
    };
    const fail = (error) => {
      socket.off("data", onData);
      socket.destroy();
      reject(error);
    };
    socket.on("data", onData);
    socket.once("error", fail);
  });
}

/** SOCKS5 (RFC 1928) connect + optional username/password auth (RFC 1929). */
function socks5Handshake(socket, { host, port, auth }) {
  const buffer = { data: Buffer.alloc(0) };
  const reader = createReader(socket, buffer);

  return (async () => {
    const methods = auth ? [0x00, 0x02] : [0x00];
    socket.write(Buffer.from([0x05, methods.length, ...methods]));
    const greeting = await reader.next(2);
    if (greeting[0] !== 0x05 || greeting[1] === 0xff) throw new Error("SOCKS5: no acceptable auth method");

    if (greeting[1] === 0x02) {
      if (!auth) throw new Error("SOCKS5: proxy requires authentication");
      const user = Buffer.from(auth.username);
      const pass = Buffer.from(auth.password);
      socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]));
      const reply = await reader.next(2);
      if (reply[1] !== 0x00) throw new Error("SOCKS5: authentication failed");
    }

    const address = Buffer.from(host, "utf8");
    const request = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, address.length]),
      address,
      Buffer.from([port >> 8, port & 0xff]),
    ]);
    socket.write(request);

    const head = await reader.next(4);
    if (head[1] !== 0x00) throw new Error(`SOCKS5: connect failed (code ${head[1]})`);
    const boundLength = head[3] === 0x01 ? 4 : head[3] === 0x04 ? 16 : (await reader.next(1))[0];
    await reader.next(boundLength + 2);
    reader.release();
  })();
}

function createReader(socket, buffer) {
  let pending = null;
  let pendingResolve = null;

  const onData = (chunk) => {
    buffer.data = Buffer.concat([buffer.data, chunk]);
    if (pending && pendingResolve && buffer.data.length >= pending) pendingResolve();
  };
  socket.on("data", onData);

  return {
    async next(length) {
      pending = length;
      while (buffer.data.length < length) {
        await new Promise((resolve) => { pendingResolve = resolve; });
      }
      pending = null;
      const out = buffer.data.subarray(0, length);
      buffer.data = buffer.data.subarray(length);
      return out;
    },
    release() {
      socket.off("data", onData);
      if (buffer.data.length) socket.unshift(buffer.data);
      buffer.data = Buffer.alloc(0);
    },
  };
}

/** Wrap a tunneled socket in TLS for https targets. */
export function wrapTls(socket, { host, servername }) {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, servername: servername || host, ALPNProtocols: ["http/1.1"] });
    secure.once("secureConnect", () => resolve(secure));
    secure.once("error", reject);
  });
}
