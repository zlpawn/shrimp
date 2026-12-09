#!/usr/bin/env node

/**
 * lark-sync-tree.mjs
 *
 * 多源飞书文档增量同步引擎（插件化 Adapter + 声明式规则 + 防风控节流 + Craft 原地更新）
 *
 * 核心特性：
 * 1. 多源可扩展架构 (sync-config.json)：
 *    - 支持 `wiki_tree`（Wiki 目录树）与 `sheet_rows`（飞书表格声明式筛选）等多种 Adapter；
 *    - 按源独立配置 `minIntervalHours`（如 36h）、`weekdaysOnly`、`maxSyncsPerRun` 等策略。
 * 2. 两级增量检测 + 批量元数据探测：
 *    - `sheet_rows` 通过 `drive metas batch_query` 一次最多探测 40 篇文档的修改时间；
 *    - `wiki_tree` 通过 `wiki +node-get` 核对 `obj_edit_time`；
 *    - 二级正文 SHA-256 哈希核对，内容未变不写入 Craft。
 * 3. 方式 A 无损首绑 (seedExistingByTitle)：
 *    - 对目标 Craft 文件夹中已存在的同名文档，首次仅绑定 `craftDocId` 与基准哈希，不修改现有排版；
 *    - 后续仅在飞书原文变化时才原地更新。
 * 4. 防风控保护：串行执行、随机启动抖动、节点间随机延时、单次配额上限、冷却门控、429/鉴权熔断。
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, unlinkSync } from 'node:fs';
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

import { getCustomAdapter, listRegisteredSourceTypes, resolveAdapterType } from './adapters/registry.mjs';
import {
  indexCraftFolders,
  isCooldownElapsed,
  listWikiChildNodes,
  makeNodeKey,
  resolveNodeCraftFolder,
  scanWikiSourceTree,
  selectDueNodes
} from './adapters/wiki-tree.mjs';
import {
  batchQueryDocMetas,
  compactTitleForMatch,
  fetchSheetArticles,
  normalizeTitleForMatch
} from './adapters/sheet-rows.mjs';

export {
  indexCraftFolders,
  isCooldownElapsed,
  listWikiChildNodes,
  makeNodeKey,
  resolveNodeCraftFolder,
  selectDueNodes
};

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
  minIntervalHours: 0,
  maxChecksPerRun: 15,
  maxSyncsPerRun: 4,
  maxSeedsPerRun: 12,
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
  entryInput,
  configPath = DEFAULT_CONFIG_FILE
) {
  const {
    id,
    type,
    name,
    larkUrl,
    craftParentFolderId,
    createRootSubfolder = true,
    enabled = true,
    ...rest
  } = entryInput || {};

  if (!id || !craftParentFolderId || (!larkUrl && !rest.spreadsheetToken)) {
    throw new Error('id, craftParentFolderId, and larkUrl (or spreadsheetToken) are required');
  }
  const cfg = loadSyncConfig(configPath);
  const idx = cfg.sources.findIndex((s) => s.id === id);
  const entry = {
    id,
    ...(type ? { type } : {}),
    name: name || id,
    ...(larkUrl ? { larkUrl: larkUrl.trim() } : {}),
    craftParentFolderId: craftParentFolderId.trim(),
    createRootSubfolder: Boolean(createRootSubfolder),
    enabled: Boolean(enabled),
    ...rest,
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
    return { version: 1, updatedAt: null, sources: {}, nodes: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf-8'));
    return {
      version: parsed.version || 1,
      updatedAt: parsed.updatedAt || null,
      sources: parsed.sources && typeof parsed.sources === 'object' ? parsed.sources : {},
      nodes: parsed.nodes && typeof parsed.nodes === 'object' ? parsed.nodes : {}
    };
  } catch {
    return { version: 1, updatedAt: null, sources: {}, nodes: {} };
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

// ================= 增量判定与 Craft 标题首绑 =================

export function shouldSkipByMetadata(nodeState, meta, targetCraftFolderId) {
  if (!nodeState?.craftDocId) return false;
  if (!meta?.objEditTime) return false;
  const recordedTitle = nodeState.metaTitle !== undefined ? nodeState.metaTitle : (nodeState.title || '');
  return (
    String(nodeState.lastEditTime || '') === String(meta.objEditTime) &&
    recordedTitle === (meta.title || '') &&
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

export function buildCraftDocTitleIndex(docs = []) {
  const exactMap = new Map();
  const normMap = new Map();
  const compactMap = new Map();
  for (const doc of docs) {
    if (!doc?.id) continue;
    const rawTitle = String(doc.title || '').trim();
    if (!rawTitle) continue;
    if (!exactMap.has(rawTitle)) {
      exactMap.set(rawTitle, doc);
    }
    const norm = normalizeTitleForMatch(rawTitle);
    if (norm && !normMap.has(norm)) {
      normMap.set(norm, doc);
    }
    const compact = compactTitleForMatch(rawTitle);
    if (compact && !compactMap.has(compact)) {
      compactMap.set(compact, doc);
    }
  }
  return { exactMap, normMap, compactMap };
}

export function findMatchingCraftDoc(titleIndex, candidateTitles = []) {
  if (!titleIndex) return null;
  for (const t of candidateTitles) {
    const clean = String(t || '').trim();
    if (!clean) continue;
    if (titleIndex.exactMap.has(clean)) {
      return { doc: titleIndex.exactMap.get(clean), matchMode: 'exact' };
    }
  }
  for (const t of candidateTitles) {
    const norm = normalizeTitleForMatch(t);
    if (!norm) continue;
    if (titleIndex.normMap.has(norm)) {
      return { doc: titleIndex.normMap.get(norm), matchMode: 'normalized' };
    }
  }
  for (const t of candidateTitles) {
    const compact = compactTitleForMatch(t);
    if (!compact) continue;
    if (titleIndex.compactMap?.has(compact)) {
      return { doc: titleIndex.compactMap.get(compact), matchMode: 'compact' };
    }
  }
  return null;
}

// ================= 按源频率/工作日门控（零网络开销） =================

export function checkSourcesSchedule(config, state, { sourceFilter = null, force = false, now = new Date() } = {}) {
  const settings = { ...DEFAULT_SYNC_SETTINGS, ...(config.defaults || {}) };
  const enabledSources = (config.sources || []).filter(
    (s) => s.enabled !== false && (!sourceFilter || s.id === sourceFilter)
  );

  if (enabledSources.length === 0) {
    return { dueSources: [], skippedSources: [], reason: 'NO_SOURCES' };
  }

  const dueSources = [];
  const skippedSources = [];
  const nowMs = now.getTime();

  for (const src of enabledSources) {
    const srcWeekdaysOnly = src.weekdaysOnly !== undefined ? Boolean(src.weekdaysOnly) : Boolean(settings.weekdaysOnly);
    if (srcWeekdaysOnly && !force && !isWeekday(now)) {
      skippedSources.push({ id: src.id, reason: 'WEEKEND' });
      continue;
    }

    const minIntervalHours = Number(src.minIntervalHours ?? settings.minIntervalHours ?? 0);
    const srcState = state.sources?.[src.id] || {};
    if (!force && minIntervalHours > 0 && !isCooldownElapsed(srcState.lastRunAt, minIntervalHours, nowMs)) {
      skippedSources.push({
        id: src.id,
        reason: 'COOLDOWN',
        lastRunAt: srcState.lastRunAt,
        minIntervalHours
      });
      continue;
    }

    dueSources.push(src);
  }

  const reason = dueSources.length === 0
    ? (skippedSources.every((s) => s.reason === 'WEEKEND') ? 'WEEKEND' : 'COOLDOWN')
    : null;

  return { dueSources, skippedSources, reason };
}

// ================= 共享单文档同步执行器 =================

async function syncSingleNodeToCraft({
  node,
  source,
  meta,
  fetchTargetUrl,
  targetCraftFolderId,
  craftDocTitleIndex,
  candidateTitles = [],
  dryRun,
  metaOnly,
  seedOnly,
  settings,
  state,
  statePath,
  outputDir,
  craftClient,
  summary,
  deps,
  rng
}) {
  const {
    fetchDocFn = fetchDocMarkdown,
    downloadMediaFn = downloadMediaFiles,
    uploadMediaFn = uploadMediaToCraft,
    syncNewDocFn = syncChunksToCraft,
    updateDocFn = updateCraftDocument,
    sleepFn = sleep
  } = deps;

  if (shouldSkipByMetadata(node, meta, targetCraftFolderId)) {
    node.lastCheckedAt = new Date().toISOString();
    summary.skippedUnchanged++;
    if (!dryRun) saveSyncState(state, statePath);
    return { status: 'skipped_unchanged' };
  }

  // 方式 A：若开启 seedExistingByTitle 且尚未绑定 craftDocId，尝试按标题关联 Craft 目录内已有文档
  if (!node.craftDocId && source.seedExistingByTitle && craftDocTitleIndex) {
    const matched = findMatchingCraftDoc(craftDocTitleIndex, [
      node.title,
      meta?.title,
      ...candidateTitles
    ]);

    if (matched) {
      if (dryRun) {
        summary.seedMatches.push({
          sourceId: source.id,
          rowNum: node.rowNum || null,
          title: node.title,
          nodeToken: node.nodeToken,
          matchedCraftDocId: matched.doc.id,
          matchedCraftTitle: matched.doc.title,
          matchMode: matched.matchMode
        });
        return { status: 'dryrun_seed_match' };
      }

      await sleepFn(randomBetween(settings.nodeDelayMinMs, settings.nodeDelayMaxMs, rng));
      const { title: fetchedTitle, content } = await fetchDocFn(fetchTargetUrl);
      const effectiveTitle = node.title || meta?.title || fetchedTitle;
      const contentHash = computeContentHash(effectiveTitle, content);

      node.craftDocId = matched.doc.id;
      node.craftFolderId = targetCraftFolderId;
      node.metaTitle = meta?.title || '';
      node.lastEditTime = meta?.objEditTime || null;
      node.updatedAt = meta?.updatedAt || null;
      node.contentHash = contentHash;
      node.status = 'seeded';
      node.lastCheckedAt = new Date().toISOString();
      node.lastSeededAt = node.lastCheckedAt;

      summary.seedsUsed++;
      summary.seeded.push({
        sourceId: source.id,
        title: effectiveTitle,
        docId: matched.doc.id,
        matchedCraftTitle: matched.doc.title,
        matchMode: matched.matchMode,
        nodeToken: node.nodeToken
      });
      saveSyncState(state, statePath);
      return { status: 'seeded' };
    }
  }

  if (seedOnly) {
    summary.pendingSeedNew.push({
      sourceId: source.id,
      rowNum: node.rowNum || null,
      title: node.title,
      nodeToken: node.nodeToken
    });
    return { status: 'skipped_seed_only' };
  }

  if (metaOnly && dryRun) {
    summary.pendingDryRunChanges.push({
      sourceId: source.id,
      rowNum: node.rowNum || null,
      title: node.title,
      nodeToken: node.nodeToken,
      reason: node.craftDocId ? 'METADATA_CHANGED' : 'NEW_DOCUMENT',
      targetCraftFolderId
    });
    return { status: 'dryrun_pending' };
  }

  await sleepFn(randomBetween(settings.nodeDelayMinMs, settings.nodeDelayMaxMs, rng));
  const { title: fetchedTitle, content } = await fetchDocFn(fetchTargetUrl);
  const effectiveTitle = node.title || meta?.title || fetchedTitle;
  const contentHash = computeContentHash(effectiveTitle, content);

  if (shouldSkipByContentHash(node, contentHash, effectiveTitle, targetCraftFolderId)) {
    node.metaTitle = meta?.title || node.metaTitle || '';
    node.lastEditTime = meta?.objEditTime || node.lastEditTime;
    node.updatedAt = meta?.updatedAt || node.updatedAt;
    node.lastCheckedAt = new Date().toISOString();
    summary.skippedHashMatch++;
    if (!dryRun) saveSyncState(state, statePath);
    return { status: 'skipped_hash_match' };
  }

  if (dryRun) {
    summary.pendingDryRunChanges.push({
      sourceId: source.id,
      rowNum: node.rowNum || null,
      title: effectiveTitle,
      nodeToken: node.nodeToken,
      reason: node.craftDocId ? 'CONTENT_CHANGED' : 'NEW_DOCUMENT',
      targetCraftFolderId
    });
    return { status: 'dryrun_pending' };
  }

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
    chunks.push(`> 飞书节点：${effectiveTitle}`);
  }

  await fs.mkdir(docArchiveDir, { recursive: true });
  await fs.writeFile(path.join(docArchiveDir, 'raw.md'), content, 'utf-8');
  await fs.writeFile(path.join(docArchiveDir, 'index.md'), `# ${effectiveTitle}\n\n${chunks.join('\n\n')}`, 'utf-8');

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
  node.metaTitle = meta?.title || '';
  node.lastEditTime = meta?.objEditTime || null;
  node.updatedAt = meta?.updatedAt || null;
  node.contentHash = contentHash;
  node.mediaAssets = mergedAssets;
  node.status = 'synced';
  node.lastCheckedAt = new Date().toISOString();
  node.lastSyncedAt = node.lastCheckedAt;

  summary.syncsUsed++;
  if (actionType === 'created') {
    summary.created.push({ sourceId: source.id, title: effectiveTitle, docId: syncResult.docId, nodeToken: node.nodeToken });
  } else {
    summary.updated.push({ sourceId: source.id, title: effectiveTitle, docId: syncResult.docId, nodeToken: node.nodeToken });
  }

  saveSyncState(state, statePath);
  return { status: actionType };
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
    seedOnly = false,
    noJitter = false,
    force = false,
    maxChecksOverride = null,
    maxSyncsOverride = null,
    maxSeedsOverride = null,
    nowFn = () => new Date(),
    rng = Math.random
  } = options;

  const {
    preflightFn = checkPreflight,
    inspectDocFn = inspectLarkDoc,
    listChildrenFn = listWikiChildNodes,
    fetchSheetArticlesFn = fetchSheetArticles,
    batchQueryDocMetasFn = batchQueryDocMetas,
    getCraftClientFn = getCraftClient,
    sleepFn = sleep
  } = deps;

  const config = loadSyncConfig(configPath);
  const settings = { ...DEFAULT_SYNC_SETTINGS, ...(config.defaults || {}) };
  const maxChecks = maxChecksOverride !== null ? Number(maxChecksOverride) : settings.maxChecksPerRun;
  const maxSyncs = maxSyncsOverride !== null ? Number(maxSyncsOverride) : settings.maxSyncsPerRun;
  const maxSeeds = maxSeedsOverride !== null ? Number(maxSeedsOverride) : settings.maxSeedsPerRun;

  const now = nowFn();
  const state = loadSyncState(statePath);

  const scheduleCheck = checkSourcesSchedule(config, state, { sourceFilter, force, now });
  if (scheduleCheck.dueSources.length === 0) {
    return {
      ok: true,
      skipped: scheduleCheck.reason,
      skippedSources: scheduleCheck.skippedSources,
      message:
        scheduleCheck.reason === 'NO_SOURCES'
          ? '未配置或未启用任何同步源。'
          : scheduleCheck.reason === 'WEEKEND'
            ? '配置为仅工作日运行，周末跳过。'
            : '所有同步源均处于冷却期内，本次 0 请求跳过。'
    };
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
    seedOnly,
    startedAt: now.toISOString(),
    finishedAt: null,
    dueSources: scheduleCheck.dueSources.map((s) => s.id),
    skippedSources: scheduleCheck.skippedSources,
    checksUsed: 0,
    syncsUsed: 0,
    seedsUsed: 0,
    created: [],
    updated: [],
    seeded: [],
    seedMatches: [],
    pendingSeedNew: [],
    skippedUnchanged: 0,
    skippedHashMatch: 0,
    skippedUnsupported: [],
    pendingDryRunChanges: [],
    errors: [],
    abortedReason: null
  };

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
        console.error(`⏳ 防风控随机错峰等待 ${Math.round(waitMs / 1000)} 秒...`);
        await sleepFn(waitMs);
      }
    }

    // 3. 初始化 Craft 客户端与文件夹索引
    let craftClient = null;
    const folderIndex = new Map();
    const craftFolderDocsCache = new Map();

    const needsCraftClient = !metaOnly || scheduleCheck.dueSources.some((s) => s.seedExistingByTitle);
    if (needsCraftClient) {
      try {
        craftClient = await getCraftClientFn();
        if (!metaOnly) {
          const folderRes = await craftClient.listFolders();
          indexCraftFolders(folderRes?.items || [], null, folderIndex);
        }
      } catch (err) {
        if (!dryRun) {
          throw err;
        }
        console.warn(`⚠️ [Dry Run] 获取 Craft 客户端失败: ${err.message}`);
      }
    }

    const getCraftTitleIndex = async (folderId) => {
      if (!craftClient || !folderId) return null;
      if (craftFolderDocsCache.has(folderId)) {
        return craftFolderDocsCache.get(folderId);
      }
      const res = await craftClient.listDocuments({ folderId });
      const idx = buildCraftDocTitleIndex(res?.items || []);
      craftFolderDocsCache.set(folderId, idx);
      return idx;
    };

    let consecutiveErrors = 0;
    const wikiSources = [];
    const sheetSources = [];

    for (const source of scheduleCheck.dueSources) {
      const adapterType = resolveAdapterType(source);
      const custom = getCustomAdapter(adapterType);
      if (custom) {
        await custom(source, { state, statePath, settings, summary, craftClient, dryRun, deps });
        continue;
      }
      if (adapterType === 'sheet_rows') {
        sheetSources.push(source);
      } else {
        wikiSources.push(source);
      }
    }

    // 4A. 执行 sheet_rows 适配器源
    for (const source of sheetSources) {
      try {
        const sheetRes = await fetchSheetArticlesFn(source, deps);
        summary.checksUsed++;

        for (const sk of sheetRes.skippedNonLark) {
          summary.skippedUnsupported.push({
            sourceId: source.id,
            rowNum: sk.rowNum,
            title: sk.title,
            reason: sk.reason,
            url: sk.url || sk.rawText || ''
          });
        }

        const craftDocTitleIndex = source.seedExistingByTitle
          ? await getCraftTitleIndex(source.craftParentFolderId)
          : null;

        // 一次批量拉取所有候选飞书文档的最新修改时间 (1~2 次请求)
        await sleepFn(randomBetween(settings.nodeDelayMinMs, settings.nodeDelayMaxMs, rng));
        const metaMap = await batchQueryDocMetasFn(sheetRes.items, source.asIdentity || 'user', deps);
        summary.checksUsed += Math.ceil(sheetRes.items.length / 40);

        const srcMaxSyncs = maxSyncsOverride !== null ? Number(maxSyncsOverride) : Number(source.maxSyncsPerRun ?? maxSyncs);
        const srcMaxSeeds = maxSeedsOverride !== null ? Number(maxSeedsOverride) : Number(source.maxSeedsPerRun ?? maxSeeds);
        let srcSyncs = 0;
        let srcSeeds = 0;

        for (const item of sheetRes.items) {
          const metaKey = `${item.tokenType}:${item.nodeToken}`;
          const meta = metaMap.get(metaKey) || null;
          const nKey = makeNodeKey(source.id, item.nodeToken);
          const prev = state.nodes[nKey] || {};

          const node = {
            ...prev,
            sourceId: source.id,
            nodeToken: item.nodeToken,
            objToken: meta?.objToken || prev.objToken || item.nodeToken,
            objType: meta?.objType || prev.objType || 'docx',
            origin: item.origin,
            title: item.title || prev.title || meta?.title || 'Untitled',
            rowNum: item.rowNum,
            larkUrl: item.larkUrl
          };
          state.nodes[nKey] = node;

            if (node.objType && node.objType !== 'docx') {
            node.status = 'unsupported_type';
            node.lastCheckedAt = new Date().toISOString();
            summary.skippedUnsupported.push({
              sourceId: source.id,
              rowNum: item.rowNum,
              title: node.title,
              objType: node.objType,
              nodeToken: node.nodeToken
            });
            if (!dryRun) saveSyncState(state, statePath);
            continue;
          }

          // 若已同步/已绑定且元数据未变，即使超出本次写配额也先做本地跳过统计
          if (shouldSkipByMetadata(node, meta, source.craftParentFolderId)) {
            node.lastCheckedAt = new Date().toISOString();
            summary.skippedUnchanged++;
            if (!dryRun) saveSyncState(state, statePath);
            continue;
          }

          if (!dryRun) {
            const isSeedCandidate =
              !node.craftDocId &&
              Boolean(source.seedExistingByTitle && craftDocTitleIndex && findMatchingCraftDoc(craftDocTitleIndex, [item.title, meta?.title]));
            if (isSeedCandidate && srcSeeds >= srcMaxSeeds) {
              continue;
            }
            if (!isSeedCandidate && (seedOnly || srcSyncs >= srcMaxSyncs)) {
              continue;
            }
          }

          const fetchTarget = buildTypedLarkUrl(
            node.objToken || node.nodeToken,
            node.objToken && node.objType === 'docx' ? 'docx' : item.tokenType,
            node.origin || 'https://feishu.cn'
          );

          try {
            const res = await syncSingleNodeToCraft({
              node,
              source,
              meta,
              fetchTargetUrl: fetchTarget,
              targetCraftFolderId: source.craftParentFolderId,
              craftDocTitleIndex,
              candidateTitles: [item.title, meta?.title],
              dryRun,
              metaOnly,
              seedOnly,
              settings,
              state,
              statePath,
              outputDir,
              craftClient,
              summary,
              deps,
              rng
            });

            if (res.status === 'seeded') srcSeeds++;
            if (res.status === 'created' || res.status === 'updated') srcSyncs++;
            consecutiveErrors = 0;
          } catch (itemErr) {
            const msg = itemErr?.message || String(itemErr);
            const kind = classifyLarkError(msg);
            summary.errors.push(`[${source.id}] [${node.title || node.nodeToken}] ${msg}`);
            if (!dryRun) saveSyncState(state, statePath);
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

        if (!dryRun) {
          state.sources[source.id] = {
            ...(state.sources[source.id] || {}),
            lastRunAt: nowFn().toISOString(),
            totalFilteredRows: sheetRes.items.length,
            skippedFilteredOutCount: sheetRes.skippedFilteredOutCount
          };
          saveSyncState(state, statePath);
        }
      } catch (err) {
        const msg = err?.message || String(err);
        const kind = classifyLarkError(msg);
        summary.errors.push(`[${source.id}] ${msg}`);
        if (!dryRun) saveSyncState(state, statePath);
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

    // 4B. 执行 wiki_tree 适配器源
    for (const source of wikiSources) {
      const scanRes = await scanWikiSourceTree(source, {
        state,
        statePath,
        saveSyncStateFn: saveSyncState,
        settings,
        summary,
        maxChecks,
        force,
        deps: { ...deps, inspectDocFn, listChildrenFn, sleepFn },
        randomBetweenFn: randomBetween,
        classifyLarkErrorFn: classifyLarkError,
        rng
      });
      if (scanRes.aborted) {
        return summary;
      }
    }

    if (wikiSources.length > 0) {
      const wikiSourceMap = new Map(wikiSources.map((s) => [s.id, s]));
      const dueNodes = selectDueNodes(
        state.nodes,
        wikiSources.map((s) => s.id),
        settings.recheckCooldownHours,
        force,
        Date.now()
      );

      for (const node of dueNodes) {
        if (summary.checksUsed >= maxChecks || summary.syncsUsed >= maxSyncs) {
          break;
        }

        const source = wikiSourceMap.get(node.sourceId);
        if (!source) continue;

        await sleepFn(randomBetween(settings.nodeDelayMinMs, settings.nodeDelayMaxMs, rng));
        const typedWikiUrl = buildTypedLarkUrl(node.nodeToken, 'wiki', node.origin || source.origin || 'https://feishu.cn');

        try {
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
            summary.skippedUnsupported.push({ sourceId: source.id, title: node.title, objType: node.objType, nodeToken: node.nodeToken });
            saveSyncState(state, statePath);
            consecutiveErrors = 0;
            continue;
          }

          const targetCraftFolderId = metaOnly
            ? source.craftParentFolderId
            : await resolveNodeCraftFolder(node, source, state.nodes, folderIndex, craftClient, dryRun);

          const fetchTarget = node.objToken
            ? buildTypedLarkUrl(node.objToken, 'docx', node.origin || source.origin || 'https://feishu.cn')
            : typedWikiUrl;

          const craftDocTitleIndex = source.seedExistingByTitle
            ? await getCraftTitleIndex(targetCraftFolderId)
            : null;

          await syncSingleNodeToCraft({
            node,
            source,
            meta,
            fetchTargetUrl: fetchTarget,
            targetCraftFolderId,
            craftDocTitleIndex,
            candidateTitles: [meta.title],
            dryRun,
            metaOnly,
            seedOnly,
            settings,
            state,
            statePath,
            outputDir,
            craftClient,
            summary,
            deps,
            rng
          });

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

      if (!dryRun) {
        for (const ws of wikiSources) {
          state.sources[ws.id] = {
            ...(state.sources[ws.id] || {}),
            lastRunAt: nowFn().toISOString()
          };
        }
        saveSyncState(state, statePath);
      }
    }

    summary.finishedAt = new Date().toISOString();
    summary.totalTrackedNodes = Object.keys(state.nodes).length;
    return summary;
  } finally {
    summary.finishedAt = summary.finishedAt || new Date().toISOString();
    if (!dryRun) saveSyncState(state, statePath);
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
    seedOnly: false,
    noJitter: false,
    force: false,
    json: false,
    sourceFilter: null,
    maxChecks: null,
    maxSyncs: null,
    maxSeeds: null,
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
    } else if (a === '--check-due') {
      opts.mode = 'check-due';
    } else if (a === '--config') {
      opts.configPath = argv[++i];
    } else if (a === '--state') {
      opts.statePath = argv[++i];
    } else if (a === '--id') {
      opts.addSource.id = argv[++i];
    } else if (a === '--type') {
      opts.addSource.type = argv[++i];
    } else if (a === '--name') {
      opts.addSource.name = argv[++i];
    } else if (a === '--url') {
      opts.addSource.larkUrl = argv[++i];
    } else if (a === '--folder') {
      opts.addSource.craftParentFolderId = argv[++i];
    } else if (a === '--min-interval-hours') {
      opts.addSource.minIntervalHours = Number(argv[++i]);
    } else if (a === '--no-root-subfolder') {
      opts.addSource.createRootSubfolder = false;
    } else if (a === '--source') {
      opts.sourceFilter = argv[++i];
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--meta-only') {
      opts.metaOnly = true;
    } else if (a === '--seed-only') {
      opts.seedOnly = true;
    } else if (a === '--no-jitter') {
      opts.noJitter = true;
    } else if (a === '--force') {
      opts.force = true;
    } else if (a === '--max-checks') {
      opts.maxChecks = Number(argv[++i]);
    } else if (a === '--max-syncs') {
      opts.maxSyncs = Number(argv[++i]);
    } else if (a === '--max-seeds') {
      opts.maxSeeds = Number(argv[++i]);
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '-h' || a === '--help') {
      console.log(`
Lark Sync Tree (多源飞书增量同步引擎)
支持适配器: ${listRegisteredSourceTypes().join(', ')}

用法:
  node lark-sync-tree.mjs [选项]
  node lark-sync-tree.mjs --check-due [--source <id>] [--force] --json
  node lark-sync-tree.mjs --add-source --id <id> [--type wiki_tree|sheet_rows] --url <larkUrl> --folder <craftFolderId> [--name <name>]
  node lark-sync-tree.mjs --list-sources
  node lark-sync-tree.mjs --remove-source <id>

同步选项:
  --source <id>         仅同步指定 source id
  --dry-run             试跑模式（不写入 Craft）
  --meta-only           配合 --dry-run，仅探测目录树/元数据与首绑匹配
  --seed-only           仅绑定已有 Craft 文档，不新建/更新
  --no-jitter           跳过启动随机延时
  --force               忽略冷却期和周末限制（仍跳过内容未变文档）
  --max-checks <n>      覆盖单次最多探测节点数
  --max-syncs <n>       覆盖单次最多写入 Craft 文档数
  --max-seeds <n>       覆盖单次最多首绑已有文档数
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
        type: opts.addSource.type,
        name: opts.addSource.name,
        larkUrl: opts.addSource.larkUrl,
        craftParentFolderId: opts.addSource.craftParentFolderId,
        ...(opts.addSource.minIntervalHours !== undefined ? { minIntervalHours: opts.addSource.minIntervalHours } : {}),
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

  if (opts.mode === 'check-due') {
    const cfg = loadSyncConfig(opts.configPath);
    const st = loadSyncState(opts.statePath);
    const check = checkSourcesSchedule(cfg, st, { sourceFilter: opts.sourceFilter, force: opts.force });
    console.log(JSON.stringify({
      ok: true,
      dueCount: check.dueSources.length,
      dueSources: check.dueSources.map((s) => s.id),
      skippedSources: check.skippedSources,
      reason: check.reason
    }, null, 2));
    return;
  }

  const summary = await runSyncTree({
    configPath: opts.configPath,
    statePath: opts.statePath,
    sourceFilter: opts.sourceFilter,
    dryRun: opts.dryRun,
    metaOnly: opts.metaOnly,
    seedOnly: opts.seedOnly,
    noJitter: opts.noJitter,
    force: opts.force,
    maxChecksOverride: opts.maxChecks,
    maxSyncsOverride: opts.maxSyncs,
    maxSeedsOverride: opts.maxSeeds
  });

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('\n📊 飞书增量同步摘要:');
    console.log(JSON.stringify(summary, null, 2));
  }

  if (!summary.ok) {
    process.exit(1);
  }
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
    console.error(`❌ 执行失败: ${err.message}`);
    process.exit(1);
  });
}
