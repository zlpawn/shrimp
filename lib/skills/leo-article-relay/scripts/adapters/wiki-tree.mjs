/**
 * adapters/wiki-tree.mjs
 *
 * 飞书 Wiki 知识库目录树适配器（兼容默认 source type: "wiki_tree"）。
 */

import {
  buildTypedLarkUrl,
  execCmd,
  extractJson,
  inspectLarkDoc,
  parseLarkDocUrl
} from '../lark-to-craft.mjs';

export function makeNodeKey(sourceId, nodeToken) {
  return `${sourceId}:${nodeToken}`;
}

export function isCooldownElapsed(isoTimestamp, cooldownHours, nowMs = Date.now()) {
  if (!isoTimestamp) return true;
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed >= Math.max(0, cooldownHours) * 3600 * 1000;
}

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

  candidates.sort((a, b) => {
    const ta = a.lastCheckedAt ? Date.parse(a.lastCheckedAt) : 0;
    const tb = b.lastCheckedAt ? Date.parse(b.lastCheckedAt) : 0;
    if (ta !== tb) return ta - tb;
    return (a.depth || 0) - (b.depth || 0);
  });

  return candidates;
}

/**
 * 扫描单个 wiki_tree 源的根节点和到期的子目录节点
 */
export async function scanWikiSourceTree(source, ctx) {
  const {
    state,
    statePath,
    saveSyncStateFn,
    settings,
    summary,
    maxChecks,
    force,
    deps,
    randomBetweenFn,
    classifyLarkErrorFn,
    rng
  } = ctx;
  const { inspectDocFn = inspectLarkDoc, listChildrenFn = listWikiChildNodes, sleepFn } = deps;

  const parsed = parseLarkDocUrl(source.larkUrl);
  source.origin = parsed.origin;
  if (!source.rootNodeToken) {
    source.rootNodeToken = parsed.token;
  }

  const registerChildNodes = (parentNode, children) => {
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

  const rootKey = makeNodeKey(source.id, source.rootNodeToken);
  if (!state.nodes[rootKey]) {
    if (summary.checksUsed >= maxChecks) return { aborted: false };
    const rootMeta = await inspectDocFn(source.larkUrl, { includeChildren: true });
    summary.checksUsed++;
    if (!rootMeta.ok) {
      const kind = classifyLarkErrorFn(rootMeta.error);
      summary.errors.push(`[${source.id}] 根节点探测失败: ${rootMeta.error}`);
      if (kind === 'RATE_LIMIT' || kind === 'AUTH_EXPIRED') {
        summary.ok = false;
        summary.abortedReason = kind;
        return { aborted: true };
      }
      return { aborted: false };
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
      registerChildNodes(rootNode, rootMeta.children);
    }
    saveSyncStateFn(state, statePath);
  }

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

  let consecutiveErrors = 0;
  for (const folderNode of folderCandidates) {
    if (summary.checksUsed >= maxChecks) break;
    await sleepFn(randomBetweenFn(settings.nodeDelayMinMs, settings.nodeDelayMaxMs, rng));
    try {
      const children = await listChildrenFn(folderNode.spaceId, folderNode.nodeToken);
      summary.checksUsed++;
      folderNode.lastTreeScanAt = new Date().toISOString();
      registerChildNodes(folderNode, children);
      saveSyncStateFn(state, statePath);
      consecutiveErrors = 0;
    } catch (err) {
      summary.checksUsed++;
      const kind = classifyLarkErrorFn(err.message);
      summary.errors.push(`[${folderNode.title}] 列举子目录失败: ${err.message}`);
      if (kind === 'RATE_LIMIT' || kind === 'AUTH_EXPIRED') {
        summary.ok = false;
        summary.abortedReason = kind;
        return { aborted: true };
      }
      consecutiveErrors++;
      if (consecutiveErrors >= settings.maxConsecutiveErrors) {
        summary.ok = false;
        summary.abortedReason = 'CONSECUTIVE_ERRORS';
        return { aborted: true };
      }
    }
  }

  return { aborted: false, buildUrl: (node) => buildTypedLarkUrl(node.nodeToken, 'wiki', node.origin || source.origin || 'https://feishu.cn') };
}
