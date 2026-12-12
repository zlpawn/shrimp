#!/usr/bin/env node
/**
 * leo-android-adb UI inspection, Set-of-Mark annotation, and verified tap/input CLI.
 * Zero third-party dependencies (Node.js built-ins only).
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

export const DEFAULT_WORK_DIR = path.join(
  os.homedir(),
  ".shrimp",
  "skills",
  "leo-android-adb",
);

const PALETTE = [
  [230, 57, 70],   // crimson
  [29, 132, 181],  // strong blue
  [42, 157, 143],  // teal
  [231, 111, 81],  // coral
  [131, 56, 236],  // violet
  [214, 40, 120],  // magenta
];

// Compact 5x7 pixel font for digits 0-9, 'x', 'y', ','
const FONT_5X7 = {
  "0": [
    "01110",
    "10001",
    "10011",
    "10101",
    "11001",
    "10001",
    "01110",
  ],
  "1": [
    "00100",
    "01100",
    "00100",
    "00100",
    "00100",
    "00100",
    "01110",
  ],
  "2": [
    "01110",
    "10001",
    "00001",
    "00110",
    "01000",
    "10000",
    "11111",
  ],
  "3": [
    "11110",
    "00001",
    "00001",
    "01110",
    "00001",
    "00001",
    "11110",
  ],
  "4": [
    "00010",
    "00110",
    "01010",
    "10010",
    "11111",
    "00010",
    "00010",
  ],
  "5": [
    "11111",
    "10000",
    "11110",
    "00001",
    "00001",
    "10001",
    "01110",
  ],
  "6": [
    "01110",
    "10000",
    "11110",
    "10001",
    "10001",
    "10001",
    "01110",
  ],
  "7": [
    "11111",
    "00001",
    "00010",
    "00100",
    "01000",
    "01000",
    "01000",
  ],
  "8": [
    "01110",
    "10001",
    "10001",
    "01110",
    "10001",
    "10001",
    "01110",
  ],
  "9": [
    "01110",
    "10001",
    "10001",
    "01111",
    "00001",
    "00010",
    "01100",
  ],
};

// Precompute IEEE CRC32 table for PNG encoding
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function decodeXmlEntities(str) {
  if (!str) return "";
  return str.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (_, entity) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      if (entity.startsWith("#x")) {
        return String.fromCodePoint(parseInt(entity.slice(2), 16));
      }
      if (entity.startsWith("#")) {
        return String.fromCodePoint(parseInt(entity.slice(1), 10));
      }
      return `&${entity};`;
    },
  );
}

export function parseBounds(boundsStr) {
  const match = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(
    String(boundsStr || "").trim(),
  );
  if (!match) return null;
  const x1 = Number(match[1]);
  const y1 = Number(match[2]);
  const x2 = Number(match[3]);
  const y2 = Number(match[4]);
  const width = x2 - x1;
  const height = y2 - y1;
  if (width <= 0 || height <= 0) return null;
  return {
    x1,
    y1,
    x2,
    y2,
    width,
    height,
    cx: Math.round((x1 + x2) / 2),
    cy: Math.round((y1 + y2) / 2),
    area: width * height,
  };
}

function parseAttributes(attrText) {
  const attrs = {};
  const re = /([\w:-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2]);
  }
  return attrs;
}

/**
 * Parse Android uiautomator XML into a tree of node objects.
 */
export function parseUiXml(xmlText) {
  const root = { tag: "root", attrs: {}, children: [], parent: null };
  const stack = [root];
  const tagRe = /<(\/?)([\w:-]+)([^>]*?)(\/?)>/g;
  let match;
  while ((match = tagRe.exec(String(xmlText || ""))) !== null) {
    const [, closingSlash, tagName, attrRaw, selfClosing] = match;
    if (tagName.startsWith("?")) continue;
    if (closingSlash === "/") {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs = parseAttributes(attrRaw);
    const parent = stack[stack.length - 1];
    const node = {
      tag: tagName,
      attrs,
      bounds: parseBounds(attrs.bounds),
      children: [],
      parent,
    };
    parent.children.push(node);
    if (selfClosing !== "/") {
      stack.push(node);
    }
  }
  return root;
}

function shortResourceId(resourceId) {
  if (!resourceId) return "";
  const idx = resourceId.lastIndexOf("/");
  return idx >= 0 ? resourceId.slice(idx + 1) : resourceId;
}

function shortClassName(className) {
  if (!className) return "";
  const idx = className.lastIndexOf(".");
  return idx >= 0 ? className.slice(idx + 1) : className;
}

function ownLabelOf(node) {
  const text = (node.attrs.text || "").trim();
  const desc = (node.attrs["content-desc"] || "").trim();
  if (text && desc && text !== desc) return `${text} (${desc})`;
  return text || desc;
}

function isEditableClass(className) {
  const short = shortClassName(className);
  return short.includes("EditText") || short.includes("AutoCompleteTextView");
}

function isWebOrCanvasClass(className) {
  const cls = String(className || "");
  return /(WebView|FlutterView|SurfaceView|GLSurfaceView|TextureView|ReactRootView)/i.test(
    cls,
  );
}

function isDirectlyInteractive(node) {
  const a = node.attrs;
  return (
    a.clickable === "true" ||
    a.checkable === "true" ||
    a["long-clickable"] === "true" ||
    isEditableClass(a.class)
  );
}

function collectNonClickableDescendantLabels(node, out = []) {
  for (const child of node.children) {
    if (child.tag !== "node") continue;
    if (isDirectlyInteractive(child)) continue; // keep nested interactive buttons separate
    const label = ownLabelOf(child);
    if (label && !out.includes(label)) {
      out.push(label);
    }
    collectNonClickableDescendantLabels(child, out);
  }
  return out;
}

function computeIoU(a, b) {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  if (ix2 <= ix1 || iy2 <= iy1) return 0;
  const inter = (ix2 - ix1) * (iy2 - iy1);
  const union = a.area + b.area - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Extract clean, deduplicated, clickable/labeled UI elements from uiautomator XML.
 */
export function extractInteractiveElements(xmlText, screenSize = null) {
  const tree = parseUiXml(xmlText);
  const allNodes = [];

  function walk(node) {
    if (node.tag === "node") allNodes.push(node);
    for (const c of node.children) walk(c);
  }
  walk(tree);

  let screenW = screenSize?.width || 0;
  let screenH = screenSize?.height || 0;
  if (!screenW || !screenH) {
    for (const n of allNodes) {
      if (n.bounds) {
        screenW = Math.max(screenW, n.bounds.x2);
        screenH = Math.max(screenH, n.bounds.y2);
      }
    }
  }
  if (!screenW || !screenH) {
    screenW = 1080;
    screenH = 2400;
  }
  const screenArea = screenW * screenH;

  let webviewDetected = false;
  const absorbedByClickable = new Set();
  const candidates = [];

  // Pass 1: find clickable/editable/checkable nodes and mark descendants whose labels they absorb
  for (const node of allNodes) {
    const b = node.bounds;
    if (!b) continue;
    if (b.x2 <= 0 || b.y2 <= 0 || b.x1 >= screenW || b.y1 >= screenH) continue;

    if (
      isWebOrCanvasClass(node.attrs.class) &&
      b.area >= screenArea * 0.2
    ) {
      webviewDetected = true;
    }

    const enabled = node.attrs.enabled !== "false";
    if (!enabled && !ownLabelOf(node)) continue;

    const interactive = isDirectlyInteractive(node);
    const editable = isEditableClass(node.attrs.class);
    const areaRatio = b.area / screenArea;
    const ownLabel = ownLabelOf(node);
    const shortId = shortResourceId(node.attrs["resource-id"]);

    if (interactive) {
      // Skip giant full-screen backdrop containers unless editable or explicitly labeled
      if (areaRatio >= 0.9 && !editable && !ownLabel) {
        continue;
      }

      const childLabels = collectNonClickableDescendantLabels(node);
      const label = ownLabel || childLabels.join(" | ");

      // Skip unlabeled huge container shells (>45% screen area) that have no text/id
      if (!label && !shortId && !editable && areaRatio > 0.45) {
        continue;
      }

      // Mark non-clickable descendants as absorbed so we don't emit duplicates
      if (childLabels.length > 0) {
        const markAbsorbed = (cur) => {
          for (const ch of cur.children) {
            if (ch.tag !== "node") continue;
            if (isDirectlyInteractive(ch)) continue;
            absorbedByClickable.add(ch);
            markAbsorbed(ch);
          }
        };
        markAbsorbed(node);
      }

      candidates.push({
        node,
        bounds: b,
        label,
        text: (node.attrs.text || "").trim(),
        contentDesc: (node.attrs["content-desc"] || "").trim(),
        resourceId: node.attrs["resource-id"] || "",
        shortId,
        className: shortClassName(node.attrs.class),
        clickable: node.attrs.clickable === "true",
        editable,
        checkable: node.attrs.checkable === "true",
        checked: node.attrs.checked === "true",
        password: node.attrs.password === "true",
        enabled,
        scrollable: node.attrs.scrollable === "true",
        source: "interactive",
      });
    }
  }

  // Pass 2: include meaningful non-clickable labeled nodes not absorbed by a clickable ancestor
  // (critical for custom OnTouchListener / React Native / Compose views where clickable="false")
  for (const node of allNodes) {
    if (isDirectlyInteractive(node)) continue;
    if (absorbedByClickable.has(node)) continue;
    const b = node.bounds;
    if (!b) continue;
    if (b.x2 <= 0 || b.y2 <= 0 || b.x1 >= screenW || b.y1 >= screenH) continue;
    if (b.area / screenArea >= 0.9) continue;

    const ownLabel = ownLabelOf(node);
    if (!ownLabel) continue;

    candidates.push({
      node,
      bounds: b,
      label: ownLabel,
      text: (node.attrs.text || "").trim(),
      contentDesc: (node.attrs["content-desc"] || "").trim(),
      resourceId: node.attrs["resource-id"] || "",
      shortId: shortResourceId(node.attrs["resource-id"]),
      className: shortClassName(node.attrs.class),
      clickable: false,
      editable: false,
      checkable: node.attrs.checkable === "true",
      checked: node.attrs.checked === "true",
      password: node.attrs.password === "true",
      enabled: node.attrs.enabled !== "false",
      scrollable: node.attrs.scrollable === "true",
      source: "label-node",
    });
  }

  // Deduplicate near-identical overlapping boxes
  const deduped = [];
  for (const cand of candidates) {
    const dupIdx = deduped.findIndex((existing) => {
      const iou = computeIoU(existing.bounds, cand.bounds);
      if (iou >= 0.85) return true;
      if (
        existing.bounds.cx === cand.bounds.cx &&
        existing.bounds.cy === cand.bounds.cy &&
        existing.label === cand.label
      ) {
        return true;
      }
      return false;
    });

    if (dupIdx === -1) {
      deduped.push(cand);
    } else {
      const existing = deduped[dupIdx];
      // Prefer clickable/editable or richer label
      const candScore =
        (cand.clickable ? 4 : 0) +
        (cand.editable ? 3 : 0) +
        (cand.label ? 2 : 0) +
        (cand.shortId ? 1 : 0);
      const existScore =
        (existing.clickable ? 4 : 0) +
        (existing.editable ? 3 : 0) +
        (existing.label ? 2 : 0) +
        (existing.shortId ? 1 : 0);
      if (candScore > existScore) {
        deduped[dupIdx] = cand;
      }
    }
  }

  // Sort in reading order: y band (16px) then x
  deduped.sort((a, b) => {
    const bandDiff =
      Math.floor(a.bounds.y1 / 16) - Math.floor(b.bounds.y1 / 16);
    if (bandDiff !== 0) return bandDiff;
    return a.bounds.x1 - b.bounds.x1;
  });

  const elements = deduped.map((item, idx) => ({
    id: idx + 1,
    label: item.label,
    text: item.text,
    contentDesc: item.contentDesc,
    resourceId: item.resourceId,
    shortId: item.shortId,
    className: item.className,
    clickable: item.clickable,
    editable: item.editable,
    checkable: item.checkable,
    checked: item.checked,
    password: item.password,
    enabled: item.enabled,
    source: item.source,
    bounds: `[${item.bounds.x1},${item.bounds.y1}][${item.bounds.x2},${item.bounds.y2}]`,
    rect: {
      x1: item.bounds.x1,
      y1: item.bounds.y1,
      x2: item.bounds.x2,
      y2: item.bounds.y2,
    },
    cx: item.bounds.cx,
    cy: item.bounds.cy,
    nx: Number((item.bounds.cx / screenW).toFixed(4)),
    ny: Number((item.bounds.cy / screenH).toFixed(4)),
  }));

  return {
    screenSize: { width: screenW, height: screenH },
    totalNodes: allNodes.length,
    webviewDetected,
    sparseUi: elements.length < 3,
    elements,
  };
}

export function findElements(elements, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const exact = [];
  const partial = [];
  for (const el of elements) {
    const fields = [el.label, el.text, el.contentDesc, el.shortId, el.resourceId]
      .filter(Boolean)
      .map((s) => s.toLowerCase());
    if (fields.some((f) => f === q)) {
      exact.push(el);
    } else if (fields.some((f) => f.includes(q))) {
      partial.push(el);
    }
  }
  return [...exact, ...partial];
}

// ---------------- Zero-dependency PNG Decoder / Annotator / Encoder ----------------

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buffer) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(sig)) {
    throw new Error("Invalid PNG signature");
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatParts = [];

  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const len = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buffer.length) break;

    if (type === "IHDR") {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
      interlace = buffer[dataStart + 12];
    } else if (type === "IDAT") {
      idatParts.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(
      `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`,
    );
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const expectedLen = height * (stride + 1);
  if (raw.length < expectedLen) {
    throw new Error(`Truncated PNG data (${raw.length} < ${expectedLen})`);
  }

  const pixels = new Uint8Array(width * height * 4);
  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];

    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + 1 + i];
      const a = i >= bpp ? curRow[i - bpp] : 0;
      const b = prevRow[i];
      const c = i >= bpp ? prevRow[i - bpp] : 0;

      let recon;
      if (filter === 0) recon = x;
      else if (filter === 1) recon = (x + a) & 0xff;
      else if (filter === 2) recon = (x + b) & 0xff;
      else if (filter === 3) recon = (x + ((a + b) >>> 1)) & 0xff;
      else if (filter === 4) recon = (x + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter: ${filter}`);

      curRow[i] = recon;
    }

    const dstRow = y * width * 4;
    if (bpp === 4) {
      pixels.set(curRow, dstRow);
    } else {
      for (let px = 0; px < width; px++) {
        const s = px * 3;
        const d = dstRow + px * 4;
        pixels[d] = curRow[s];
        pixels[d + 1] = curRow[s + 1];
        pixels[d + 2] = curRow[s + 2];
        pixels[d + 3] = 255;
      }
    }
    prevRow.set(curRow);
  }

  return { width, height, pixels };
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodePngRgba(width, height, pixels) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 0; // Filter None (fast & clean)
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), dst + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 1 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function blendPixel(pixels, width, height, x, y, r, g, b, alpha = 1) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const idx = (y * width + x) * 4;
  if (alpha >= 1) {
    pixels[idx] = r;
    pixels[idx + 1] = g;
    pixels[idx + 2] = b;
    pixels[idx + 3] = 255;
  } else {
    const inv = 1 - alpha;
    pixels[idx] = Math.round(r * alpha + pixels[idx] * inv);
    pixels[idx + 1] = Math.round(g * alpha + pixels[idx + 1] * inv);
    pixels[idx + 2] = Math.round(b * alpha + pixels[idx + 2] * inv);
    pixels[idx + 3] = 255;
  }
}

function fillRect(pixels, width, height, x1, y1, x2, y2, rgb, alpha = 1) {
  const sx = Math.max(0, Math.min(width - 1, Math.round(x1)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(y1)));
  const ex = Math.max(0, Math.min(width - 1, Math.round(x2)));
  const ey = Math.max(0, Math.min(height - 1, Math.round(y2)));
  for (let y = sy; y <= ey; y++) {
    for (let x = sx; x <= ex; x++) {
      blendPixel(pixels, width, height, x, y, rgb[0], rgb[1], rgb[2], alpha);
    }
  }
}

function strokeRect(pixels, width, height, x1, y1, x2, y2, thickness, rgb) {
  const t = Math.max(1, thickness);
  fillRect(pixels, width, height, x1, y1, x2, y1 + t - 1, rgb, 0.95);
  fillRect(pixels, width, height, x1, y2 - t + 1, x2, y2, rgb, 0.95);
  fillRect(pixels, width, height, x1, y1, x1 + t - 1, y2, rgb, 0.95);
  fillRect(pixels, width, height, x2 - t + 1, y1, x2, y2, rgb, 0.95);
}

function drawDigits(pixels, width, height, text, x0, y0, scale, rgb) {
  let cursorX = Math.round(x0);
  const startY = Math.round(y0);
  for (const ch of String(text)) {
    const glyph = FONT_5X7[ch];
    if (!glyph) {
      cursorX += 4 * scale;
      continue;
    }
    for (let row = 0; row < glyph.length; row++) {
      for (let col = 0; col < glyph[row].length; col++) {
        if (glyph[row][col] === "1") {
          fillRect(
            pixels,
            width,
            height,
            cursorX + col * scale,
            startY + row * scale,
            cursorX + (col + 1) * scale - 1,
            startY + (row + 1) * scale - 1,
            rgb,
            1,
          );
        }
      }
    }
    cursorX += 6 * scale;
  }
}

function drawBadge(pixels, width, height, text, x, y, scale, bgRgb) {
  const str = String(text);
  const padX = Math.max(3, scale * 2);
  const padY = Math.max(3, Math.round(scale * 1.5));
  const textW = str.length * 6 * scale - scale;
  const textH = 7 * scale;
  const boxW = textW + padX * 2;
  const boxH = textH + padY * 2;

  const bx = Math.max(0, Math.min(width - boxW - 1, Math.round(x)));
  const by = Math.max(0, Math.min(height - boxH - 1, Math.round(y)));

  fillRect(pixels, width, height, bx, by, bx + boxW, by + boxH, bgRgb, 0.92);
  drawDigits(
    pixels,
    width,
    height,
    str,
    bx + padX,
    by + padY,
    scale,
    [255, 255, 255],
  );
  return { x1: bx, y1: by, x2: bx + boxW, y2: by + boxH };
}

function drawCoordinateGrid(pixels, width, height, scale) {
  const stepX = width >= 900 ? 200 : 100;
  const stepY = height >= 1600 ? 200 : 100;
  const lineColor = [0, 180, 216];
  const labelBg = [15, 23, 42];
  const labelScale = Math.max(2, scale - 1);

  for (let x = stepX; x < width; x += stepX) {
    for (let y = 0; y < height; y++) {
      if ((y & 7) < 4) {
        blendPixel(pixels, width, height, x, y, lineColor[0], lineColor[1], lineColor[2], 0.55);
      }
    }
    drawBadge(pixels, width, height, String(x), x + 4, 8, labelScale, labelBg);
  }

  for (let y = stepY; y < height; y += stepY) {
    for (let x = 0; x < width; x++) {
      if ((x & 7) < 4) {
        blendPixel(pixels, width, height, x, y, lineColor[0], lineColor[1], lineColor[2], 0.55);
      }
    }
    drawBadge(pixels, width, height, String(y), 8, y + 4, labelScale, labelBg);
  }
}

/**
 * Draw Set-of-Mark numbered bounding boxes (and optional pixel grid) on a PNG buffer.
 */
export function annotatePngBuffer(pngBuffer, elements, options = {}) {
  const { width, height, pixels } = decodePng(pngBuffer);
  const scale = Math.max(2, Math.min(4, Math.round(width / 360)));
  const stroke = Math.max(2, Math.round(width / 360));

  if (options.grid) {
    drawCoordinateGrid(pixels, width, height, scale);
  }

  const placedBadges = [];
  for (const el of elements) {
    const color = PALETTE[(el.id - 1) % PALETTE.length];
    const { x1, y1, x2, y2 } = el.rect;
    strokeRect(pixels, width, height, x1, y1, x2, y2, stroke, color);

    // Slight vertical nudge if badge collides heavily with an already-placed badge
    let badgeX = x1;
    let badgeY = y1;
    for (const prev of placedBadges) {
      if (
        Math.abs(badgeX - prev.x1) < 20 * scale &&
        Math.abs(badgeY - prev.y1) < 10 * scale
      ) {
        badgeY = Math.min(height - 12 * scale, prev.y2 + 2);
      }
    }
    const placed = drawBadge(
      pixels,
      width,
      height,
      String(el.id),
      badgeX,
      badgeY,
      scale,
      color,
    );
    placedBadges.push(placed);
  }

  return encodePngRgba(width, height, pixels);
}

// ---------------- ADB Helpers ----------------

function adbBaseArgs(serial) {
  return serial ? ["-s", serial] : [];
}

function runAdbText(args, serial, timeoutMs = 15000) {
  const res = spawnSync("adb", [...adbBaseArgs(serial), ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
  });
  if (res.error) {
    throw new Error(`adb execution failed: ${res.error.message}`);
  }
  return {
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function runAdbBuffer(args, serial, timeoutMs = 15000) {
  return execFileSync("adb", [...adbBaseArgs(serial), ...args], {
    timeout: timeoutMs,
    maxBuffer: 50 * 1024 * 1024,
  });
}

function sleepSync(ms) {
  if (ms <= 0) return;
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

export function parseWmSizeOutput(output) {
  const str = String(output || "");
  const override = /Override size:\s*(\d+)x(\d+)/i.exec(str);
  if (override) {
    return { width: Number(override[1]), height: Number(override[2]) };
  }
  const physical = /Physical size:\s*(\d+)x(\d+)/i.exec(str);
  if (physical) {
    return { width: Number(physical[1]), height: Number(physical[2]) };
  }
  return null;
}

export function parseTopActivityOutput(output) {
  const str = String(output || "");
  const m1 =
    /topResumedActivity=ActivityRecord\{[^}]*\s+([\w.$]+\/[\w.$]+)/.exec(str);
  if (m1) return m1[1];
  const m2 = /mCurrentFocus=Window\{[^}]*\s+([\w.$]+\/[\w.$]+)/.exec(str);
  if (m2) return m2[1];
  const m3 = /ResumedActivity:.*?\s+([\w.$]+\/[\w.$]+)/.exec(str);
  if (m3) return m3[1];
  return "";
}

function getScreenSize(serial) {
  const res = runAdbText(["shell", "wm", "size"], serial, 8000);
  return parseWmSizeOutput(res.stdout);
}

function getTopActivity(serial) {
  const res = runAdbText(
    ["shell", "dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity' | head -n 3"],
    serial,
    8000,
  );
  const act = parseTopActivityOutput(res.stdout);
  if (act) return act;
  const win = runAdbText(
    ["shell", "dumpsys window | grep mCurrentFocus | head -n 2"],
    serial,
    8000,
  );
  return parseTopActivityOutput(win.stdout);
}

function dumpUiXmlWithRetry(serial, remotePath = "/sdcard/leo_ui.xml") {
  const attempts = [
    ["shell", "uiautomator", "dump", remotePath],
    ["shell", "uiautomator", "dump", "--compressed", remotePath],
    ["shell", "uiautomator", "dump", "--compressed", remotePath],
  ];

  let lastErr = "";
  for (let i = 0; i < attempts.length; i++) {
    const dumpRes = runAdbText(attempts[i], serial, 15000);
    const combined = `${dumpRes.stdout} ${dumpRes.stderr}`.trim();
    if (dumpRes.status === 0 && !/ERROR:/i.test(combined)) {
      const catRes = runAdbText(["shell", "cat", remotePath], serial, 10000);
      if (catRes.status === 0 && catRes.stdout.includes("<hierarchy")) {
        return { ok: true, xml: catRes.stdout, attempt: i + 1, error: "" };
      }
      lastErr = `xml read failed: ${catRes.stderr || "empty output"}`;
    } else {
      lastErr = combined || `exit code ${dumpRes.status}`;
    }
    if (i < attempts.length - 1) sleepSync(600);
  }
  return { ok: false, xml: "", attempt: attempts.length, error: lastErr };
}

function formatElementLine(el) {
  const flags = [];
  if (el.clickable) flags.push("click");
  if (el.editable) flags.push("input");
  if (el.checkable) flags.push(el.checked ? "checked" : "unchecked");
  if (el.source === "label-node") flags.push("label-only");
  const flagStr = flags.length ? `[${flags.join(",")}]` : "";
  const idPart = el.shortId ? ` id=${el.shortId}` : "";
  const labelPart = el.label ? `"${el.label.replace(/\s+/g, " ").slice(0, 60)}"` : "(no-text)";
  return `  [${el.id}] ${labelPart} (${el.cx}, ${el.cy}) ${flagStr}${idPart} <${el.className}>`;
}

// ---------------- CLI Commands ----------------

function parseCliArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function ensureWorkDir(workDir) {
  fs.mkdirSync(workDir, { recursive: true });
}

function doInspect(opts) {
  const workDir = opts["work-dir"] || DEFAULT_WORK_DIR;
  const serial = opts.serial || null;
  ensureWorkDir(workDir);

  const screenSize = getScreenSize(serial);
  const activity = getTopActivity(serial);

  const screenPath = path.join(workDir, "screen.png");
  const pngBuf = runAdbBuffer(["exec-out", "screencap", "-p"], serial, 15000);
  fs.writeFileSync(screenPath, pngBuf);

  const dump = dumpUiXmlWithRetry(serial);
  const xmlPath = path.join(workDir, "ui.xml");
  let parsed = {
    screenSize: screenSize || { width: 1080, height: 2400 },
    totalNodes: 0,
    webviewDetected: false,
    sparseUi: true,
    elements: [],
  };
  if (dump.ok) {
    fs.writeFileSync(xmlPath, dump.xml, "utf8");
    parsed = extractInteractiveElements(dump.xml, screenSize);
  }

  const autoGrid =
    Boolean(opts.grid) || !dump.ok || parsed.webviewDetected || parsed.sparseUi;
  const annotatedPath = path.join(workDir, "annotated.png");
  let annotatedOk = false;
  let annotateError = "";
  try {
    const outPng = annotatePngBuffer(pngBuf, parsed.elements, {
      grid: autoGrid,
    });
    fs.writeFileSync(annotatedPath, outPng);
    annotatedOk = true;
  } catch (err) {
    annotateError = err.message;
  }

  const snapshot = {
    capturedAt: new Date().toISOString(),
    activity,
    screenSize: parsed.screenSize,
    uiDumpOk: dump.ok,
    uiDumpError: dump.error,
    webviewDetected: parsed.webviewDetected,
    sparseUi: parsed.sparseUi,
    gridDrawn: autoGrid,
    screenPath,
    annotatedPath: annotatedOk ? annotatedPath : "",
    annotateError,
    xmlPath: dump.ok ? xmlPath : "",
    elements: parsed.elements,
  };

  const jsonPath = path.join(workDir, "elements.json");
  fs.writeFileSync(jsonPath, JSON.stringify(snapshot, null, 2), "utf8");

  if (opts.json) {
    console.log(JSON.stringify(snapshot, null, 2));
    return snapshot;
  }

  console.log(`Activity: ${activity || "(unknown)"}`);
  console.log(
    `Screen: ${parsed.screenSize.width}x${parsed.screenSize.height} | Elements: ${parsed.elements.length} | UI dump: ${dump.ok ? "OK" : `FAILED (${dump.error})`}`,
  );
  if (parsed.webviewDetected || parsed.sparseUi || !dump.ok) {
    console.log(
      `Notice: ${!dump.ok ? "UI dump failed" : parsed.webviewDetected ? "WebView/Canvas detected" : "Sparse UI"} -> calibrated pixel grid drawn on annotated.png (use --xy x,y or --norm nx,ny if needed).`,
    );
  }
  console.log(`Screen PNG:    ${screenPath}`);
  if (annotatedOk) console.log(`Annotated PNG: ${annotatedPath}`);
  console.log(`Elements JSON: ${jsonPath}`);
  console.log("Elements:");
  for (const el of parsed.elements) {
    console.log(formatElementLine(el));
  }
  return snapshot;
}

function loadElementsSnapshot(workDir) {
  const jsonPath = path.join(workDir, "elements.json");
  if (!fs.existsSync(jsonPath)) {
    throw new Error(
      `No elements.json found at ${jsonPath}. Run 'inspect' first.`,
    );
  }
  return JSON.parse(fs.readFileSync(jsonPath, "utf8"));
}

function resolveTarget(opts, workDir, serial) {
  let snapshot = null;
  if (opts.live) {
    snapshot = doInspect({ ...opts, json: false });
  }

  if (opts.xy) {
    const m = /^(\d+)\s*,\s*(\d+)$/.exec(String(opts.xy).trim());
    if (!m) throw new Error(`Invalid --xy format: ${opts.xy} (expected x,y)`);
    return {
      cx: Number(m[1]),
      cy: Number(m[2]),
      desc: `xy(${m[1]},${m[2]})`,
      element: null,
      snapshot,
    };
  }

  if (opts.norm) {
    const m = /^([0-9.]+)\s*,\s*([0-9.]+)$/.exec(String(opts.norm).trim());
    if (!m) {
      throw new Error(`Invalid --norm format: ${opts.norm} (expected 0..1,0..1)`);
    }
    const size = getScreenSize(serial) ||
      snapshot?.screenSize || { width: 1080, height: 2400 };
    const cx = Math.round(Number(m[1]) * size.width);
    const cy = Math.round(Number(m[2]) * size.height);
    return {
      cx,
      cy,
      desc: `norm(${m[1]},${m[2]}) -> (${cx},${cy})`,
      element: null,
      snapshot,
    };
  }

  if (!snapshot) snapshot = loadElementsSnapshot(workDir);

  if (opts.id !== undefined) {
    const idNum = Number(opts.id);
    const el = snapshot.elements.find((item) => item.id === idNum);
    if (!el) throw new Error(`Element #${idNum} not found in elements.json`);
    return {
      cx: el.cx,
      cy: el.cy,
      desc: `#${el.id} "${el.label || el.shortId || el.className}"`,
      element: el,
      snapshot,
    };
  }

  if (opts.query) {
    const matches = findElements(snapshot.elements, opts.query);
    if (matches.length === 0) {
      throw new Error(`No UI element matched query "${opts.query}"`);
    }
    const idx = opts.index ? Number(opts.index) : 0;
    const el = matches[idx] || matches[0];
    return {
      cx: el.cx,
      cy: el.cy,
      desc: `#${el.id} "${el.label || el.shortId || el.className}" (matched ${matches.length})`,
      element: el,
      snapshot,
    };
  }

  throw new Error("Specify one of --id, --query, --xy, or --norm");
}

function doFind(opts) {
  const workDir = opts["work-dir"] || DEFAULT_WORK_DIR;
  if (!opts.query) throw new Error("--query is required for find");
  const snapshot = opts.live
    ? doInspect({ ...opts, json: false })
    : loadElementsSnapshot(workDir);
  const matches = findElements(snapshot.elements, opts.query);
  if (opts.json) {
    console.log(JSON.stringify(matches, null, 2));
    return;
  }
  console.log(`Matches for "${opts.query}": ${matches.length}`);
  for (const el of matches) {
    console.log(formatElementLine(el));
  }
}

function doTap(opts) {
  const workDir = opts["work-dir"] || DEFAULT_WORK_DIR;
  const serial = opts.serial || null;
  const verify = !opts["no-verify"];
  const waitMs = opts["wait-ms"] ? Number(opts["wait-ms"]) : 800;

  const target = resolveTarget(opts, workDir, serial);
  const beforeActivity = getTopActivity(serial);
  let beforeElementsCount = target.snapshot?.elements?.length ?? null;
  let beforeLabelsKey = target.snapshot
    ? target.snapshot.elements.map((e) => `${e.label}@${e.bounds}`).join("|")
    : "";

  if (verify && !beforeLabelsKey) {
    const preDump = dumpUiXmlWithRetry(serial);
    if (preDump.ok) {
      const parsedBefore = extractInteractiveElements(
        preDump.xml,
        getScreenSize(serial),
      );
      beforeElementsCount = parsedBefore.elements.length;
      beforeLabelsKey = parsedBefore.elements
        .map((e) => `${e.label}@${e.bounds}`)
        .join("|");
    }
  }

  if (opts["clear-log"]) {
    runAdbText(["logcat", "-c"], serial, 5000);
  }

  const tapRes = runAdbText(
    ["shell", "input", "tap", String(target.cx), String(target.cy)],
    serial,
    10000,
  );
  if (tapRes.status !== 0) {
    throw new Error(`tap failed: ${tapRes.stderr || tapRes.stdout}`);
  }

  if (!verify) {
    console.log(`Tapped ${target.desc} at (${target.cx}, ${target.cy})`);
    return;
  }

  sleepSync(waitMs);
  const afterActivity = getTopActivity(serial);
  const dumpAfter = dumpUiXmlWithRetry(serial);
  let uiChanged = null;
  let afterCount = null;
  if (dumpAfter.ok) {
    const parsedAfter = extractInteractiveElements(
      dumpAfter.xml,
      getScreenSize(serial),
    );
    afterCount = parsedAfter.elements.length;
    const afterLabelsKey = parsedAfter.elements
      .map((e) => `${e.label}@${e.bounds}`)
      .join("|");
    uiChanged = beforeLabelsKey ? afterLabelsKey !== beforeLabelsKey : null;
  }

  const activityChanged = Boolean(
    beforeActivity && afterActivity && beforeActivity !== afterActivity,
  );

  const report = {
    tapped: target.desc,
    coords: { x: target.cx, y: target.cy },
    beforeActivity,
    afterActivity,
    activityChanged,
    uiChanged,
    beforeElementsCount,
    afterElementsCount: afterCount,
    logcatClearedBeforeTap: Boolean(opts["clear-log"]),
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`Tapped ${target.desc} at (${target.cx}, ${target.cy})`);
  console.log(
    `Verify: activityChanged=${activityChanged} (${beforeActivity || "?"} -> ${afterActivity || "?"}) | uiChanged=${uiChanged}`,
  );
  if (!activityChanged && !uiChanged) {
    console.log(
      "Hint: Screen did not change. Re-run 'inspect' to check for popups, disabled state, scroll needed, or WebView coordinates.",
    );
  }
}

function clearFocusedField(serial, charCount = 32) {
  runAdbText(["shell", "input", "keyevent", "123"], serial, 5000);
  const n = Math.max(8, Math.min(60, charCount + 8));
  const keys = Array(n).fill("67").join(" ");
  runAdbText(["shell", `input keyevent ${keys}`], serial, 10000);
}

function doInput(opts) {
  const workDir = opts["work-dir"] || DEFAULT_WORK_DIR;
  const serial = opts.serial || null;
  const text = opts.text;
  if (typeof text !== "string") {
    throw new Error("--text <ascii> is required for input");
  }
  if (/[^\x20-\x7E]/.test(text) || text.includes(" ")) {
    throw new Error(
      "adb input text only supports ASCII without spaces. For Chinese/spaces, see references/pitfalls.md §9 (ADBKeyBoard).",
    );
  }

  const target = resolveTarget(opts, workDir, serial);
  const maxRetries = opts.retries ? Number(opts.retries) : 2;
  const isPassword = Boolean(target.element?.password);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    runAdbText(
      ["shell", "input", "tap", String(target.cx), String(target.cy)],
      serial,
      8000,
    );
    sleepSync(250);
    if (attempt > 0 || opts.clear) {
      clearFocusedField(serial, Math.max(text.length, (target.element?.text || "").length));
      sleepSync(200);
    }
    runAdbText(["shell", "input", "text", text], serial, 10000);
    sleepSync(400);

    const dump = dumpUiXmlWithRetry(serial);
    if (!dump.ok) {
      console.log(
        `Input sent to ${target.desc}, but UI dump failed for verification (${dump.error}).`,
      );
      return;
    }

    const parsed = extractInteractiveElements(dump.xml, getScreenSize(serial));
    const matched = parsed.elements.find(
      (e) =>
        (target.element?.resourceId && e.resourceId === target.element.resourceId) ||
        (Math.abs(e.cx - target.cx) <= 10 && Math.abs(e.cy - target.cy) <= 10),
    );

    const actual = matched?.text || "";
    const verified = isPassword
      ? actual.length >= text.length
      : actual === text;

    if (verified) {
      console.log(
        `Input verified on ${target.desc} (attempt ${attempt + 1}/${maxRetries + 1}).`,
      );
      return;
    }
    if (attempt === maxRetries) {
      throw new Error(
        `Input verification failed after ${maxRetries + 1} attempts: expected "${text}", got "${actual}"`,
      );
    }
  }
}

function doAnnotateOffline(opts) {
  if (!opts.xml || !opts.png || !opts.out) {
    throw new Error("annotate requires --xml <file> --png <file> --out <file>");
  }
  const xmlText = fs.readFileSync(opts.xml, "utf8");
  const pngBuf = fs.readFileSync(opts.png);
  const decoded = decodePng(pngBuf);
  const parsed = extractInteractiveElements(xmlText, {
    width: decoded.width,
    height: decoded.height,
  });
  const outBuf = annotatePngBuffer(pngBuf, parsed.elements, {
    grid: Boolean(opts.grid) || parsed.webviewDetected || parsed.sparseUi,
  });
  fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
  fs.writeFileSync(opts.out, outBuf);
  if (opts["out-json"]) {
    fs.writeFileSync(opts["out-json"], JSON.stringify(parsed, null, 2), "utf8");
  }
  console.log(
    `Annotated ${parsed.elements.length} elements -> ${opts.out} (${decoded.width}x${decoded.height})`,
  );
}

function printHelp() {
  console.log(`leo-android-adb UI Inspector (zero-dependency Node.js CLI)

Usage:
  node scripts/ui_inspect.mjs inspect [--serial ID] [--work-dir DIR] [--grid] [--json]
  node scripts/ui_inspect.mjs find --query TEXT [--live] [--work-dir DIR] [--json]
  node scripts/ui_inspect.mjs tap (--id N | --query TEXT | --xy x,y | --norm nx,ny) [--clear-log] [--wait-ms 800] [--no-verify]
  node scripts/ui_inspect.mjs input (--id N | --query TEXT) --text ASCII [--clear] [--retries 2]
  node scripts/ui_inspect.mjs annotate --xml ui.xml --png screen.png --out annotated.png [--grid] [--out-json elements.json]
`);
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const cmd = args._[0] || "inspect";
  if (args.help || args.h || cmd === "help") {
    printHelp();
    return;
  }
  if (cmd === "inspect") doInspect(args);
  else if (cmd === "find") doFind(args);
  else if (cmd === "tap") doTap(args);
  else if (cmd === "input") doInput(args);
  else if (cmd === "annotate") doAnnotateOffline(args);
  else {
    printHelp();
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
