import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  cleanEntryMarkdown,
  detectRemoteAbortReason,
  diffDocEntries,
  getCooldownStatus,
  isWeekendInTimezone,
  parseFeishuDocSections,
  renderPendingDiffMarkdown,
  runCheck,
  runPublish,
  runSeed,
  syncDirectoryMirror,
  upsertSource,
} from "../../lib/skills/leo-article-relay/scripts/lark-doc-diff.mjs";

const SAMPLE_FEISHU_MD = `<title>示例持续更新单文档</title>

<callout emoji="📄">导语说明</callout>

# 公告区

没有二级标题的公告，不计入条目。

# 海报类

## 东方手绘风格双重曝光海报

\`\`\`Plain Text
主体为东方人物剪影，内部展开山海云气。
\`\`\`

## 建筑手绘/速写式知识图

\`\`\`Markdown
请创作建筑师手稿。
## 一、核心气质
在代码块内部，不应切分为新条目！
## 二、风格要求
也不应切分！
\`\`\`

# 脑洞类

## **摹字帖版**

<grid>
<column width-ratio="0.500000">
生成唐楷临摹字帖
</column>
<column width-ratio="0.500000">
![AI自动描述v1：米黄色宣纸](https://feishu.cn/file/Abc123456)
</column>
</grid>

## 极简提示词

<grid>
<column width-ratio="0.500000">
## 工笔画书签
生成一系列工笔画书签的设计稿
![图片描述](https://feishu.cn/file/Def654321)
</column>
<column width-ratio="0.500000">
## 明信片
设计一张跨界联名明信片
<img src="Xyz111" alt="随机描述"/>
</column>
</grid>
`;

test("parseFeishuDocSections handles code fences, empty wrappers, bold titles, and strips image alt-text", () => {
  const parsed = parseFeishuDocSections(SAMPLE_FEISHU_MD);
  assert.equal(parsed.docTitle, "示例持续更新单文档");
  assert.deepEqual(
    parsed.entries.map((e) => `${e.category}::${e.title}`),
    [
      "海报类::东方手绘风格双重曝光海报",
      "海报类::建筑手绘/速写式知识图",
      "脑洞类::摹字帖版",
      "脑洞类::工笔画书签",
      "脑洞类::明信片",
    ]
  );

  const sketch = parsed.entries.find((e) => e.title === "建筑手绘/速写式知识图");
  assert.ok(sketch.cleanText.includes("## 一、核心气质"));

  const altTextMutated = SAMPLE_FEISHU_MD.replace("AI自动描述v1：米黄色宣纸", "AI自动描述v2：完全不同的自动描述");
  const parsed2 = parseFeishuDocSections(altTextMutated);
  assert.equal(
    parsed.entries.find((e) => e.title === "摹字帖版").contentHash,
    parsed2.entries.find((e) => e.title === "摹字帖版").contentHash
  );
  assert.equal(cleanEntryMarkdown("<grid><column><p>测试正文</p><figure><source/></figure></column></grid>"), "测试正文");
});

test("diffDocEntries detects added, modified, removed, and unchanged sections", () => {
  const base = parseFeishuDocSections(SAMPLE_FEISHU_MD);
  const prevIndex = Object.fromEntries(base.entries.map((e) => [e.key, e]));

  const nextMd =
    SAMPLE_FEISHU_MD.replace("生成一系列工笔画书签的设计稿", "生成六款传统色工笔画书签设计稿，含小篆题名").replace(
      '## 明信片\n设计一张跨界联名明信片\n<img src="Xyz111" alt="随机描述"/>',
      ""
    ) + "\n# 信息图\n\n## 彩色粉笔板书\n\n```Plain Text\n16:9 黑色黑板与彩色粉笔手绘信息图\n```\n";

  const next = parseFeishuDocSections(nextMd);
  const diff = diffDocEntries(prevIndex, next.entries);

  assert.equal(diff.added.length, 1);
  assert.equal(diff.added[0].title, "彩色粉笔板书");
  assert.equal(diff.modified.length, 1);
  assert.equal(diff.modified[0].title, "工笔画书签");
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.removed[0].title, "明信片");
  assert.equal(diff.unchanged.length, 3);

  const md = renderPendingDiffMarkdown({
    sourceId: "sample-doc",
    docTitle: next.docTitle,
    objEditTime: "1799999999",
    revisionId: 42,
    updatedAt: "2026-12-15T00:00:00Z",
    diff,
  });
  assert.ok(md.includes("### [新增] [信息图] 彩色粉笔板书"));
  assert.ok(md.includes("### [修改] [脑洞类] 工笔画书签"));
  assert.ok(md.includes("[脑洞类] 明信片"));
});

test("cooldown, weekend, and remote abort reason detection", () => {
  const now = Date.parse("2026-12-15T10:00:00+08:00");
  assert.equal(getCooldownStatus("2026-12-14T10:00:00+08:00", 60, now).inCooldown, true);
  assert.equal(getCooldownStatus("2026-12-12T10:00:00+08:00", 60, now).inCooldown, false);

  assert.equal(isWeekendInTimezone(new Date("2026-12-19T12:00:00+08:00"), "Asia/Shanghai"), true);
  assert.equal(isWeekendInTimezone(new Date("2026-12-15T12:00:00+08:00"), "Asia/Shanghai"), false);

  assert.equal(detectRemoteAbortReason("zsh:1: lark-cli: command not found"), "PREFLIGHT_FAILED");
  assert.equal(detectRemoteAbortReason("auth token expired, please login"), "AUTH_EXPIRED");
  assert.equal(detectRemoteAbortReason("HTTP 429 rate limit exceeded"), "RATE_LIMIT");
  assert.equal(detectRemoteAbortReason("ssh: connect to host box: Connection refused"), "SSH_ERROR");
});

test("multi-source registry, two-phase seed -> check -> publish lifecycle, and mirror deploy", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-doc-diff-test-"));
  const prevEnv = process.env.LARK_DOC_DIFF_DIR;
  process.env.LARK_DOC_DIFF_DIR = tmpDir;

  try {
    upsertSource({
      id: "demo-prompts",
      name: "Demo Prompts",
      docUrl: "https://example.feishu.cn/wiki/DemoToken123",
      host: "remote-box",
      minIntervalHours: 60,
      skipWeekends: false,
    });

    const v1File = path.join(tmpDir, "v1.md");
    const v2File = path.join(tmpDir, "v2.md");
    fs.writeFileSync(v1File, SAMPLE_FEISHU_MD, "utf8");
    fs.writeFileSync(
      v2File,
      SAMPLE_FEISHU_MD + "\n# 信息图\n\n## 彩色粉笔板书\n\n```Plain Text\n黑板彩色粉笔信息图\n```\n",
      "utf8"
    );

    const seeded = await runSeed({
      source: "demo-prompts",
      fromFile: v1File,
      objEditTime: "1001",
      revisionId: 10,
      skipRemoteMeta: true,
    });
    assert.equal(seeded.ok, true);
    assert.equal(seeded.trackedEntries, 5);

    const skipped = await runCheck({ source: "demo-prompts", noJitter: true });
    assert.equal(skipped.status, "SKIPPED");
    assert.equal(skipped.reason, "COOLDOWN");

    let remoteCalls = 0;
    const mockSameMeta = async () => {
      remoteCalls++;
      return {
        stdout: JSON.stringify({
          ok: true,
          data: { title: "Demo", obj_edit_time: "1001", updated_at: "2026-12-15T00:00:00Z" },
        }),
        stderr: "",
      };
    };
    const unchanged = await runCheck({
      source: "demo-prompts",
      noJitter: true,
      minIntervalHours: 0,
      runRemoteCommand: mockSameMeta,
    });
    assert.equal(unchanged.status, "UNCHANGED");
    assert.equal(unchanged.reason, "UNCHANGED_META");
    assert.equal(remoteCalls, 1);

    const changed = await runCheck({ source: "demo-prompts", fromFile: v2File });
    assert.equal(changed.status, "HAS_CHANGES");
    assert.equal(changed.summary.added, 1);
    assert.ok(fs.existsSync(changed.pendingDiffPath));

    const pendingReuse = await runCheck({ source: "demo-prompts", noJitter: true });
    assert.equal(pendingReuse.status, "HAS_CHANGES");
    assert.equal(pendingReuse.fromPending, true);

    // Publish without repo config still advances pending baseline cleanly
    const pubRes = await runPublish({ source: "demo-prompts" });
    assert.equal(pubRes.ok, true);
    assert.equal(pubRes.stateUpdated, true);

    const src = path.join(tmpDir, "src");
    const dst = path.join(tmpDir, "dst");
    fs.mkdirSync(path.join(src, "references"), { recursive: true });
    fs.mkdirSync(dst, { recursive: true });
    fs.writeFileSync(path.join(src, "SKILL.md"), "# skill", "utf8");
    fs.writeFileSync(path.join(src, "references", "cookbook.md"), "# book", "utf8");
    fs.writeFileSync(path.join(dst, "stale.txt"), "old", "utf8");

    const mirrorRes = syncDirectoryMirror(src, dst);
    assert.equal(mirrorRes.copiedFiles, 2);
    assert.equal(mirrorRes.removedEntries, 1);
    assert.equal(fs.existsSync(path.join(dst, "stale.txt")), false);
  } finally {
    if (prevEnv === undefined) delete process.env.LARK_DOC_DIFF_DIR;
    else process.env.LARK_DOC_DIFF_DIR = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
