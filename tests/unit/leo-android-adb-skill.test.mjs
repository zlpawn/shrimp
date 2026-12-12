import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SKILL_DIR = path.join(ROOT, "lib", "skills", "leo-android-adb");
const SCRIPT_PATH = path.join(SKILL_DIR, "scripts", "ui_inspect.mjs");

const {
  decodeXmlEntities,
  parseBounds,
  parseWmSizeOutput,
  parseTopActivityOutput,
  extractInteractiveElements,
  findElements,
  decodePng,
  encodePngRgba,
  annotatePngBuffer,
} = await import(SCRIPT_PATH);

const SAMPLE_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.demo.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" scrollable="false" long-clickable="false" password="false" bounds="[0,0][1080,2400]">
    <node index="0" text="" resource-id="com.demo.app:id/btn_orders" class="android.widget.LinearLayout" package="com.demo.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" scrollable="false" long-clickable="false" password="false" bounds="[40,200][1040,360]">
      <node index="0" text="我的订单 &amp; 物流" resource-id="" class="android.widget.TextView" package="com.demo.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" scrollable="false" long-clickable="false" password="false" bounds="[80,240][600,320]" />
      <node index="1" text="删除" resource-id="com.demo.app:id/btn_delete" class="android.widget.Button" package="com.demo.app" content-desc="删除记录" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" scrollable="false" long-clickable="false" password="false" bounds="[860,230][1010,330]" />
    </node>
    <node index="1" text="" resource-id="com.demo.app:id/et_password" class="android.widget.EditText" package="com.demo.app" content-desc="密码输入框" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" scrollable="false" long-clickable="true" password="true" bounds="[80,460][1000,580]" />
    <node index="2" text="进入详情页" resource-id="" class="android.widget.TextView" package="com.demo.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" scrollable="false" long-clickable="false" password="false" bounds="[300,700][780,800]" />
  </node>
</hierarchy>`;

test("leo-android-adb contract: SKILL.md, references, package.json, and managed-catalog.json", () => {
  const skill = fs.readFileSync(path.join(SKILL_DIR, "SKILL.md"), "utf8");
  const cheatsheet = fs.readFileSync(
    path.join(SKILL_DIR, "references", "adb-cheatsheet.md"),
    "utf8",
  );
  const pitfalls = fs.readFileSync(
    path.join(SKILL_DIR, "references", "pitfalls.md"),
    "utf8",
  );
  const pkg = JSON.parse(
    fs.readFileSync(path.join(SKILL_DIR, "package.json"), "utf8"),
  );
  const catalog = JSON.parse(
    fs.readFileSync(path.join(ROOT, "lib", "skills", "managed-catalog.json"), "utf8"),
  );

  assert.match(skill, /^---\r?\nname: leo-android-adb\r?\ndescription: .+/);
  assert.ok(skill.includes("scripts/ui_inspect.mjs"));
  assert.ok(skill.includes("annotated.png"));
  assert.ok(skill.includes("adb reverse"));
  assert.ok(skill.includes("--clear-log"));
  assert.ok(skill.includes("--norm"));
  assert.ok(skill.includes("hw.gpu.mode=host"));
  assert.ok(skill.includes("-gpu host"));
  assert.ok(skill.includes("window_animation_scale 0"));
  assert.ok(cheatsheet.includes("adb reverse"));
  assert.ok(cheatsheet.includes("adb logcat -c"));
  assert.ok(cheatsheet.includes("10.0.2.2"));
  assert.ok(cheatsheet.includes("-gpu host -no-audio -no-boot-anim"));
  assert.ok(pitfalls.includes("§12"));
  assert.ok(pitfalls.includes("§13"));
  assert.ok(pitfalls.includes("§14"));
  assert.ok(pitfalls.includes("§15"));
  assert.ok(pitfalls.includes("§16"));

  assert.equal(pkg.name, "leo-android-adb");
  assert.equal(pkg.type, "module");

  const entry = catalog.skills.find((item) => item.id === "leo-android-adb");
  assert.ok(entry, "managed-catalog.json should register leo-android-adb");
  assert.equal(entry.managed, true);
  assert.equal(entry.requiresDaemon, false);
});

test("parsers handle bounds, XML entities, wm size, and topResumedActivity", () => {
  assert.equal(decodeXmlEntities("A &amp; B &lt;1&gt; &#65;"), "A & B <1> A");
  assert.deepEqual(parseBounds("[84,766][996,875]"), {
    x1: 84,
    y1: 766,
    x2: 996,
    y2: 875,
    width: 912,
    height: 109,
    cx: 540,
    cy: 821,
    area: 99408,
  });
  assert.equal(parseBounds("[10,10][10,20]"), null);

  assert.deepEqual(
    parseWmSizeOutput("Physical size: 1080x2400\nOverride size: 720x1600"),
    { width: 720, height: 1600 },
  );
  assert.deepEqual(parseWmSizeOutput("Physical size: 1080x2400"), {
    width: 1080,
    height: 2400,
  });

  assert.equal(
    parseTopActivityOutput(
      "topResumedActivity=ActivityRecord{abc123 u0 com.demo.app/.OrderActivity t42}",
    ),
    "com.demo.app/.OrderActivity",
  );
  assert.equal(
    parseTopActivityOutput(
      "mCurrentFocus=Window{def456 u0 com.demo.app/com.demo.app.LoginActivity}",
    ),
    "com.demo.app/com.demo.app.LoginActivity",
  );
});

test("extractInteractiveElements aggregates clickable containers, keeps nested buttons, and surfaces custom label nodes", () => {
  const result = extractInteractiveElements(SAMPLE_XML, {
    width: 1080,
    height: 2400,
  });

  assert.equal(result.webviewDetected, false);
  assert.equal(result.sparseUi, false);
  assert.equal(result.elements.length, 4);

  // Giant full-screen FrameLayout is filtered out
  assert.ok(!result.elements.some((e) => e.bounds === "[0,0][1080,2400]"));

  // Clickable container absorbs non-clickable TextView label, but not nested clickable Button
  const orderRow = findElements(result.elements, "我的订单")[0];
  assert.ok(orderRow);
  assert.equal(orderRow.shortId, "btn_orders");
  assert.equal(orderRow.label, "我的订单 & 物流");
  assert.equal(orderRow.cx, 540);
  assert.equal(orderRow.cy, 280);

  // Nested clickable button remains independently selectable
  const delBtn = findElements(result.elements, "btn_delete")[0];
  assert.ok(delBtn);
  assert.equal(delBtn.cx, 935);
  assert.equal(delBtn.cy, 280);

  // Password EditText keeps editable + password flags
  const pwdInput = findElements(result.elements, "et_password")[0];
  assert.ok(pwdInput);
  assert.equal(pwdInput.editable, true);
  assert.equal(pwdInput.password, true);

  // Non-clickable TextView not inside a clickable row is still preserved as label-node
  const customLabel = findElements(result.elements, "进入详情页")[0];
  assert.ok(customLabel);
  assert.equal(customLabel.source, "label-node");
  assert.equal(customLabel.cx, 540);
  assert.equal(customLabel.cy, 750);
});

test("extractInteractiveElements detects WebView / sparse UI for automatic grid fallback", () => {
  const webviewXml = `<?xml version='1.0' encoding='UTF-8' ?>
<hierarchy rotation="0">
  <node text="" resource-id="" class="android.webkit.WebView" clickable="true" enabled="true" bounds="[0,100][1080,2300]" />
</hierarchy>`;
  const result = extractInteractiveElements(webviewXml, {
    width: 1080,
    height: 2400,
  });
  assert.equal(result.webviewDetected, true);
  assert.equal(result.sparseUi, true);
});

test("PNG codec and Set-of-Mark annotator work with zero dependencies and CLI offline mode", () => {
  const width = 360;
  const height = 640;
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = 240;
    pixels[i * 4 + 1] = 244;
    pixels[i * 4 + 2] = 248;
    pixels[i * 4 + 3] = 255;
  }

  const basePng = encodePngRgba(width, height, pixels);
  const decoded = decodePng(basePng);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.pixels[0], 240);

  const xml = `<hierarchy rotation="0">
    <node text="登录" resource-id="com.demo:id/login" class="android.widget.Button" clickable="true" enabled="true" bounds="[40,120][320,200]" />
    <node text="注册" resource-id="com.demo:id/register" class="android.widget.Button" clickable="true" enabled="true" bounds="[40,260][320,340]" />
  </hierarchy>`;
  const parsed = extractInteractiveElements(xml, { width, height });
  const annotatedBuf = annotatePngBuffer(basePng, parsed.elements, {
    grid: true,
  });
  const annotatedDecoded = decodePng(annotatedBuf);
  assert.equal(annotatedDecoded.width, width);
  assert.equal(annotatedDecoded.height, height);

  // Confirm pixels at box border (x=40, y=120) were actually drawn over background
  const borderIdx = (120 * width + 40) * 4;
  assert.notEqual(annotatedDecoded.pixels[borderIdx], 240);

  // Test offline CLI subcommand end-to-end
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leo-android-adb-test-"));
  try {
    const xmlFile = path.join(tmpDir, "ui.xml");
    const pngFile = path.join(tmpDir, "screen.png");
    const outFile = path.join(tmpDir, "annotated.png");
    const outJson = path.join(tmpDir, "elements.json");
    fs.writeFileSync(xmlFile, xml, "utf8");
    fs.writeFileSync(pngFile, basePng);

    const stdout = execFileSync(
      process.execPath,
      [
        SCRIPT_PATH,
        "annotate",
        "--xml",
        xmlFile,
        "--png",
        pngFile,
        "--out",
        outFile,
        "--out-json",
        outJson,
        "--grid",
      ],
      { encoding: "utf8" },
    );

    assert.match(stdout, /Annotated 2 elements/);
    assert.ok(fs.existsSync(outFile));
    assert.ok(fs.existsSync(outJson));
    const json = JSON.parse(fs.readFileSync(outJson, "utf8"));
    assert.equal(json.elements.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("decodePng supports 8-bit RGB PNG with Paeth/Sub/Up/Average scanline filters", () => {
  // Build a valid 4x4 RGB PNG where each row uses a different PNG filter (0, 1, 2, 4)
  const w = 4;
  const h = 4;
  const bpp = 3;
  const stride = w * bpp;
  const raw = Buffer.alloc(h * (stride + 1));
  // Row 0 (filter 0 None): solid [10, 20, 30]
  raw[0] = 0;
  for (let x = 0; x < w; x++) {
    raw[1 + x * 3] = 10;
    raw[1 + x * 3 + 1] = 20;
    raw[1 + x * 3 + 2] = 30;
  }
  // Row 1 (filter 1 Sub): first pixel [10,20,30], deltas [0,0,0] -> all [10,20,30]
  raw[stride + 1] = 1;
  raw[stride + 2] = 10;
  raw[stride + 3] = 20;
  raw[stride + 4] = 30;
  // Row 2 (filter 2 Up): all 0 deltas -> copies Row 1 ([10,20,30])
  raw[2 * (stride + 1)] = 2;
  // Row 3 (filter 4 Paeth): all 0 deltas -> copies Row 2 ([10,20,30])
  raw[3 * (stride + 1)] = 4;

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB

  const makeChunk = (type, data) => {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    // Compute CRC32 via zlib.crc32 (Node 22+)
    crcBuf.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", zlib.deflateSync(raw)),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);

  const decoded = decodePng(png);
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      assert.deepEqual(
        [
          decoded.pixels[idx],
          decoded.pixels[idx + 1],
          decoded.pixels[idx + 2],
          decoded.pixels[idx + 3],
        ],
        [10, 20, 30, 255],
      );
    }
  }
});
