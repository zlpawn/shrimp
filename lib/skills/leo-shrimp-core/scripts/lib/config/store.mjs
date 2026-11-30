import fs from "node:fs";

export function readJson(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) return structuredClone(fallback);
  const text = fs.readFileSync(filePath, "utf8").replace(/^﻿/, "");
  if (!text.trim()) return structuredClone(fallback);
  return JSON.parse(text);
}

/** Atomic write (tmp + rename) that leaves a file untouched when content is equal. */
export function writeJson(filePath, value, { mode } = {}) {
  const next = `${JSON.stringify(value, null, 2)}\n`;
  const current = fs.existsSync(filePath)
    ? `${JSON.stringify(JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^﻿/, "")), null, 2)}\n`
    : "";
  if (current === next) return false;

  fs.mkdirSync(pathDir(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, next, { encoding: "utf8", mode });
  fs.renameSync(temporary, filePath);
  if (mode != null) {
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // Windows uses ACLs; POSIX modes are best-effort.
    }
  }
  return true;
}

function pathDir(filePath) {
  return filePath.slice(0, Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")));
}

/** Dotted-path reads/writes used by `config get/set/unset`. */
export function getPath(object, dotted) {
  return String(dotted || "")
    .split(".")
    .filter(Boolean)
    .reduce((value, key) => (value == null ? undefined : value[key]), object);
}

export function setPath(object, dotted, value) {
  const keys = String(dotted).split(".").filter(Boolean);
  if (!keys.length) throw new Error("empty config path");
  let cursor = object;
  for (const key of keys.slice(0, -1)) {
    if (cursor[key] == null || typeof cursor[key] !== "object") cursor[key] = {};
    cursor = cursor[key];
  }
  cursor[keys.at(-1)] = value;
  return object;
}

export function deletePath(object, dotted) {
  const keys = String(dotted).split(".").filter(Boolean);
  if (!keys.length) return false;
  let cursor = object;
  for (const key of keys.slice(0, -1)) {
    if (cursor?.[key] == null || typeof cursor[key] !== "object") return false;
    cursor = cursor[key];
  }
  const last = keys.at(-1);
  if (!(last in cursor)) return false;
  delete cursor[last];
  return true;
}

/** Parse a CLI value: JSON literals win, everything else stays a string. */
export function parseValue(raw) {
  const text = String(raw);
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if ((text.startsWith("{") && text.endsWith("}")) || (text.startsWith("[") && text.endsWith("]"))) {
    return JSON.parse(text);
  }
  return text;
}
