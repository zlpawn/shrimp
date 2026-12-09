#!/usr/bin/env node

/**
 * lark-sync-remote.mjs
 *
 * 本地调度桥接器：通过 leo-workspace-router 的 SSH 通道（runRemoteCommand）
 * 在远端主机（如公司电脑 macc）上触发 lark-sync-tree.mjs 执行增量同步。
 *
 * 防风控增强：
 * - 支持 `--local-jitter <min>-<max>`（单位分钟，如 `10-60`）：
 *   1. 先通过 `--check-due` 秒级探测远端是否有到期同步源（0 飞书 API 请求）；
 *   2. 若全部在冷却期或周末，立即跳过返回，不浪费等待时间；
 *   3. 若有到期源，先在本地随机休眠 10~60 分钟，再连远端立即执行（避免 SSH 长连接空闲断连）。
 */

import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function loadRunRemoteCommand() {
  const candidates = [
    path.resolve(__dirname, '../../leo-workspace-router/scripts/core/remote-exec.mjs'),
    path.join(os.homedir(), '.agents', 'skills', 'leo-workspace-router', 'scripts', 'core', 'remote-exec.mjs'),
    path.join(os.homedir(), '.gemini', 'config', 'skills', 'leo-workspace-router', 'scripts', 'core', 'remote-exec.mjs'),
    path.join(os.homedir(), '.shrimp', 'skills', 'leo-workspace-router', 'scripts', 'core', 'remote-exec.mjs')
  ];

  for (const p of candidates) {
    if (existsSync(p)) {
      const mod = await import(`file://${p}`);
      if (typeof mod?.runRemoteCommand === 'function') {
        return mod.runRemoteCommand;
      }
    }
  }

  throw new Error('未找到 leo-workspace-router 的 remote-exec.mjs，请确认已安装 leo-workspace-router。');
}

function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

export function buildRemoteCommand(passthroughArgs = []) {
  const quotedArgs = passthroughArgs.map(shellQuote).join(' ');
  return [
    'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"',
    'if [ -d "$HOME/.nvm/versions/node" ]; then',
    '  NVM_BIN=$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | tail -n 1)',
    '  [ -n "$NVM_BIN" ] && export PATH="$NVM_BIN:$PATH"',
    'fi',
    'SCRIPT=""',
    'for c in "$HOME/.agents/skills/leo-article-relay/scripts/lark-sync-tree.mjs" "$HOME/.gemini/config/skills/leo-article-relay/scripts/lark-sync-tree.mjs" "$HOME/.shrimp/skills/leo-article-relay/scripts/lark-sync-tree.mjs"; do',
    '  if [ -f "$c" ]; then SCRIPT="$c"; break; fi',
    'done',
    'if [ -z "$SCRIPT" ]; then echo "ERROR: lark-sync-tree.mjs not found on remote host"; exit 2; fi',
    `node "$SCRIPT" ${quotedArgs}`
  ].join('\n');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJitterRangeMinutes(spec) {
  const m = String(spec || '').trim().match(/^(\d+(?:\.\d+)?)\s*[-~:]\s*(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const min = Math.max(0, Number(m[1]));
  const max = Math.max(min, Number(m[2]));
  return { minMin: min, maxMin: max };
}

function extractFirstJson(text) {
  if (!text) return null;
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first === -1 || last <= first) return null;
  try {
    return JSON.parse(text.slice(first, last + 1));
  } catch {
    return null;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  let hostAlias = 'macc';
  let timeoutMs = 1200000;
  let localJitter = null; // { minMin, maxMin }
  let noJitter = false;
  let dryRun = false;
  let force = false;
  let sourceFilter = null;
  const passthrough = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host') {
      hostAlias = argv[++i];
    } else if (a.startsWith('--host=')) {
      hostAlias = a.slice('--host='.length);
    } else if (a === '--timeout-ms') {
      timeoutMs = Number(argv[++i]) || 1200000;
    } else if (a === '--local-jitter') {
      localJitter = parseJitterRangeMinutes(argv[++i]);
    } else if (a.startsWith('--local-jitter=')) {
      localJitter = parseJitterRangeMinutes(a.slice('--local-jitter='.length));
    } else if (a === '-h' || a === '--help') {
      console.log(`
Lark Sync Remote Trigger (远程触发公司电脑同步飞书源)

用法:
  node lark-sync-remote.mjs [--host <alias>] [--local-jitter <min>-<max>] [--timeout-ms <ms>] [透传给 lark-sync-tree.mjs 的参数...]

选项:
  --host <alias>              远端主机别名（默认 macc）
  --local-jitter <min>-<max>  本地随机等待分钟数区间（如 10-60），在远端冷却校验通过后等待
  --timeout-ms <ms>           远端单次执行超时（默认 1200000ms）

示例:
  node lark-sync-remote.mjs --host macc --local-jitter 10-60 --json
  node lark-sync-remote.mjs --host macc --dry-run --meta-only --no-jitter --force --json
  node lark-sync-remote.mjs --host macc --list-sources
`);
      process.exit(0);
    } else {
      if (a === '--no-jitter') noJitter = true;
      if (a === '--dry-run') dryRun = true;
      if (a === '--force') force = true;
      if (a === '--source' && argv[i + 1]) sourceFilter = argv[i + 1];
      passthrough.push(a);
    }
  }

  const runRemoteCommand = await loadRunRemoteCommand();

  if (localJitter && !noJitter && !dryRun) {
    // 先 0 API 请求探测远端是否有到期源
    const checkArgs = ['--check-due', '--json'];
    if (force) checkArgs.push('--force');
    if (sourceFilter) checkArgs.push('--source', sourceFilter);

    const checkRes = await runRemoteCommand(hostAlias, buildRemoteCommand(checkArgs), { timeoutMs: 60000 });
    const dueInfo = extractFirstJson(checkRes.stdout);
    if (dueInfo && dueInfo.dueCount === 0) {
      const skipPayload = {
        ok: true,
        skipped: dueInfo.reason || 'COOLDOWN',
        skippedSources: dueInfo.skippedSources || [],
        message: dueInfo.reason === 'WEEKEND'
          ? '配置为仅工作日运行，周末跳过。'
          : '所有同步源均处于冷却期内，本次 0 请求跳过。'
      };
      console.log(JSON.stringify(skipPayload, null, 2));
      return;
    }

    const minMs = Math.round(localJitter.minMin * 60 * 1000);
    const maxMs = Math.round(localJitter.maxMin * 60 * 1000);
    const waitMs = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
    if (waitMs > 0) {
      console.error(`⏳ 防风控本地随机错峰等待 ${Math.round(waitMs / 60000)} 分钟 (${Math.round(waitMs / 1000)} 秒)...`);
      await sleep(waitMs);
    }

    // 本地已等待完成，远端无需再重复 jitter
    passthrough.push('--no-jitter');
  }

  const cmd = buildRemoteCommand(passthrough);
  const res = await runRemoteCommand(hostAlias, cmd, { timeoutMs });
  if (res.stdout) process.stdout.write(res.stdout + '\n');
  if (res.stderr) process.stderr.write(res.stderr + '\n');
}

const isEntrypoint = (() => {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`❌ 远程执行失败: ${err.message}`);
    if (err.stdout) console.error(err.stdout);
    process.exit(err.code || 1);
  });
}
