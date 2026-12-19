import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SkillInstaller } from "../../lib/session-sync/skill-installer.mjs";

test("reporting coach is discoverable and ships its UI, sources and training guides", (t) => {
  const name = "leo-hb-pl";
  const source = path.resolve(import.meta.dirname, "../../lib/skills", name);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "leo-coach-test-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const installed = path.join(homeDir, ".agents/skills", name);
  SkillInstaller.installBaseSkill(installed, name);

  const { allSkills } = SkillInstaller.buildLibrarySnapshot({ homeDir });
  const matches = allSkills.filter((s) => s.name === name);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, name);
  assert.equal(matches[0].installed, true);
  assert.equal(matches[0].managed, true);
  assert.equal(matches[0].category, "career");
  const files = [
    "SKILL.md",
    "agents/openai.yaml",
    "references/methods.md",
    "references/practice.md",
    "references/progress.md",
  ];
  for (const file of files) {
    assert.deepEqual(fs.readFileSync(path.join(installed, file)), fs.readFileSync(path.join(source, file)));
  }
});
