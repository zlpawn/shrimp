import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SKILL_PATH = path.join(ROOT, "lib", "skills", "leo-social-cli", "SKILL.md");

test("leo-social-cli installs the official Douyin CLI and hands off to its skill", () => {
  const skill = fs.readFileSync(SKILL_PATH, "utf8");
  const catalog = JSON.parse(
    fs.readFileSync(path.join(ROOT, "lib", "skills", "managed-catalog.json"), "utf8")
  );

  assert.match(skill, /^---\r?\nname: leo-social-cli\r?\ndescription: /);
  assert.match(skill, /https:\/\/lf-aihub\.douyinpic\.com\/obj\/developer\/douyin-open-cli\/install\.sh/);
  assert.match(skill, /https:\/\/lf-aihub\.douyinpic\.com\/obj\/developer\/douyin-open-cli\/install\.ps1/);
  assert.match(skill, /~\/\.agents\/skills\/douyin-open-cli\/SKILL\.md/);
  assert.match(skill, /douyin-open-cli self update/);
  assert.match(skill, /leo-lantern/);
  assert.doesNotMatch(skill, /auth login --begin/);
  assert.doesNotMatch(skill, /--max-time/);
  assert.doesNotMatch(skill, /video list/);

  const entry = catalog.skills.find((item) => item.id === "leo-social-cli");
  assert.ok(entry, "managed-catalog.json should register leo-social-cli");
  assert.equal(entry.name, "leo-social-cli");
  assert.equal(entry.managed, true);
  assert.equal(entry.requiresDaemon, false);
});
