#!/usr/bin/env node

/**
 * lark-sync-tree.mjs
 *
 * 多源飞书文档目录树增量同步引擎（防风控节流 + Craft 子目录映射 + 原地更新）
 *
 * 核心特性：
 * 1. 多源配置 (sync-config.json)：支持配置多组 (飞书父文档 URL, Craft 目标父文件夹 ID)。
 * 2. 两级增量检测：
 *    - 一级：wiki +node-get 核对 obj_edit_time / updated_at / title，未变更直接跳过正文与图片拉取；
 *    - 二级：正文 SHA-256 哈希核对，内容未变不写入 Craft。
 * 3. 素材 CDN 复用：缓存 mediaToken -> craftAssetUrl，文字微调不重复下载飞书图片与上传 Craft。
 * 4. 防风控保护：串行执行、随机启动抖动、节点间随机延时、单次检查/同步配额上限、冷却期游标轮询、429/鉴权异常熔断。
 * 5. Craft 目录映射与原地更新：自动创建多层子目录，并复用已有 docId 原地更新正文以保留链接。
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  SHRIMP_SKILL_DIR,
  buildTypedLarkUrl,
  checkPreflight,
  downloadMediaFiles,
  execCmd,
  extractJson,
  extractMediaTokens,
  fetchDocMarkdown,
  getCraftClient,
  inspectLarkDoc,
  parseLarkDocUrl,
  resolveDefaultOutputDir,
  sanitizeFilename,
  syncChunksToCraft,
  transformAndChunkMarkdown,
  updateCraftDocument,
  uploadMediaToCraft
} from './lark-to-craft.mjs';

export const DEFAULT_CONFIG_FILE = path.join(SHRIMP_SKILL_DIR, 'sync-config.json');
export const DEFAULT_STATE_FILE = path.join(SHRIMP_SKILL_DIR, 'sync-state.json');
export const DEFAULT_LOCK_FILE = path.join(SHRIMP_SKILL_DIR, 'sync.lock');

export const DEFAULT_SYNC_SETTINGS = {
  jitterMinMs: 15000,
  jitterMaxMs: 120000,
  nodeDelayMinMs: 2000,
  nodeDelayMaxMs: 5000,
  mediaDelayMinMs: 800,
  mediaDelayMaxMs: 1800,
  recheckCooldownHours: 12,
  maxChecksPerRun: 10,
  maxSyncsPerRun: 4,
  maxConsecutiveErrors: 3,
  weekdaysOnly: true
};

// ================= 基础工具函数 =================

export function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomBetween(minMs, maxMs, rng = Math.random) {
  const min = Math.max(0, Number(minMs) || 0);
  const max = Math.max(min, Number(maxMs) || min);
  if (max === min) return min;
  return Math.floor(min + rng() * (max - min + 1));
}

export function computeContentHash(title, content) {
  return crypto
    .createHash('sha256')
    .update(`${title || ''}\n${content || ''}`, 'utf-8')
    .digest('hex');
}

export function isWeekday(date = new Date()) {
  const day = date.getDay(); // 0=Sun, 6=Sat
  return day >= 1 && day <= 5;
}

export function classifyLarkError(message) {
  const text = String(message || '').toLowerCase();
  if (
    text.includes('429') ||
    text.includes('rate limit') ||
    text.includes('too many requests') ||
    text.includes('frequency') ||
    text.includes('limit exceed') ||
    text.includes('quota') ||
    text.includes('99991400') ||
    text.includes('频控')
  ) {
    return 'RATE_LIMIT';
  }
  if (
    text.includes('unauthorized') ||
    text.includes('auth login') ||
    text.includes('token expired') ||
    text.includes('invalid token') ||
    text.includes('99991663') ||
    text.includes('99991664') ||
    text.includes('99991668') ||
    text.includes('10003')
  ) {
    return 'AUTH_EXPIRED';
  }
  return 'TRANSIENT_ERROR';
}

export function makeNodeKey(sourceId, nodeToken) {
  return `${sourceId}:${nodeToken}`;
}

// ================= 配置与状态持久化 =================

export function loadSyncConfig(configPath = DEFAULT_CONFIG_FILE) {
  if (!existsSync(configPath)) {
    return {
      version: 1,
      defaults: { ...DEFAULT_SYNC_SETTINGS },
      sources: []
    };
  }
  const raw = readFileSync(configPath, 'utf-8');
  const parsed = JSON.parse(raw);
  return {
    version: parsed.version || 1,
    defaults: { ...DEFAULT_SYNC_SETTINGS, ...(parsed.defaults || {}) },
    sources: Array.isArray(parsed.sources) ? parsed.sources : []
  };
}

export function saveSyncConfig(config, configPath = DEFAULT_CONFIG_FILE) {
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 });
}

export function addOrUpdateSource(
  { id, name, larkUrl, craftParentFolderId, createRootSubfolder = true, enabled = true },
  configPath = DEFAULT_CONFIG_FILE
) {
  if (!id || !larkUrl || !craftParentFolderId) {
    throw new Error('id, larkUrl, and craftParentFolderId are required');
  }
  const cfg = loadSyncConfig(configPath);
  const idx = cfg.sources.findIndex((s) => s.id === id);
  const entry = {
    id,
    name: name || id,
    larkUrl: larkUrl.trim(),
    craftParentFolderId: craftParentFolderId.trim(),
    createRootSubfolder: Boolean(createRootSubfolder),
    enabled: Boolean(enabled),
    updatedAt: new Date().toISOString()
  };
  if (idx >= 0) {
    cfg.sources[idx] = { ...cfg.sources[idx], ...entry };
  } else {
    cfg.sources.push(entry);
  }
  saveSyncConfig(cfg, configPath);
  return entry;
}

export function removeSource(id, configPath = DEFAULT_CONFIG_FILE) {
  const cfg = loadSyncConfig(configPath);
  const before = cfg.sources.length;
  cfg.sources = cfg.sources.filter((s) => s.id !== id);
  if (cfg.sources.length !== before) {
    saveSyncConfig(cfg, configPath);
    return true;
  }
  return false;
}

export function loadSyncState(statePath = DEFAULT_STATE_FILE) {
  if (!existsSync(statePath)) {
    return { version: 1, updatedAt: null, nodes: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf-8'));
    return {
      version: parsed.version || 1,
      updatedAt: parsed.updatedAt || null,
      nodes: parsed.nodes && typeof parsed.nodes === 'object' ? parsed.nodes : {}
    };
  } catch {
    return { version: 1, updatedAt: null, nodes: {} };
  }
}

export function saveSyncState(state, statePath = DEFAULT_STATE_FILE) {
  mkdirSync(path.dirname(statePath), { recursive: true });
  state.updatedAt = new Date().toISOString();
  writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 });
}

// ================= 进程锁（防定时任务重入） =================

function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireLock(lockPath = DEFAULT_LOCK_FILE, staleMs = 2 * 3600 * 1000) {
  mkdirSync(path.dirname(lockPath), { recursive: true });
  if (existsSync(lockPath)) {
    try {
      const existing = JSON.parse(readFileSync(lockPath, 'utf-8'));
      const age = Date.now() - Number(existing.startedAtMs || 0);
      if (isPidAlive(existing.pid) && age < staleMs) {
        return { acquired: false, existing };
      }
    } catch {
      // 损坏的锁文件直接覆盖
    }
  }
  const payload = { pid: process.pid, startedAt: new Date().toISOString(), startedAtMs: Date.now() };
  writeFileSync(lockPath, JSON.stringify(payload, null, 2), 'utf-8');
  return { acquired: true, payload };
}

export function releaseLock(lockPath = DEFAULT_LOCK_FILE) {
  try {
    if (existsSync(lockPath)) unlinkSync(lockPath);
  } catch {}
}

// ================= Craft 目录树缓存与映射 =================

export function indexCraftFolders(items = [], parentId = null, map = new Map()) {
  for (const item of items) {
    if (!item || !item.id || !item.name) continue;
    const key = `${parentId || 'ROOT'}::${item.name}`;
    if (!map.has(key)) {
      map.set(key, item.id);
    }
    if (Array.isArray(item.folders) && item.folders.length > 0) {
      indexCraftFolders(item.folders, item.id, map);
    }
  }
  return map;
}

export async function ensureCraftFolder(name, parentFolderId, folderIndex, craftClient, dryRun = false) {
  const cleanName = (name || 'Untitled').trim() || 'Untitled';
  const cacheKey = `${parentFolderId || 'ROOT'}::${cleanName}`;
  if (folderIndex.has(cacheKey)) {
    return folderIndex.get(cacheKey);
  }

  if (dryRun) {
    const virtualId = `dryrun:${parentFolderId}:${cleanName}`;
    folderIndex.set(cacheKey, virtualId);
    return virtualId;
  }

  const res = await craftClient.createFolders([{ name: cleanName, parentFolderId }]);
  const created = res?.items?.[0] || (Array.isArray(res) ? res[0] : res);
  const folderId = created?.id;
  if (!folderId) {
    throw new Error(`创建 Craft 子目录失败 (${cleanName}): ${JSON.stringify(res)}`);
  }
  folderIndex.set(cacheKey, folderId);
  return folderId;
}

/**
 * 沿父链自顶向下解析节点在 Craft 中的目标文件夹 ID。
 * 若节点自身 hasChild === true（或根节点开启 createRootSubfolder），
 * 会为其创建一个同名 Craft 子文件夹，其正文也将放入该子文件夹中。
 */
export async function resolveNodeCraftFolder(nodeState, source, stateNodes, folderIndex, craftClient, dryRun = false) {
  const chain = [];
  let cursor = nodeState;
  const visited = new Set();

  while (cursor && !visited.has(cursor.nodeToken)) {
    visited.add(cursor.nodeToken);
    chain.unshift(cursor);
    if (!cursor.parentNodeToken || cursor.nodeToken === source.rootNodeToken) {
      break;
    }
    cursor = stateNodes[makeNodeKey(source.id, cursor.parentNodeToken)];
  }

  let currentParentFolderId = source.craftParentFolderId;

  for (let i = 0; i < chain.length; i++) {
    const item = chain[i];
    const isRoot = item.nodeToken === source.rootNodeToken;
    const needsSubfolder = isRoot ? Boolean(source.createRootSubfolder) : Boolean(item.hasChild);

    if (needsSubfolder) {
      if (item.ownCraftFolderId && !String(item.ownCraftFolderId).startsWith('dryrun:')) {
        currentParentFolderId = item.ownCraftFolderId;
        folderIndex.set(`${currentParentFolderId}::__self`, currentParentFolderId);
      } else {
        const folderName = isRoot && source.name ? source.name : item.title;
        const resolvedId = await ensureCraftFolder(
          folderName,
          currentParentFolderId,
          folderIndex,
          craftClient,
          dryRun
        );
        if (!dryRun) {
          item.ownCraftFolderId = resolvedId;
        }
        currentParentFolderId = resolvedId;
      }
    }
  }

  return currentParentFolderId;
}

// ================= 游标挑选与增量判定 =================

export function isCooldownElapsed(isoTimestamp, cooldownHours, nowMs = Date.now()) {
  if (!isoTimestamp) return true;
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed >= Math.max(0, cooldownHours) * 3600 * 1000;
}

export function selectDueNodes(stateNodes, enabledSourceIds, cooldownHours, force = false, nowMs = Date.now()) {
  const sourceSet = new Set(enabledSourceIds);
  const candidates = [];

  for (const node of Object.values(stateNodes)) {
    if (!node || !sourceSet.has(node.sourceId)) continue;
    if (node.status === 'unsupported_type' && !force) continue;
    if (!force && !isCooldownElapsed(node.lastCheckedAt, cooldownHours, nowMs)) {
      continue;
    }
    candidates.push(node);
  }

  // 优先级：从未检查过的节点优先，其次按 lastCheckedAt 从旧到新轮询，再按层级浅到深
  candidates.sort((a, b) => {
    const ta = a.lastCheckedAt ? Date.parse(a.lastCheckedAt) : 0;
    const tb = b.lastCheckedAt ? Date.parse(b.lastCheckedAt) : 0;
    if (ta !== tb) return ta - tb;
    return (a.depth || 0) - (b.depth || 0);
  });

  return candidates;
}

export function shouldSkipByMetadata(nodeState, meta, targetCraftFolderId) {
  if (!nodeState?.craftDocId) return false;
  if (!meta?.objEditTime) return false;
  return (
    String(nodeState.lastEditTime || '') === String(meta.objEditTime) &&
    (nodeState.title || '') === (meta.title || '') &&
    (nodeState.craftFolderId || '') === (targetCraftFolderId || '')
  );
}

export function shouldSkipByContentHash(nodeState, contentHash, title, targetCraftFolderId) {
  if (!nodeState?.craftDocId) return false;
  return (
    (nodeState.contentHash || '') === (contentHash || '') &&
    (nodeState.title || '') === (title || '') &&
    (nodeState.craftFolderId || '') === (targetCraftFolderId || '')
  );
}

// ================= 飞书节点子列表查询（独立导出以便测试注入） =================

export async function listWikiChildNodes(spaceId, parentNodeToken) {
  const listRes = await execCmd(
    `lark-cli wiki +node-list --space-id "${spaceId}" --parent-node-token "${parentNodeToken}" --page-all --json`
  );
  if (!listRes.ok) {
    throw new Error(listRes.stderr || listRes.stdout || listRes.error?.message || 'wiki +node-list failed');
  }
  const listJson = extractJson(listRes.stdout);
  if (listJson && listJson.ok === false) {
    throw new Error(listJson.error?.message || JSON.stringify(listJson.error));
  }
  const items = listJson?.data?.nodes || listJson?.data?.items || listJson?.nodes || listJson?.items || [];
  return items.map((item) => ({
    title: item.title || 'Untitled Wiki',
    nodeToken: item.node_token,
    objToken: item.obj_token,
    objType: item.obj_type || 'docx',
    parentNodeToken: item.parent_node_token || parentNodeToken,
    spaceId: item.space_id || spaceId,
    hasChild: Boolean(item.has_child)
  }));
}

// ================= 核心调度主流程 =================

export async function runSyncTree(options = {}, deps = {}) {
  const {
    configPath = DEFAULT_CONFIG_FILE,
    statePath = DEFAULT_STATE_FILE,
    lockPath = DEFAULT_LOCK_FILE,
    outputDir = resolveDefaultOutputDir(),
    sourceFilter = null,
    dryRun = false,
    metaOnly = false,
    noJitter = false,
    force = false,
    maxChecksOverride = null,
    maxSyncsOverride = null,
    nowFn = () => new Date(),
    rng = Math.random
  } = options;

  const {
    preflightFn = checkPreflight,
    inspectDocFn = inspectLarkDoc,
    listChildrenFn = listWikiChildNodes,
    fetchDocFn = fetchDocMarkdown,
    downloadMediaFn = downloadMediaFiles,
    uploadMediaFn = uploadMediaToCraft,
    syncNewDocFn = syncChunksToCraft,
    updateDocFn = updateCraftDocument,
    getCraftClientFn = getCraftClient,
    sleepFn = sleep
  } = deps;

  const config = loadSyncConfig(configPath);
  const settings = { ...DEFAULT_SYNC_SETTINGS, ...(config.defaults || {}) };
  const maxChecks = maxChecksOverride !== null ? Number(maxChecksOverride) : settings.maxChecksPerRun;
  const maxSyncs = maxSyncsOverride !== null ? Number(maxSyncsOverride) : settings.maxSyncsPerRun;

  const now = nowFn();
  if (settings.weekdaysOnly && !force && !isWeekday(now)) {
    return { ok: true, skipped: 'WEEKEND', message: '配置为仅工作日运行，周末跳过。' };
  }

  const enabledSources = config.sources.filter(
    (s) => s.enabled !== false && (!sourceFilter || s.id === sourceFilter)
  );
  if (enabledSources.length === 0) {
    return { ok: true, skipped: 'NO_SOURCES', message: '未配置或未启用任何同步源。' };
  }

  const lockRes = acquireLock(lockPath);
  if (!lockRes.acquired) {
    return {
      ok: true,
      skipped: 'LOCKED',
      message: `已有同步进程正在运行 (PID ${lockRes.existing?.pid})，本次跳过。`
    };
  }

  const summary = {
    ok: true,
    dryRun,
    startedAt: now.toISOString(),
    finishedAt: null,
    checksUsed: 0,
    syncsUsed: 0,
    created: [],
    updated: [],
    skippedUnchanged: 0,
    skippedHashMatch: 0,
    skippedUnsupported: [],
    pendingDryRunChanges: [],
    errors: [],
    abortedReason: null
  };

  const state = loadSyncState(statePath);

  try {
    // 1. 认证前置探测（只读）
    const preflight = await preflightFn();
    if (!preflight.cliInstalled || !preflight.authOk) {
      summary.ok = false;
      summary.abortedReason = 'PREFLIGHT_FAILED';
      summary.errors.push(
        ...(preflight.issues || []).map((i) => `${i.message} ${i.guide || ''}`.trim())
      );
      return summary;
    }

    // 2. 启动随机抖动，避免整点集中请求
    if (!noJitter && !dryRun && settings.jitterMaxMs > 0) {
      const waitMs = randomBetween(settings.jitterMinMs, settings.jitterMaxMs, rng);
      if (waitMs > 0) {
        console.log(`⏳ 防风控随机错峰等待 ${Math.round(waitMs / 1000)} 秒...`);
        await sleepFn(waitMs);
      }
    }

    // 3. 初始化 Craft 客户端与文件夹索引
    let craftClient = null;
    const folderIndex = new Map();
    if (!metaOnly) {
      try {
        craftClient = await getCraftClientFn();
        const folderRes = await craftClient.listFolders();
        indexCraftFolders(folderRes?.items || [], null, folderIndex);
      } catch (err) {
        if (!dryRun) {
          throw err;
        }
        console.warn(`⚠️ [Dry Run] 获取 Craft 目录索引失败（跳过目录检查）: ${err.message}`);
      }
    }

    let consecutiveErrors = 0;

    // Helper: 将子节点注册进 state.nodes
    const registerChildNodes = (source, parentNode, children) => {
      const depth = (parentNode.depth || 0) + 1;
      for (const child of children) {
        if (!child?.nodeToken) continue;
        const cKey = makeNodeKey(source.id, child.nodeToken);
        const prev = state.nodes[cKey] || {};
        state.nodes[cKey] = {
          ...prev,
          sourceId: source.id,
          nodeToken: child.nodeToken,
          objToken: child.objToken || prev.objToken || '',
          objType: child.objType || prev.objType || 'docx',
          parentNodeToken: child.parentNodeToken || parentNode.nodeToken,
          spaceId: child.spaceId || parentNode.spaceId || source.spaceId,
          origin: source.origin || prev.origin || 'https://feishu.cn',
          title: child.title || prev.title || 'Untitled Wiki',
          hasChild: Boolean(child.hasChild),
          depth
        };
      }
    };

    // 4. 确保每个源的根节点已入库，并按冷却时间增量刷新子目录列表
    for (const source of enabledSources) {
      const parsed = parseLarkDocUrl(source.larkUrl);
      source.origin = parsed.origin;
      if (!source.rootNodeToken) {
        source.rootNodeToken = parsed.token;
      }

      const rootKey = makeNodeKey(source.id, source.rootNodeToken);
      if (!state.nodes[rootKey]) {
        if (summary.checksUsed >= maxChecks) break;
        const rootMeta = await inspectDocFn(source.larkUrl, { includeChildren: true });
        summary.checksUsed++;
        if (!rootMeta.ok) {
          const kind = classifyLarkError(rootMeta.error);
          summary.errors.push(`[${source.id}] 根节点探测失败: ${rootMeta.error}`);
          if (kind === 'RATE_LIMIT' || kind === 'AUTH_EXPIRED') {
            summary.ok = false;
            summary.abortedReason = kind;
            return summary;
          }
          continue;
        }
        source.spaceId = rootMeta.spaceId;
        const rootNode = {
          sourceId: source.id,
          nodeToken: rootMeta.token,
          objToken: rootMeta.objToken,
          objType: rootMeta.objType || 'docx',
          parentNodeToken: '',
          spaceId: rootMeta.spaceId,
          origin: parsed.origin,
          title: rootMeta.title,
          hasChild: Boolean(rootMeta.isParent),
          depth: 0,
          lastTreeScanAt: new Date().toISOString()
        };
        state.nodes[rootKey] = rootNode;
        if (Array.isArray(rootMeta.children)) {
          registerChildNodes(source, rootNode, rootMeta.children);
        }
        saveSyncState(state, statePath);
      }

      // 增量刷新该源下到期需要扫子节点的父目录（限制在 maxChecks 预算内）
      const folderCandidates = Object.values(state.nodes)
        .filter(
          (n) =>
            n.sourceId === source.id &&
            n.hasChild &&
            n.spaceId &&
            (force || isCooldownElapsed(n.lastTreeScanAt, settings.recheckCooldownHours, Date.now()))
        )
        .sort((a, b) => {
          const ta = a.lastTreeScanAt ? Date.parse(a.lastTreeScanAt) : 0;
          const tb = b.lastTreeScanAt ? Date.parse(b.lastTreeScanAt) : 0;
          return ta - tb;
        });

      for (const folderNode of folderCandidates) {
        if (summary.checksUsed >= maxChecks) break;
        await sleepFn(randomBetween(settings.nodeDelayMinMs, settings.nodeDelayMaxMs, rng));
        try {
          const children = await listChildrenFn(folderNode.spaceId, folderNode.nodeToken);
          summary.checksUsed++;
          folderNode.lastTreeScanAt = new Date().toISOString();
          registerChildNodes(source, folderNode, children);
          saveSyncState(state, statePath);
          consecutiveErrors = 0;
        } catch (err) {
          summary.checksUsed++;
          const kind = classifyLarkError(err.message);
          summary.errors.push(`[${folderNode.title}] 列举子目录失败: ${err.message}`);
          if (kind === 'RATE_LIMIT' || kind === 'AUTH_EXPIRED') {
            summary.ok = false;
            summary.abortedReason = kind;
            return summary;
          }
          consecutiveErrors++;
          if (consecutiveErrors >= settings.maxConsecutiveErrors) {
            summary.ok = false;
            summary.abortedReason = 'CONSECUTIVE_ERRORS';
            return summary;
          }
        }
      }
    }

    // 5. 挑选最久未检查的节点逐个核对与增量同步
    const sourceMap = new Map(enabledSources.map((s) => [s.id, s]));
    const dueNodes = selectDueNodes(
      state.nodes,
      enabledSources.map((s) => s.id),
      settings.recheckCooldownHours,
      force,
      Date.now()
    );

    for (const node of dueNodes) {
      if (summary.checksUsed >= maxChecks || summary.syncsUsed >= maxSyncs) {
        break;
      }

      const source = sourceMap.get(node.sourceId);
      if (!source) continue;

      await sleepFn(randomBetween(settings.nodeDelayMinMs, settings.nodeDelayMaxMs, rng));

      const typedWikiUrl = buildTypedLarkUrl(node.nodeToken, 'wiki', node.origin || source.origin || 'https://feishu.cn');

      try {
        // 一级检查：仅查节点元数据 (obj_edit_time / title)
        const meta = await inspectDocFn(typedWikiUrl, { includeChildren: false });
        summary.checksUsed++;

        if (!meta.ok) {
          throw new Error(meta.error || 'inspectLarkDoc failed');
        }

        node.title = meta.title || node.title;
        node.objToken = meta.objToken || node.objToken;
        node.objType = meta.objType || node.objType || 'docx';
        node.hasChild = Boolean(meta.isParent);
        if (meta.spaceId) node.spaceId = meta.spaceId;

        if (node.objType !== 'docx') {
          node.status = 'unsupported_type';
          node.lastCheckedAt = new Date().toISOString();
          summary.skippedUnsupported.push({ title: node.title, objType: node.objType, nodeToken: node.nodeToken });
          saveSyncState(state, statePath);
          consecutiveErrors = 0;
          continue;
        }

        const targetCraftFolderId = metaOnly
          ? source.craftParentFolderId
          : await resolveNodeCraftFolder(node, source, state.nodes, folderIndex, craftClient, dryRun);

        if (shouldSkipByMetadata(node, meta, targetCraftFolderId)) {
          node.lastCheckedAt = new Date().toISOString();
          summary.skippedUnchanged++;
          saveSyncState(state, statePath);
          consecutiveErrors = 0;
          continue;
        }

        // 二级检查：元数据变化或首次同步，拉取 Markdown 正文做 SHA-256 校验
        if (metaOnly && dryRun) {
          summary.pendingDryRunChanges.push({
            sourceId: source.id,
            title: node.title,
            nodeToken: node.nodeToken,
            reason: node.craftDocId ? 'METADATA_CHANGED' : 'NEW_DOCUMENT',
            targetCraftFolderId
          });
          consecutiveErrors = 0;
          continue;
        }

        await sleepFn(randomBetween(settings.nodeDelayMinMs, settings.nodeDelayMaxMs, rng));
        const fetchTarget = node.objToken
          ? buildTypedLarkUrl(node.objToken, 'docx', node.origin || source.origin || 'https://feishu.cn')
          : typedWikiUrl;

        const { title: fetchedTitle, content } = await fetchDocFn(fetchTarget);
        const effectiveTitle = node.title || fetchedTitle;
        const contentHash = computeContentHash(effectiveTitle, content);

        if (shouldSkipByContentHash(node, contentHash, effectiveTitle, targetCraftFolderId)) {
          node.lastEditTime = meta.objEditTime || node.lastEditTime;
          node.updatedAt = meta.updatedAt || node.updatedAt;
          node.lastCheckedAt = new Date().toISOString();
          summary.skippedHashMatch++;
          saveSyncState(state, statePath);
          consecutiveErrors = 0;
          continue;
        }

        if (dryRun) {
          summary.pendingDryRunChanges.push({
            sourceId: source.id,
            title: effectiveTitle,
            nodeToken: node.nodeToken,
            reason: node.craftDocId ? 'CONTENT_CHANGED' : 'NEW_DOCUMENT',
            targetCraftFolderId
          });
          consecutiveErrors = 0;
          continue;
        }

        // 提取并按缓存增量下载图片
        const mediaItems = extractMediaTokens(content);
        const cachedMediaAssets = node.mediaAssets && typeof node.mediaAssets === 'object' ? node.mediaAssets : {};
        const missingMediaItems = mediaItems.filter((item) => !cachedMediaAssets[item.token]);

        const docArchiveDir = path.join(
          outputDir,
          sanitizeFilename(source.id),
          sanitizeFilename(`${effectiveTitle}_${node.nodeToken.slice(-6)}`)
        );
        const mediaDir = path.join(docArchiveDir, 'images');

        let newlyDownloaded = new Map();
        if (missingMediaItems.length > 0) {
          await sleepFn(randomBetween(settings.mediaDelayMinMs, settings.mediaDelayMaxMs, rng));
          newlyDownloaded = await downloadMediaFn(missingMediaItems, mediaDir);
        }

        // 将缓存媒体与新下载媒体合并后调用 uploadMediaFn（已缓存的不重复上传）
        const combinedMediaMap = new Map(newlyDownloaded);
        for (const item of mediaItems) {
          if (cachedMediaAssets[item.token] && !combinedMediaMap.has(item.token)) {
            combinedMediaMap.set(item.token, cachedMediaAssets[item.token]);
          }
        }

        const assetUrlMap = await uploadMediaFn(combinedMediaMap, craftClient, cachedMediaAssets);
        const mergedAssets = { ...cachedMediaAssets };
        for (const [k, v] of assetUrlMap.entries()) {
          mergedAssets[k] = v;
        }

        const chunks = transformAndChunkMarkdown(content, assetUrlMap);
        if (chunks.length === 0) {
          // 空目录占位文档：如果父节点没有正文且已有子节点，仍允许建空壳或只记录说明
          chunks.push(`> 飞书目录节点：${effectiveTitle}`);
        }

        // 写本地离线归档
        await fs.mkdir(docArchiveDir, { recursive: true });
        await fs.writeFile(path.join(docArchiveDir, 'raw.md'), content, 'utf-8');
        await fs.writeFile(path.join(docArchiveDir, 'index.md'), `# ${effectiveTitle}\n\n${chunks.join('\n\n')}`, 'utf-8');

        // 写入或原地更新 Craft
        let syncResult;
        let actionType = 'created';
        if (node.craftDocId) {
          if (node.craftFolderId && node.craftFolderId !== targetCraftFolderId && targetCraftFolderId) {
            await craftClient.moveDocuments([node.craftDocId], { folderId: targetCraftFolderId });
          }
          const upd = await updateDocFn(node.craftDocId, effectiveTitle, chunks, craftClient);
          if (upd?.notFound) {
            syncResult = await syncNewDocFn(effectiveTitle, chunks, craftClient, targetCraftFolderId);
            actionType = 'created';
          } else {
            syncResult = { docId: node.craftDocId, title: effectiveTitle, appUrl: node.craftUrl || '' };
            actionType = 'updated';
          }
        } else {
          syncResult = await syncNewDocFn(effectiveTitle, chunks, craftClient, targetCraftFolderId);
          actionType = 'created';
        }

        node.craftDocId = syncResult.docId;
        node.craftFolderId = targetCraftFolderId;
        if (syncResult.appUrl) node.craftUrl = syncResult.appUrl;
        node.lastEditTime = meta.objEditTime || null;
        node.updatedAt = meta.updatedAt || null;
        node.contentHash = contentHash;
        node.mediaAssets = mergedAssets;
        node.status = 'synced';
        node.lastCheckedAt = new Date().toISOString();
        node.lastSyncedAt = node.lastCheckedAt;

        summary.syncsUsed++;
        if (actionType === 'created') {
          summary.created.push({ title: effectiveTitle, docId: syncResult.docId, nodeToken: node.nodeToken });
        } else {
          summary.updated.push({ title: effectiveTitle, docId: syncResult.docId, nodeToken: node.nodeToken });
        }

        saveSyncState(state, statePath);
        consecutiveErrors = 0;
      } catch (err) {
        const msg = err?.message || String(err);
        const kind = classifyLarkError(msg);
        summary.errors.push(`[${node.title || node.nodeToken}] ${msg}`);
        saveSyncState(state, statePath);

        if (kind === 'RATE_LIMIT' || kind === 'AUTH_EXPIRED') {
          summary.ok = false;
          summary.abortedReason = kind;
          return summary;
        }
        consecutiveErrors++;
        if (consecutiveErrors >= settings.maxConsecutiveErrors) {
          summary.ok = false;
          summary.abortedReason = 'CONSECUTIVE_ERRORS';
          return summary;
        }
      }
    }

    summary.finishedAt = new Date().toISOString();
    summary.totalTrackedNodes = Object.keys(state.nodes).length;
    return summary;
  } finally {
    summary.finishedAt = summary.finishedAt || new Date().toISOString();
    saveSyncState(state, statePath);
    releaseLock(lockPath);
  }
}

// ================= CLI 入口 =================

function parseCliArgs(argv) {
  const opts = {
    mode: 'sync',
    configPath: DEFAULT_CONFIG_FILE,
    statePath: DEFAULT_STATE_FILE,
    dryRun: false,
    metaOnly: false,
    noJitter: false,
    force: false,
    json: false,
    sourceFilter: null,
    maxChecks: null,
    maxSyncs: null,
    addSource: {}
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--add-source') {
      opts.mode = 'add-source';
    } else if (a === '--list-sources') {
      opts.mode = 'list-sources';
    } else if (a === '--remove-source') {
      opts.mode = 'remove-source';
      opts.removeId = argv[++i];
    } else if (a === '--config') {
      opts.configPath = argv[++i];
    } else if (a === '--state') {
      opts.statePath = argv[++i];
    } else if (a === '--id') {
      opts.addSource.id = argv[++i];
    } else if (a === '--name') {
      opts.addSource.name = argv[++i];
    } else if (a === '--url') {
      opts.addSource.larkUrl = argv[++i];
    } else if (a === '--folder') {
      opts.addSource.craftParentFolderId = argv[++i];
    } else if (a === '--no-root-subfolder') {
      opts.addSource.createRootSubfolder = false;
    } else if (a === '--source') {
      opts.sourceFilter = argv[++i];
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--meta-only') {
      opts.metaOnly = true;
    } else if (a === '--no-jitter') {
      opts.noJitter = true;
    } else if (a === '--force') {
      opts.force = true;
    } else if (a === '--max-checks') {
      opts.maxChecks = Number(argv[++i]);
    } else if (a === '--max-syncs') {
      opts.maxSyncs = Number(argv[++i]);
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '-h' || a === '--help') {
      console.log(`
Lark Sync Tree (多源飞书目录树增量同步器)

用法:
  node lark-sync-tree.mjs [选项]
  node lark-sync-tree.mjs --add-source --id <id> --url <larkUrl> --folder <craftFolderId> [--name <name>]
  node lark-sync-tree.mjs --list-sources
  node lark-sync-tree.mjs --remove-source <id>

同步选项:
  --source <id>         仅同步指定 source id
  --dry-run             试跑模式（不写入 Craft）
  --meta-only           配合 --dry-run，仅探测目录树和元数据变更
  --no-jitter           跳过启动随机延时
  --force               忽略冷却期和周末限制（仍跳过内容未变文档）
  --max-checks <n>      覆盖单次最多探测节点数
  --max-syncs <n>       覆盖单次最多写入 Craft 文档数
  --config <path>       指定 sync-config.json 路径
  --state <path>        指定 sync-state.json 路径
  --json                输出纯 JSON 摘要
`);
      process.exit(0);
    }
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  if (opts.mode === 'add-source') {
    const saved = addOrUpdateSource(
      {
        id: opts.addSource.id,
        name: opts.addSource.name,
        larkUrl: opts.addSource.larkUrl,
        craftParentFolderId: opts.addSource.craftParentFolderId,
        createRootSubfolder: opts.addSource.createRootSubfolder !== false
      },
      opts.configPath
    );
    console.log(JSON.stringify({ ok: true, source: saved }, null, 2));
    return;
  }

  if (opts.mode === 'list-sources') {
    const cfg = loadSyncConfig(opts.configPath);
    console.log(JSON.stringify(cfg, null, 2));
    return;
  }

  if (opts.mode === 'remove-source') {
    const removed = removeSource(opts.removeId, opts.configPath);
    console.log(JSON.stringify({ ok: removed, id: opts.removeId }, null, 2));
    return;
  }

  const summary = await runSyncTree({
    configPath: opts.configPath,
    statePath: opts.statePath,
    sourceFilter: opts.sourceFilter,
    dryRun: opts.dryRun,
    metaOnly: opts.metaOnly,
    noJitter: opts.noJitter,
    force: opts.force,
    maxChecksOverride: opts.maxChecks,
    maxSyncsOverride: opts.maxSyncs
  });

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('\n📊 飞书目录树增量同步摘要:');
    console.log(JSON.stringify(summary, null, 2));
  }

  if (!summary.ok) {
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ 执行失败: ${err.message}`);
    process.exit(1);
  });
}
