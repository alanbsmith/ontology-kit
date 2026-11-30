import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, beforeEach, describe, it } from "node:test";
import { MetaKB } from "../src/metakb.ts";
import { PACKAGED_SKILLS_DIR, defaultSkillsDir, installSkills, packagedSkills, skillsStatus, type Ask, type InstallOptions } from "../src/skills.ts";

const CLI = join(dirname(dirname(fileURLToPath(import.meta.url))), "src", "cli.ts");
const META = MetaKB.get().version;
const NAMES = ["build-domain-kb-from-docs", "ontology-coach", "ontology-maintainer", "ontology-review", "ontology-signoff"];

const roots: string[] = [];
let dir = "";
beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "okb-skills-test-"));
  roots.push(root);
  dir = join(root, "skills");
});
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

/** Installs without a terminal unless a test says otherwise. */
const install = (o: Partial<InstallOptions> = {}) => installSkills({ dir, metaVersion: META, interactive: false, ...o });

const states = () => Object.fromEntries(skillsStatus({ dir, metaVersion: META }).skills.map((s) => [s.name, s.state]));
/** An answer source for tests: gives the answers in order (undefined is end of input) and keeps the questions. */
function answers(...given: (string | undefined)[]): Ask & { asked: string[] } {
  const ask = (async (q: string) => {
    ask.asked.push(q);
    return given.shift();
  }) as Ask & { asked: string[] };
  ask.asked = [];
  return ask;
}
const NOW = () => new Date(Date.UTC(2026, 10, 30, 15, 30, 0));
const STAMP = "20261130T153000Z";

const all = (state: string) => Object.fromEntries(NAMES.map((n) => [n, state]));

describe("okb skills", () => {
  it("finds the packaged skills, each stating the meta-KB version", async () => {
    assert.deepEqual(packagedSkills(), NAMES);
    for (const n of NAMES) assert.match(readFileSync(join(PACKAGED_SKILLS_DIR, n, "SKILL.md"), "utf8"), new RegExp(`^\\*\\*Version ${META.replace(/\./g, "\\.")}\\.\\*\\*`, "m"));
  });

  it("takes the folder from OKB_SKILLS_DIR, else ~/.claude/skills", async () => {
    assert.equal(defaultSkillsDir({ OKB_SKILLS_DIR: "/x/y" }), "/x/y");
    assert.match(defaultSkillsDir({}), /\.claude[\\/]skills$/);
  });

  it("reports missing skills, then links them and is idempotent", async () => {
    assert.deepEqual(states(), all("missing"));
    await install();
    assert.deepEqual(states(), all("current"));
    assert.ok(lstatSync(join(dir, "ontology-coach")).isSymbolicLink());
    assert.equal(readlinkSync(join(dir, "ontology-coach")), join(PACKAGED_SKILLS_DIR, "ontology-coach"));
    assert.match((await install()).lines.join("\n"), /already linked/);
  });

  it("copies with --copy, and switches between copies and links", async () => {
    await install({ copy: true });
    assert.ok(!lstatSync(join(dir, "ontology-review")).isSymbolicLink());
    assert.deepEqual(states(), all("current"));
    assert.equal(skillsStatus({ dir, metaVersion: META }).skills[0].how, "copy");
    await install();
    assert.ok(lstatSync(join(dir, "ontology-review")).isSymbolicLink());
    // Linking never deletes the packaged folder.
    assert.ok(existsSync(join(PACKAGED_SKILLS_DIR, "ontology-review", "SKILL.md")));
  });

  it("replaces an older copy, a broken link and a link into a different okb", async () => {
    await install({ copy: true });
    const coach = join(dir, "ontology-coach");
    writeFileSync(join(coach, "SKILL.md"), readFileSync(join(coach, "SKILL.md"), "utf8").replace(`Version ${META}`, "Version 0.1.0"));
    rmSync(join(dir, "ontology-review"), { recursive: true });
    symlinkSync(join(dir, "gone"), join(dir, "ontology-review"));
    const other = join(dir, "..", "other-okb", "build-domain-kb-from-docs");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "SKILL.md"), "---\nname: build-domain-kb-from-docs\ndescription: x\n---\n**Version 0.1.0.** old\n");
    rmSync(join(dir, "build-domain-kb-from-docs"), { recursive: true });
    symlinkSync(other, join(dir, "build-domain-kb-from-docs"));
    assert.deepEqual(states(), { "build-domain-kb-from-docs": "other-install", "ontology-coach": "stale", "ontology-maintainer": "current", "ontology-review": "broken-link", "ontology-signoff": "current" });
    const out = (await install({ interactive: true, ask: answers("y", "y") })).lines.join("\n");
    assert.match(out, /replaced a copy at version 0\.1\.0/);
    assert.match(out, /broken link/);
    assert.match(out, /different okb/);
    assert.deepEqual(states(), all("current"));
    assert.ok(existsSync(join(other, "SKILL.md")), "the other okb's folder is left alone");
  });

  it("refuses a folder that is not an okb skill, changes nothing, and replaces it only with --force", async () => {
    const mine = join(dir, "ontology-review");
    mkdirSync(mine, { recursive: true });
    writeFileSync(join(mine, "notes.txt"), "mine");
    await assert.rejects(install(), /Nothing was changed.*--force/s);
    assert.deepEqual(states(), { ...all("missing"), "ontology-review": "foreign" });
    assert.ok(!existsSync(join(dir, "ontology-coach")), "the other skills were not installed either");
    assert.equal(readFileSync(join(mine, "notes.txt"), "utf8"), "mine");
    assert.match((await install({ force: true })).lines.join("\n"), /replaced what was there/);
    assert.deepEqual(states(), all("current"));
    assert.ok(lstatSync(mine).isSymbolicLink());
  });

  it("treats an edited copy at the current version as modified and a plain file as foreign", async () => {
    await install({ copy: true });
    writeFileSync(join(dir, "ontology-coach", "extra.md"), "my notes");
    rmSync(join(dir, "ontology-review"), { recursive: true });
    writeFileSync(join(dir, "ontology-review"), "a file");
    assert.deepEqual(states(), { ...all("current"), "ontology-coach": "modified", "ontology-review": "foreign" });
    await assert.rejects(install(), /ontology-coach.*ontology-review/s);
  });

  it("a version that does not match this okb is stale, even when linked", async () => {
    await install();
    assert.deepEqual(Object.values(skillsStatus({ dir, metaVersion: "9.9.9" }).skills.map((s) => s.state)), ["stale", "stale", "stale", "stale", "stale"]);
  });

  it("works through the command line: install, status, exit codes and --json", async () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, OKB_SKILLS_DIR: "" } });
    const before = run("skills", "status", "--dir", dir);
    assert.equal(before.status, 1);
    assert.match(before.stdout, /not installed/);
    const done = run("skills", "install", "--dir", dir);
    assert.equal(done.status, 0);
    assert.match(done.stdout, /ontology-coach: linked/);
    const status = run("skills", "status", "--dir", dir, "--json");
    assert.equal(status.status, 0);
    assert.deepEqual(JSON.parse(status.stdout).skills.map((s: { state: string }) => s.state), ["current", "current", "current", "current", "current"]);
    assert.match(run("skills", "status", "--dir", dir).stdout, /linked to this okb, version \d/);
    const bad = run("skills", "nope");
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /Usage: okb skills install/);
    // OKB_SKILLS_DIR picks the folder when --dir is absent.
    const viaEnv = execFileSync(process.execPath, [CLI, "skills", "status"], { encoding: "utf8", env: { ...process.env, OKB_SKILLS_DIR: dir } });
    assert.match(viaEnv, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  // ---------- asking before replacing

  /** A copy of ontology-coach at an older version with a file of the user's, in a folder whose `.backup` sibling the test can look at. */
  async function oldCopy() {
    await install({ copy: true });
    const coach = join(dir, "ontology-coach");
    writeFileSync(join(coach, "SKILL.md"), readFileSync(join(coach, "SKILL.md"), "utf8").replace(`Version ${META}`, "Version 0.1.0"));
    writeFileSync(join(coach, "notes.md"), "mine");
    return { coach, backup: join(dirname(dir), "skills.backup", `ontology-coach-${STAMP}`) };
  }
  const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  it("on a terminal an older copy is shown with what differs, and 'y' replaces it and keeps it in the backup folder", async () => {
    const { backup } = await oldCopy();
    const ask = answers("Y");
    const lines = (await install({ interactive: true, ask, now: NOW })).lines.join("\n");
    assert.equal(ask.asked.length, 1);
    assert.match(ask.asked[0], /ontology-coach: .*a copy at version 0\.1\.0/);
    assert.match(ask.asked[0], /Files that differ from the packaged skill: SKILL\.md/);
    assert.match(ask.asked[0], /Files only in the installed folder \(the packaged skill doesn't have them\): notes\.md/);
    assert.match(ask.asked[0], new RegExp(`kept in ${escape(backup)}`));
    assert.match(ask.asked[0], /Replace it\? \(y\/N\) $/);
    assert.match(lines, new RegExp(`replaced a copy at version 0\\.1\\.0.*kept in ${escape(backup)}`));
    assert.equal(readFileSync(join(backup, "notes.md"), "utf8"), "mine");
    assert.match(readFileSync(join(backup, "SKILL.md"), "utf8"), /Version 0\.1\.0\./);
    assert.ok(lstatSync(join(dir, "ontology-coach")).isSymbolicLink());
    assert.ok(!existsSync(join(dir, "ontology-coach", "notes.md")));
    assert.deepEqual(readdirSync(dir).sort(), NAMES, "nothing is left beside the skills, and the backup is not inside the skills folder");
  });

  it("'yes' in any case continues", async () => {
    await oldCopy();
    await install({ interactive: true, ask: answers(" Yes "), now: NOW });
    assert.deepEqual(states(), all("current"));
  });

  it("'n', an empty answer, anything else and end of input change nothing and refuse", async () => {
    const { coach } = await oldCopy();
    for (const answer of ["n", "", "no", "maybe", "yep", undefined]) {
      await assert.rejects(install({ interactive: true, ask: answers(answer), now: NOW }), /Nothing was changed/);
      assert.equal(readFileSync(join(coach, "notes.md"), "utf8"), "mine");
      assert.ok(!existsSync(join(dirname(dir), "skills.backup")));
      assert.equal(states()["ontology-coach"], "stale");
    }
  });

  it("without a terminal it refuses, saying how to be asked or to force, and --force replaces and keeps a backup", async () => {
    const { backup } = await oldCopy();
    const ask = answers("y");
    await assert.rejects(install({ ask }), (e: Error) => /Nothing was changed/.test(e.message) && /run okb skills install in a terminal to be asked, or pass --force/.test(e.message));
    assert.equal(ask.asked.length, 0, "it never asks without a terminal");
    await install({ force: true, ask, now: NOW });
    assert.equal(readFileSync(join(backup, "notes.md"), "utf8"), "mine");
    assert.deepEqual(states(), all("current"));
  });

  it("--force on a terminal doesn't ask", async () => {
    const { backup } = await oldCopy();
    const ask = answers();
    await install({ force: true, interactive: true, ask, now: NOW });
    assert.equal(ask.asked.length, 0);
    assert.ok(existsSync(join(backup, "notes.md")));
  });

  it("nothing there, a current copy or link and a broken link are installed without asking, and no backup is made", async () => {
    const ask = answers();
    await install({ interactive: true, ask });
    await install({ interactive: true, ask, copy: true }); // a link to this okb becomes a copy
    await install({ interactive: true, ask }); // an identical copy becomes a link
    rmSync(join(dir, "ontology-review"));
    symlinkSync(join(dir, "gone"), join(dir, "ontology-review"));
    await install({ interactive: true, ask });
    assert.equal(ask.asked.length, 0);
    assert.deepEqual(states(), all("current"));
    assert.ok(!existsSync(join(dirname(dir), "skills.backup")));
  });

  it("a link to a different okb is asked about with its differing files, and replacing it needs no backup", async () => {
    await install();
    const other = join(dirname(dir), "other-okb", "ontology-coach");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "SKILL.md"), "---\nname: ontology-coach\ndescription: x\n---\n**Version 0.1.0.** old\n");
    rmSync(join(dir, "ontology-coach"));
    symlinkSync(other, join(dir, "ontology-coach"));
    const ask = answers("y");
    await install({ interactive: true, ask, now: NOW });
    assert.match(ask.asked[0], /linked to a different okb/);
    assert.match(ask.asked[0], /Files that differ from the packaged skill: SKILL\.md/);
    assert.match(ask.asked[0], /A link needs no backup/);
    assert.ok(!existsSync(join(dirname(dir), "skills.backup")));
    assert.ok(existsSync(join(other, "SKILL.md")), "the other okb's folder is left alone");
    assert.deepEqual(states(), all("current"));
  });

  it("a folder that isn't an okb skill is asked about, with its files listed, and moved to the backup folder", async () => {
    const mine = join(dir, "ontology-review");
    mkdirSync(mine, { recursive: true });
    writeFileSync(join(mine, "notes.txt"), "mine");
    const ask = answers("y");
    await install({ interactive: true, ask, now: NOW });
    assert.equal(ask.asked.length, 1);
    assert.match(ask.asked[0], /Files only in the installed folder \(the packaged skill doesn't have them\): notes\.txt/);
    assert.equal(readFileSync(join(dirname(dir), "skills.backup", `ontology-review-${STAMP}`, "notes.txt"), "utf8"), "mine");
    assert.deepEqual(states(), all("current"));
  });

  it("the file lists name the files that differ, are only installed, and are only packaged", async () => {
    const { coach } = await oldCopy();
    const packaged = readdirSync(join(PACKAGED_SKILLS_DIR, "ontology-coach"), { recursive: true, encoding: "utf8" });
    const extra = packaged.filter((f) => f !== "SKILL.md" && !lstatSync(join(PACKAGED_SKILLS_DIR, "ontology-coach", f)).isDirectory())[0];
    if (extra) rmSync(join(coach, extra));
    const ask = answers("n");
    await assert.rejects(install({ interactive: true, ask, now: NOW }));
    assert.match(ask.asked[0], /differ from the packaged skill: SKILL\.md\n/);
    assert.match(ask.asked[0], /only in the installed folder \(.*\): notes\.md\n/);
    if (extra) assert.match(ask.asked[0], new RegExp(`only in the packaged skill \\(.*\\): ${escape(extra)}\\n`));
  });

  it("a 'no' for the second of two skills leaves the first untouched, and each is asked once", async () => {
    for (const n of ["ontology-coach", "ontology-review"]) {
      mkdirSync(join(dir, n), { recursive: true });
      writeFileSync(join(dir, n, "mine.txt"), n);
    }
    const ask = answers("y", "n");
    await assert.rejects(install({ interactive: true, ask, now: NOW }), /Nothing was changed/);
    assert.equal(ask.asked.length, 2);
    assert.match(ask.asked[0], /ontology-coach/);
    assert.match(ask.asked[1], /ontology-review/);
    for (const n of ["ontology-coach", "ontology-review"]) assert.equal(readFileSync(join(dir, n, "mine.txt"), "utf8"), n);
    assert.ok(!existsSync(join(dir, "ontology-maintainer")), "skills that needed no question weren't installed either");
    assert.ok(!existsSync(join(dirname(dir), "skills.backup")));
  });

  it("`status` is unchanged: it never asks and reports the same", async () => {
    await oldCopy();
    const r = skillsStatus({ dir, metaVersion: META });
    assert.equal(r.skills.find((s) => s.name === "ontology-coach")!.state, "stale");
    assert.match(r.skills.find((s) => s.name === "ontology-coach")!.detail, /a copy at version 0\.1\.0/);
  });

  it("through the command line without a terminal: refuses with exit 2, then --force replaces and keeps a backup", async () => {
    await oldCopy();
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, OKB_SKILLS_DIR: "" } });
    const refused = run("skills", "install", "--copy", "--dir", dir);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /in a terminal to be asked, or pass --force/);
    const forced = run("skills", "install", "--copy", "--dir", dir, "--force");
    assert.equal(forced.status, 0);
    assert.match(forced.stdout, /skills\.backup[\\/]ontology-coach-\d{8}T\d{6}Z/);
    assert.equal(readdirSync(join(dirname(dir), "skills.backup")).length, 1);
  });
});
