import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SKILL_DIR = path.join(ROOT, "lib", "skills", "leo-ppt-brief");
const read = (rel) => fs.readFileSync(path.join(SKILL_DIR, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(SKILL_DIR, rel));

test("leo-ppt-brief SKILL.md has valid frontmatter, size budget and links all modules/profiles/templates", () => {
  const s = read("SKILL.md");
  assert.match(s, /^---\r?\nname: leo-ppt-brief\r?\ndescription: .+/);
  assert.ok(Buffer.byteLength(s, "utf8") <= 15 * 1024, "SKILL.md exceeds 15KB");
  assert.doesNotMatch(s, /C:\\Users\\xtea|\/Users\/pa\//);

  const requiredFiles = [
    "config.yaml",
    "CHANGELOG.md",
    "README.md",
    "profiles/annual-review.md",
    "profiles/written-review.md",
    "profiles/promotion-defense.md",
    "profiles/probation-review.md",
    "profiles/quarterly-review.md",
    "profiles/executive-briefing.md",
    "modules/intake.md",
    "modules/organizing.md",
    "modules/sections.md",
    "modules/speech.md",
    "modules/quality.md",
    "templates/brief-template.md",
    "templates/speech-template.md",
    "references/methodology.md",
    "references/question-bank.md",
    "references/verbs-and-phrases.md",
    "references/faq.md",
    "references/profile-authoring.md",
    "examples/example-transform.md",
    "examples/example-weak-data.md",
  ];
  for (const rel of requiredFiles) {
    assert.ok(exists(rel), `missing ${rel}`);
    if (rel !== "README.md") {
      assert.ok(s.includes(rel) || s.includes(path.basename(rel)), `SKILL.md should index ${rel}`);
    }
  }
});

test("profiles and methodology maintain consistent page order and extensible structure", () => {
  const annual = read("profiles/annual-review.md");
  const idxAi = annual.indexOf("AI 探索");
  const idxRetro = annual.indexOf("问题与复盘");
  const idxGrowth = annual.indexOf("能力成长");
  const idxPlan = annual.indexOf("下阶段规划");
  assert.ok(idxAi > 0 && idxAi < idxRetro && idxRetro < idxGrowth && idxGrowth < idxPlan);

  const cheatsheet = read("references/methodology.md");
  const cAi = cheatsheet.indexOf("AI 探索");
  const cRetro = cheatsheet.indexOf("问题与复盘");
  const cGrowth = cheatsheet.indexOf("能力成长");
  const cPlan = cheatsheet.indexOf("下阶段规划");
  assert.ok(cAi > 0 && cAi < cRetro && cRetro < cGrowth && cGrowth < cPlan);

  const config = read("config.yaml");
  assert.match(config, /default:\s*"annual-review"/);
  assert.match(config, /target_skill:\s*"leo-ppt-router"/);
});

test("leo-ppt-brief defines clean handoff to leo-ppt-router and omits hardcoded 2025 python-pptx script", () => {
  assert.ok(!exists("scripts/build_shuzhi.py"), "stale hardcoded PPTX script should not be bundled");
  assert.match(read("SKILL.md"), /leo-ppt-router/);
  assert.match(read("modules/quality.md"), /leo-ppt-router/);
  assert.match(read("templates/brief-template.md"), /leo-ppt-router/);
});

test("leo-ppt-brief is registered in managed-catalog.json and leaves leo-debrief-performance-master untouched", () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "lib", "skills", "managed-catalog.json"), "utf8"));
  const entry = catalog.skills.find((i) => i.name === "leo-ppt-brief");
  assert.ok(entry, "leo-ppt-brief catalog entry missing");
  assert.equal(entry.id, "leo-ppt-brief");
  assert.equal(entry.category, "creative");
  assert.equal(entry.featured, true);
  assert.equal(entry.managed, true);
  assert.ok(entry.tags.includes("ppt"));
  assert.ok(entry.tags.includes("brief"));

  assert.ok(
    fs.existsSync(path.join(ROOT, "lib", "skills", "leo-debrief-performance-master", "SKILL.md")),
    "leo-debrief-performance-master should remain untouched per Option B",
  );
});

test("leo-ppt-brief supports written-review profile, bottom-up drafting order and anti-manual guardrails", () => {
  const written = read("profiles/written-review.md");
  assert.match(written, /written-review/);
  assert.match(written, /开篇定调/);
  assert.match(written, /禁止写成“产品功能说明书”/);

  const sections = read("modules/sections.md");
  assert.match(sections, /先重点项目，再回写概览/);
  assert.match(sections, /严禁写成产品功能说明书/);
  assert.match(sections, /禁止用“效果待验证”作为整段收尾/);

  const quality = read("modules/quality.md");
  assert.match(quality, /主体性检查/);
  assert.match(quality, /收尾强度检查/);
  assert.match(quality, /职责转型/);

  const intake = read("modules/intake.md");
  assert.match(intake, /written-review\.md/);
});
