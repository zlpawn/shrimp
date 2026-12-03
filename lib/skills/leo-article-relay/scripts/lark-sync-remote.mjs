#!/usr/bin/env node

/**
 * lark-sync-remote.mjs
 *
 * 本地调度桥接器：通过 leo-workspace-router 的 SSH 通道（runRemoteCommand）
 * 在远端主机（如公司电脑 macc）上触发 lark-sync-tree.mjs 执行增量同步。
 */

import { existsSync } from 'node:fs';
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

async function main() {
  const argv = process.argv.slice(2);
  let hostAlias = 'macc';
  let timeoutMs = 600000;
  const passthrough = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host') {
      hostAlias = argv[++i];
    } else if (a.startsWith('--host=')) {
      hostAlias = a.slice('--host='.length);
    } else if (a === '--timeout-ms') {
      timeoutMs = Number(argv[++i]) || 600000;
    } else if (a === '-h' || a === '--help') {
      console.log(`
Lark Sync Remote Trigger (远程触发公司电脑同步飞书目录树)

用法:
  node lark-sync-remote.mjs [--host <alias>] [--timeout-ms <ms>] [透传给 lark-sync-tree.mjs 的参数...]

示例:
  node lark-sync-remote.mjs --host macc --json
  node lark-sync-remote.mjs --host macc --dry-run --meta-only --no-jitter --force --json
  node lark-sync-remote.mjs --host macc --list-sources
  node lark-sync-remote.mjs --host macc --add-source --id yaoshixiang --name 钥匙箱 --url https://beike.feishu.cn/wiki/DYnXwi14DiOEL6kvCFhc0eaTn9f --folder 1ef7391b-8399-46bf-9271-f669a1e5feaa
`);
      process.exit(0);
    } else {
      passthrough.push(a);
    }
  }

  const runRemoteCommand = await loadRunRemoteCommand();
  const cmd = buildRemoteCommand(passthrough);
  const res = await runRemoteCommand(hostAlias, cmd, { timeoutMs });
  if (res.stdout) process.stdout.write(res.stdout + '\n');
  if (res.stderr) process.stderr.write(res.stderr + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ 远程执行失败: ${err.message}`);
    if (err.stdout) console.error(err.stdout);
    process.exit(err.code || 1);
  });
}
