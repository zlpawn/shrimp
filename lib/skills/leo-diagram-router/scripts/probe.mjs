import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Parse SKILL.md metadata version if present.
 */
function parseSkillVersion(skillMdPath) {
  try {
    const content = fs.readFileSync(skillMdPath, "utf-8");
    const verMatch = content.match(/version:\s*["']?([0-9.a-zA-Z_-]+)["']?/);
    return verMatch ? verMatch[1] : null;
  } catch {
    return null;
  }
}

/**
 * Probe candidate locations for an external skill.
 */
export function probeSkill(skillName) {
  const home = os.homedir();
  const cwd = process.cwd();
  const candidates = [
    path.join(home, ".agents", "skills", skillName, "SKILL.md"),
    path.join(home, ".gemini", "config", "skills", skillName, "SKILL.md"),
    path.join(cwd, "lib", "skills", skillName, "SKILL.md"),
    path.join(cwd, ".agents", "skills", skillName, "SKILL.md"),
  ];

  const found = [];
  for (const skillMdPath of candidates) {
    if (fs.existsSync(skillMdPath)) {
      let realDir = path.dirname(skillMdPath);
      try {
        realDir = fs.realpathSync(realDir);
      } catch {
        // Ignore realpath fallback
      }
      found.push({
        skillMdPath,
        rootDir: realDir,
        version: parseSkillVersion(skillMdPath),
      });
    }
  }

  const primary = found[0] || null;
  return {
    name: skillName,
    installed: Boolean(primary),
    rootDir: primary ? primary.rootDir : null,
    skillMdPath: primary ? primary.skillMdPath : null,
    version: primary ? primary.version : null,
    allMatches: found,
  };
}

/**
 * Run a short command safely and return stdout/status.
 */
function runProbeCmd(cmd, args, timeoutMs = 4000) {
  try {
    const res = spawnSync(cmd, args, {
      encoding: "utf-8",
      timeout: timeoutMs,
      windowsHide: true,
    });
    if (res.error || res.status !== 0) {
      return { ok: false, stdout: (res.stdout || "").trim(), stderr: (res.stderr || "").trim() };
    }
    return { ok: true, stdout: (res.stdout || "").trim(), stderr: (res.stderr || "").trim() };
  } catch {
    return { ok: false, stdout: "", stderr: "" };
  }
}

/**
 * Probe Python runtime (>= 3.10 recommended by diagram-design), uv, and playwright.
 */
export function probeRuntime() {
  const pythonCandidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  let pythonInfo = { available: false, command: null, version: null, meets310: false, playwrightInstalled: false };

  for (const cmd of pythonCandidates) {
    const verRes = runProbeCmd(cmd, ["--version"]);
    if (!verRes.ok) continue;
    const match = verRes.stdout.match(/Python\s+(\d+)\.(\d+)\.(\d+)/i);
    if (!match) continue;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const meets310 = major > 3 || (major === 3 && minor >= 10);
    const pwRes = runProbeCmd(cmd, ["-c", "import playwright; print('ok')"]);
    pythonInfo = {
      available: true,
      command: cmd,
      version: `${match[1]}.${match[2]}.${match[3]}`,
      meets310,
      playwrightInstalled: pwRes.ok,
    };
    break;
  }

  const uvRes = runProbeCmd("uv", ["--version"]);
  const uvInfo = {
    available: uvRes.ok,
    version: uvRes.ok ? uvRes.stdout.replace(/^uv\s+/i, "") : null,
  };

  let pngExportReady = "unavailable";
  let pngExportAdvice = "HTML 与 SVG 导出可直接使用；PNG/PDF 导出需要 Python >= 3.10 与 Playwright。";

  if (pythonInfo.available && pythonInfo.meets310 && pythonInfo.playwrightInstalled) {
    pngExportReady = "native";
    pngExportAdvice = "当前默认 Python 与 Playwright 已就绪，可直接运行 export_png.py / export_pdf.py。";
  } else if (uvInfo.available) {
    pngExportReady = "via-uv";
    pngExportAdvice =
      "当前默认 Python 缺少 Playwright 或版本 < 3.10，导出 PNG/PDF 时建议使用: uv run --python 3.12 --with playwright python scripts/export_png.py <html_file> <out.png> 2";
  }

  return {
    platform: process.platform,
    python: pythonInfo,
    uv: uvInfo,
    pngExportReady,
    pngExportAdvice,
  };
}

export function runAllProbes() {
  const diagramDesign = probeSkill("diagram-design");
  const runtime = probeRuntime();
  return {
    skill: "leo-diagram-router",
    timestamp: new Date().toISOString(),
    engines: {
      "diagram-design": diagramDesign,
    },
    runtime,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const report = runAllProbes();

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
  }

  const dd = report.engines["diagram-design"];
  const rt = report.runtime;

  console.log("=== Leo Diagram Router 环境探测 ===");
  console.log(
    `[diagram-design] ${dd.installed ? `✅ 已安装 (v${dd.version || "unknown"}) -> ${dd.rootDir}` : "❌ 未安装 (可执行: npx skills add cathrynlavery/diagram-design -g)"}`
  );
  console.log(
    `[Python] ${rt.python.available ? `${rt.python.command} ${rt.python.version} (${rt.python.meets310 ? ">=3.10 OK" : "<3.10 受限"})` : "❌ 未检测到 Python"}`
  );
  console.log(`[Playwright (默认 Python)] ${rt.python.playwrightInstalled ? "✅ 已安装" : "⚠️ 未安装"}`);
  console.log(`[uv] ${rt.uv.available ? `✅ 已安装 (${rt.uv.version})` : "⚠️ 未安装"}`);
  console.log(`[PNG/PDF 导出状态] ${rt.pngExportReady} — ${rt.pngExportAdvice}`);
}
