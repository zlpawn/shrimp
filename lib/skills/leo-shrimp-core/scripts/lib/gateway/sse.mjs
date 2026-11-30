/** Minimal SSE reader over a fetch ReadableStream: yields `{ event, data }`. */
export async function* iterateSse(readable) {
  const reader = readable.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });

      let boundary = findBoundary(buffer);
      while (boundary) {
        const chunk = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        const parsed = parseChunk(chunk);
        if (parsed) yield parsed;
        boundary = findBoundary(buffer);
      }
      if (done) break;
    }
    const tail = parseChunk(buffer);
    if (tail) yield tail;
  } finally {
    // releaseLock alone leaves the upstream body open when a consumer stops
    // early (client disconnect, break on [DONE]); cancel actually stops it.
    await reader.cancel?.().catch?.(() => {});
    reader.releaseLock?.();
  }
}

function findBoundary(text) {
  const lf = text.indexOf("\n\n");
  const crlf = text.indexOf("\r\n\r\n");
  if (lf < 0 && crlf < 0) return null;
  if (crlf >= 0 && (lf < 0 || crlf < lf)) return { index: crlf, length: 4 };
  return { index: lf, length: 2 };
}

function parseChunk(raw) {
  let event = "";
  const dataLines = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (!dataLines.length) return null;
  const data = dataLines.join("\n");
  if (data === "[DONE]") return { event, data, done: true };
  return { event, data, done: false, json: safeParse(data) };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
