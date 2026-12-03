import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildTypedLarkUrl,
  parseLarkDocUrl
} from '../../lib/skills/leo-article-relay/scripts/lark-to-craft.mjs';

import {
  addOrUpdateSource,
  classifyLarkError,
  computeContentHash,
  indexCraftFolders,
  loadSyncConfig,
  loadSyncState,
  removeSource,
  runSyncTree,
  selectDueNodes,
  shouldSkipByContentHash,
  shouldSkipByMetadata
} from '../../lib/skills/leo-article-relay/scripts/lark-sync-tree.mjs';

import {
  buildRemoteCommand
} from '../../lib/skills/leo-article-relay/scripts/lark-sync-remote.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'leo-article-relay-sync-'));
}

test('parseLarkDocUrl and buildTypedLarkUrl preserve origin and handle raw tokens', () => {
  const parsed = parseLarkDocUrl('https://beike.feishu.cn/wiki/DYnXwi14DiOEL6kvCFhc0eaTn9f?fromScene=spaceOverview');
  assert.equal(parsed.type, 'wiki');
  assert.equal(parsed.token, 'DYnXwi14DiOEL6kvCFhc0eaTn9f');
  assert.equal(parsed.origin, 'https://beike.feishu.cn');

  assert.equal(
    buildTypedLarkUrl('DYnXwi14DiOEL6kvCFhc0eaTn9f', 'wiki', 'https://beike.feishu.cn'),
    'https://beike.feishu.cn/wiki/DYnXwi14DiOEL6kvCFhc0eaTn9f'
  );
  assert.equal(
    buildTypedLarkUrl('https://beike.feishu.cn/wiki/ABC123?foo=1#bar'),
    'https://beike.feishu.cn/wiki/ABC123'
  );
});

test('classifyLarkError distinguishes rate limit and auth errors', () => {
  assert.equal(classifyLarkError('HTTP 429 too many requests'), 'RATE_LIMIT');
  assert.equal(classifyLarkError('frequency limit exceed 99991400'), 'RATE_LIMIT');
  assert.equal(classifyLarkError('user token expired, run lark-cli auth login'), 'AUTH_EXPIRED');
  assert.equal(classifyLarkError('network socket hang up'), 'TRANSIENT_ERROR');
});

test('multi-source config CRUD supports multiple Feishu <-> Craft mappings', () => {
  const tmp = makeTempDir();
  const cfgPath = path.join(tmp, 'sync-config.json');

  addOrUpdateSource(
    {
      id: 's1',
      name: '钥匙箱',
      larkUrl: 'https://beike.feishu.cn/wiki/DYnXwi14DiOEL6kvCFhc0eaTn9f',
      craftParentFolderId: 'folder-toi'
    },
    cfgPath
  );
  addOrUpdateSource(
    {
      id: 's2',
      name: '另一个目录',
      larkUrl: 'https://beike.feishu.cn/wiki/XYZ999',
      craftParentFolderId: 'folder-other',
      createRootSubfolder: false
    },
    cfgPath
  );

  const loaded = loadSyncConfig(cfgPath);
  assert.equal(loaded.sources.length, 2);
  assert.equal(loaded.sources[0].createRootSubfolder, true);
  assert.equal(loaded.sources[1].createRootSubfolder, false);

  assert.equal(removeSource('s1', cfgPath), true);
  assert.equal(loadSyncConfig(cfgPath).sources.length, 1);
});

test('selectDueNodes prioritizes unchecked and oldest-checked nodes and respects cooldown', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');
  const nodes = {
    's1:recent': { sourceId: 's1', nodeToken: 'recent', lastCheckedAt: '2026-12-03T08:00:00Z', depth: 1 },
    's1:stale': { sourceId: 's1', nodeToken: 'stale', lastCheckedAt: '2026-12-02T10:00:00Z', depth: 1 },
    's1:never': { sourceId: 's1', nodeToken: 'never', lastCheckedAt: null, depth: 2 },
    's1:unsupported': { sourceId: 's1', nodeToken: 'unsupported', status: 'unsupported_type', lastCheckedAt: null }
  };

  const due = selectDueNodes(nodes, ['s1'], 12, false, now);
  assert.deepEqual(
    due.map((n) => n.nodeToken),
    ['never', 'stale']
  );
});

test('skip helpers accurately match metadata and content hash', () => {
  const nodeState = {
    craftDocId: 'doc-1',
    lastEditTime: '1792571084',
    title: '文档A',
    craftFolderId: 'f-1',
    contentHash: computeContentHash('文档A', 'hello')
  };

  assert.equal(
    shouldSkipByMetadata(nodeState, { objEditTime: '1792571084', title: '文档A' }, 'f-1'),
    true
  );
  assert.equal(
    shouldSkipByMetadata(nodeState, { objEditTime: '1792571999', title: '文档A' }, 'f-1'),
    false
  );
  assert.equal(
    shouldSkipByContentHash(nodeState, computeContentHash('文档A', 'hello'), '文档A', 'f-1'),
    true
  );
  assert.equal(
    shouldSkipByContentHash(nodeState, computeContentHash('文档A', 'changed'), '文档A', 'f-1'),
    false
  );
});

test('runSyncTree creates TOI/钥匙箱 subfolders, skips unchanged docs on 2nd run, and updates in place on change', async () => {
  const tmp = makeTempDir();
  const configPath = path.join(tmp, 'sync-config.json');
  const statePath = path.join(tmp, 'sync-state.json');
  const lockPath = path.join(tmp, 'sync.lock');
  const outputDir = path.join(tmp, 'archive');

  addOrUpdateSource(
    {
      id: 'yaoshixiang',
      name: '钥匙箱',
      larkUrl: 'https://beike.feishu.cn/wiki/ROOT1',
      craftParentFolderId: 'folder-toi',
      createRootSubfolder: true
    },
    configPath
  );

  // 模拟 Craft 文件夹与文档状态
  const createdFolders = [];
  const createdDocs = [];
  const updatedDocs = [];
  const fetchedTokens = [];

  let childEditTime = '100';
  let childBody = '# 甘特图\n\n第一版内容';

  const fakeCraftClient = {
    async listFolders() {
      return {
        items: [{ id: 'folder-toi', name: 'TOI', folders: [] }]
      };
    },
    async createFolders(folders) {
      const f = folders[0];
      const id = `cf_${createdFolders.length + 1}`;
      createdFolders.push({ id, ...f });
      return { items: [{ id, name: f.name }] };
    },
    async moveDocuments() {
      return { ok: true };
    }
  };

  const deps = {
    preflightFn: async () => ({ cliInstalled: true, authOk: true, issues: [] }),
    sleepFn: async () => {},
    getCraftClientFn: async () => fakeCraftClient,
    inspectDocFn: async (url, { includeChildren }) => {
      if (url.includes('ROOT1')) {
        return {
          ok: true,
          type: 'wiki',
          isParent: true,
          title: '钥匙箱',
          token: 'ROOT1',
          objToken: 'OBJ_ROOT1',
          objType: 'docx',
          objEditTime: '10',
          updatedAt: '2026-12-01T00:00:00Z',
          spaceId: 'space-1',
          children: includeChildren
            ? [{ title: '项目甘特图', nodeToken: 'CHILD1', objToken: 'OBJ_CHILD1', objType: 'docx', hasChild: false }]
            : []
        };
      }
      return {
        ok: true,
        type: 'wiki',
        isParent: false,
        title: '项目甘特图',
        token: 'CHILD1',
        objToken: 'OBJ_CHILD1',
        objType: 'docx',
        objEditTime: childEditTime,
        updatedAt: '2026-12-01T00:00:00Z',
        spaceId: 'space-1',
        children: []
      };
    },
    listChildrenFn: async () => [
      { title: '项目甘特图', nodeToken: 'CHILD1', objToken: 'OBJ_CHILD1', objType: 'docx', hasChild: false }
    ],
    fetchDocFn: async (target) => {
      fetchedTokens.push(target);
      if (target.includes('OBJ_ROOT1')) {
        return { title: '钥匙箱', content: '# 钥匙箱\n\n总览正文' };
      }
      return { title: '项目甘特图', content: childBody };
    },
    downloadMediaFn: async () => new Map(),
    uploadMediaFn: async () => new Map(),
    syncNewDocFn: async (title, chunks, _client, folderId) => {
      const docId = `doc_${createdDocs.length + 1}`;
      createdDocs.push({ docId, title, chunks, folderId });
      return { docId, title, appUrl: `https://docs.craft.do/${docId}` };
    },
    updateDocFn: async (docId, title, chunks) => {
      updatedDocs.push({ docId, title, chunks });
      return { notFound: false, docId, title };
    }
  };

  // 第 1 次运行（周四，noJitter，首次同步 2 篇文档）
  const r1 = await runSyncTree(
    {
      configPath,
      statePath,
      lockPath,
      outputDir,
      noJitter: true,
      nowFn: () => new Date('2026-12-03T10:15:00+08:00')
    },
    deps
  );

  assert.equal(r1.ok, true);
  assert.equal(r1.created.length, 2);
  assert.equal(createdFolders.length, 1);
  assert.equal(createdFolders[0].name, '钥匙箱');
  assert.equal(createdFolders[0].parentFolderId, 'folder-toi');
  // 根节点和子节点都放入 TOI/钥匙箱 文件夹
  assert.equal(createdDocs[0].folderId, createdFolders[0].id);
  assert.equal(createdDocs[1].folderId, createdFolders[0].id);

  // 第 2 次运行（force 跳过冷却，但 objEditTime 未变 -> 零正文拉取，零 Craft 写入）
  const fetchCountBefore = fetchedTokens.length;
  const r2 = await runSyncTree(
    {
      configPath,
      statePath,
      lockPath,
      outputDir,
      noJitter: true,
      force: true,
      nowFn: () => new Date('2026-12-03T14:20:00+08:00')
    },
    deps
  );

  assert.equal(r2.ok, true);
  assert.equal(r2.skippedUnchanged, 2);
  assert.equal(fetchedTokens.length, fetchCountBefore);
  assert.equal(updatedDocs.length, 0);

  // 第 3 次运行：子节点 editTime 和内容变化 -> 原地更新 CHILD1，不重建文档
  childEditTime = '200';
  childBody = '# 甘特图\n\n第二版更新内容';
  const r3 = await runSyncTree(
    {
      configPath,
      statePath,
      lockPath,
      outputDir,
      noJitter: true,
      force: true,
      nowFn: () => new Date('2026-12-03T18:40:00+08:00')
    },
    deps
  );

  assert.equal(r3.ok, true);
  assert.equal(r3.skippedUnchanged, 1);
  assert.equal(r3.updated.length, 1);
  assert.equal(updatedDocs.length, 1);
  assert.equal(updatedDocs[0].title, '项目甘特图');
  assert.equal(createdDocs.length, 2); // 未重复新建
});

test('runSyncTree respects weekend skip and aborts immediately on 429 rate limit', async () => {
  const tmp = makeTempDir();
  const configPath = path.join(tmp, 'sync-config.json');
  const statePath = path.join(tmp, 'sync-state.json');
  const lockPath = path.join(tmp, 'sync.lock');

  addOrUpdateSource(
    {
      id: 'yaoshixiang',
      name: '钥匙箱',
      larkUrl: 'https://beike.feishu.cn/wiki/ROOT1',
      craftParentFolderId: 'folder-toi'
    },
    configPath
  );

  // 周六自动跳过
  const weekendRes = await runSyncTree(
    {
      configPath,
      statePath,
      lockPath,
      noJitter: true,
      nowFn: () => new Date('2026-12-05T10:00:00+08:00')
    },
    {}
  );
  assert.equal(weekendRes.ok, true);
  assert.equal(weekendRes.skipped, 'WEEKEND');

  // 遇到 429 立刻熔断
  const rateRes = await runSyncTree(
    {
      configPath,
      statePath,
      lockPath,
      noJitter: true,
      force: true,
      nowFn: () => new Date('2026-12-03T10:00:00+08:00')
    },
    {
      preflightFn: async () => ({ cliInstalled: true, authOk: true, issues: [] }),
      getCraftClientFn: async () => ({ listFolders: async () => ({ items: [] }) }),
      inspectDocFn: async () => ({ ok: false, error: 'HTTP 429 frequency limit exceed' })
    }
  );
  assert.equal(rateRes.ok, false);
  assert.equal(rateRes.abortedReason, 'RATE_LIMIT');
});

test('indexCraftFolders maps nested Craft folder hierarchy and buildRemoteCommand safely quotes args', () => {
  const map = indexCraftFolders([
    {
      id: 'ke-id',
      name: 'ke',
      folders: [{ id: 'toi-id', name: 'TOI', folders: [] }]
    }
  ]);
  assert.equal(map.get('ROOT::ke'), 'ke-id');
  assert.equal(map.get('ke-id::TOI'), 'toi-id');

  const cmd = buildRemoteCommand(['--dry-run', '--source', "a'b"]);
  assert.match(cmd, /lark-sync-tree\.mjs/);
  assert.match(cmd, /'a'\\''b'/);
});
