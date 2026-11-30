import fs from "node:fs";
import { ensureLogDir } from "./paths.mjs";

/**
 * Structured JSON-line logging. One writer, append-only; stdout mirrors so
 * `leo-shrimp logs` and the process log agree. Never throws into request paths.
 */
export function createLogger({ filePath, echo = true } = {}) {
  let stream = null;
  if (filePath) {
    try {
      stream = fs.createWriteStream(ensureLogDir(filePath), { flags: "a" });
    } catch {
      stream = null;
    }
  }

  function emit(level, event, fields = {}) {
    const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...fields });
    if (echo) console.log(line);
    stream?.write(`${line}\n`);
  }

  return {
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
    close: () => stream?.end(),
  };
}
