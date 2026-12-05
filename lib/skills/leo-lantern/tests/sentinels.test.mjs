import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import syncFs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  parseSentinelArgs,
  loadArchivedIds,
  findFactsJsonInDir
} from "../recipes/sentinels/lib/sentinel-base.mjs";
import { runOrchestrator } from "../recipes/sentinels/lib/orchestrator-base.mjs";

describe("sentinel-base and orchestrator-base", () => {
  test("parseSentinelArgs supports --mode / -m and standard flags", () => {
    const origArgv = process.argv;
    try {
      process.argv = [
        "node",
        "sentinel.mjs",
        "--mode", "promo",
        "-a", "/tmp/archive.md",
        "-n", "12",
        "-o", "/tmp/out",
        "--only", "linuxdo",
        "--json"
      ];
      const parsed = parseSentinelArgs({ defaultLimit: 8, defaultMode: "tech" });
      assert.equal(parsed.mode, "promo");
      assert.equal(parsed.archive, "/tmp/archive.md");
      assert.equal(parsed.limit, 12);
      assert.equal(parsed.out, "/tmp/out");
      assert.equal(parsed.extra.only, "linuxdo");
      assert.equal(parsed.jsonOutput, true);
    } finally {
      process.argv = origArgv;
    }
  });

  test("loadArchivedIds extracts LINUX DO topic IDs safely across repeated calls", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sentinel-test-"));
    try {
      const archivePath = path.join(tmpDir, "archive.md");
      await fs.writeFile(
        archivePath,
        [
          "- [帖子1](https://linux.do/t/topic/3305156)",
          "- [帖子2](https://linux.do/t/douyin-open-cli/3301234)"
        ].join("\n"),
        "utf8"
      );

      const regex = /https:\/\/linux\.do\/t\/(?:[^\/\s)\]]+\/)?(\d+)/g;
      const first = loadArchivedIds(archivePath, regex);
      const second = loadArchivedIds(archivePath, regex);

      assert.equal(first.has("3305156"), true);
      assert.equal(first.has("3301234"), true);
      assert.equal(second.has("3305156"), true);
      assert.equal(second.has("3301234"), true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("findFactsJsonInDir reads topics field from linuxdo-source output", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sentinel-facts-"));
    try {
      const subDir = path.join(tmpDir, "2026-12-05-news");
      await fs.mkdir(subDir, { recursive: true });
      await fs.writeFile(
        path.join(subDir, "帖子事实.json"),
        JSON.stringify({ metadata: { source: "linux.do" }, topics: [{ id: "101", title: "Test" }] }),
        "utf8"
      );

      const loaded = await findFactsJsonInDir(tmpDir);
      assert.equal(loaded?.topics?.length, 1);
      assert.equal(loaded?.topics?.[0]?.id, "101");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("runOrchestrator aggregates sequential children, isolates failures, and deduplicates", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "orchestrator-test-"));
    const origArgv = process.argv;
    try {
      const childX = path.join(tmpDir, "child-x.mjs");
      const childLd = path.join(tmpDir, "child-ld.mjs");
      const childFail = path.join(tmpDir, "child-fail.mjs");
      const outDir = path.join(tmpDir, "merged-out");

      await fs.writeFile(
        childX,
        `
        import fs from "node:fs";
        import path from "node:path";
        const idx = process.argv.indexOf("--out");
        const out = process.argv[idx + 1];
        fs.writeFileSync(path.join(out, "帖子事实.json"), JSON.stringify({
          metadata: { totalRaw: 2, alreadyArchivedCount: 1, newCandidateCount: 1 },
          tweets: [{ id: "9001", url: "https://x.com/u/status/9001", author: { name: "Alice", handle: "@alice" }, rawText: "X promo" }]
        }));
        console.log(JSON.stringify({ totalRaw: 2, alreadyArchivedCount: 1, newCandidateCount: 1 }));
        `,
        "utf8"
      );

      await fs.writeFile(
        childLd,
        `
        import fs from "node:fs";
        import path from "node:path";
        const idx = process.argv.indexOf("--out");
        const out = process.argv[idx + 1];
        fs.writeFileSync(path.join(out, "帖子事实.json"), JSON.stringify({
          metadata: { totalRaw: 3, alreadyArchivedCount: 1, newCandidateCount: 1 },
          tweets: [{ id: "3305156", channel: "news", title: "抖音 CLI 发布", url: "https://linux.do/t/topic/3305156", author: "neo", rawContent: "很好用" }]
        }));
        console.log(JSON.stringify({ totalRaw: 3, alreadyArchivedCount: 1, newCandidateCount: 1 }));
        `,
        "utf8"
      );

      await fs.writeFile(childFail, `process.exit(1);`, "utf8");

      process.argv = ["node", "orch.mjs", "--out", outDir, "--limit", "5"];
      await runOrchestrator({
        name: "Test Orchestrator",
        defaultLimit: 5,
        children: [
          { key: "fail", name: "Failing Child", script: childFail, platform: "x" },
          { key: "x", name: "X Child", script: childX, platform: "x" },
          { key: "linuxdo", name: "LINUX DO Child", script: childLd, platform: "linux.do" }
        ]
      });

      const merged = JSON.parse(syncFs.readFileSync(path.join(outDir, "帖子事实.json"), "utf8"));
      assert.equal(merged.metadata.newCandidateCount, 2);
      assert.equal(merged.items.length, 2);
      assert.equal(merged.items[0].sourcePlatform, "x");
      assert.equal(merged.items[1].sourcePlatform, "linux.do");

      const md = syncFs.readFileSync(path.join(outDir, "帖子事实.md"), "utf8");
      assert.match(md, /\[X 社交前哨\]/);
      assert.match(md, /\[LINUX DO · news\] 抖音 CLI 发布/);
    } finally {
      process.argv = origArgv;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("sentinel scripts pass node --check syntax validation", () => {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    const files = [
      "recipes/linuxdo-source.mjs",
      "recipes/sentinels/lib/sentinel-base.mjs",
      "recipes/sentinels/lib/orchestrator-base.mjs",
      "recipes/sentinels/linuxdo-sentinel.mjs",
      "recipes/sentinels/ai-agent-sentinel.mjs",
      "recipes/sentinels/ai-promo-sentinel.mjs"
    ];
    for (const rel of files) {
      const res = spawnSync("node", ["--check", path.join(root, rel)], { encoding: "utf8" });
      assert.equal(res.status, 0, `${rel} failed syntax check: ${res.stderr}`);
    }
  });
});
