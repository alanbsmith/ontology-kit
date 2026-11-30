import assert from "node:assert/strict";
import { cpSync, existsSync, readdirSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createServer } from "../src/server.ts";
import { installSkills, listSkills, main, type Ask } from "../src/skills-cli.ts";
import { LUMEN, lumen, tempDir } from "./helpers.ts";

const BUNDLED = path.join(import.meta.dirname, "..", "skills");

/** Runs `okb-mcp skills ...` in-process and returns what it printed. */
async function skills(args: string[], env: Record<string, string | undefined> = {}, io: { ask?: Ask; interactive?: boolean; now?: () => Date } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  console.log = (...a) => void out.push(a.join(" "));
  console.error = (...a) => void err.push(a.join(" "));
  try {
    const code = await main(args, { interactive: false, ...io });
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

test("lists the bundled skill alone, and with a KB also the KB's own, labeled", async () => {
  const bare = await skills([]);
  assert.equal(bare.code, 0);
  assert.match(bare.out, /^query-kb \(bundled\): 1 file, /);
  assert.doesNotMatch(bare.out, /from the KB/);

  const withKb = await skills([LUMEN]);
  assert.equal(withKb.code, 0);
  assert.match(withKb.out, /^choosing-a-component \(from the KB\): 2 files, /m);
  assert.match(withKb.out, /query-kb \(bundled\)/);
  assert.match(withKb.out, /instructions its author wrote/);
});

test("--json prints the listing, and its digests are the ones skills/list returns", async () => {
  const r = await skills([LUMEN, "--json"]);
  const data = JSON.parse(r.out) as { skills: ReturnType<typeof listSkills> };
  assert.deepEqual(data.skills.map((s) => [s.name, s.source]), [["choosing-a-component", "kb"], ["query-kb", "bundled"]]);

  const server = createServer(lumen(), { skills: { kb: LUMEN } });
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const Result = z.looseObject({ skills: z.array(z.looseObject({ frontmatter: z.looseObject({ name: z.string() }), resources: z.array(z.looseObject({ uri: z.string(), digest: z.string(), size: z.number() })) })) });
  const served = Result.parse(await client.request({ method: "skills/list", params: {} }, Result));
  for (const s of data.skills) {
    const entry = served.skills.find((x) => x.frontmatter.name === s.name)!;
    assert.deepEqual(s.resources!.map((f) => [`skill://${s.name}/${f.path}`, f.digest, f.size]), entry.resources.map((f) => [f.uri, f.digest, f.size]));
    assert.equal(s.digest, entry.resources.find((f) => f.uri === `skill://${s.name}/SKILL.md`)!.digest);
    assert.equal(s.files, entry.resources.length);
  }
});

test("a broken KB skill is listed with its reason, exits 1, and doesn't hide the others", async () => {
  const kb = tempDir("okb-mcp-skills-cli-");
  cpSync(LUMEN, kb, { recursive: true });
  mkdirSync(path.join(kb, "skills", "broken"));
  writeFileSync(path.join(kb, "skills", "broken", "SKILL.md"), "no frontmatter\n");
  const r = await skills([kb]);
  assert.equal(r.code, 1);
  assert.match(r.out, /^broken \(from the KB\): invalid\. .*frontmatter/m);
  assert.match(r.out, /^query-kb \(bundled\)/m);
  const json = JSON.parse((await skills([kb, "--json"])).out) as { skills: { name: string; error?: string }[] };
  assert.ok(json.skills.find((s) => s.name === "broken")!.error);
});

test("install links by default, is a no-op the second time, and --copy replaces the link", async () => {
  const dir = tempDir("okb-mcp-skills-dir-");
  const first = await skills(["install", "--dir", dir]);
  assert.equal(first.code, 0);
  assert.match(first.out, /query-kb: linked/);
  const target = path.join(dir, "query-kb");
  assert.ok(lstatSync(target).isSymbolicLink());
  assert.equal(realpathSync(target), realpathSync(path.join(BUNDLED, "query-kb")));
  assert.match((await skills(["install", "--dir", dir])).out, /query-kb: already linked/);
  assert.equal((await skills(["status", "--dir", dir])).code, 0);

  const copy = await skills(["install", "--copy", "--dir", dir]);
  assert.match(copy.out, /query-kb: copied \(replaced linked to this package/);
  assert.ok(!lstatSync(target).isSymbolicLink());
  assert.equal(readFileSync(path.join(target, "SKILL.md"), "utf8"), readFileSync(path.join(BUNDLED, "query-kb", "SKILL.md"), "utf8"));
  assert.match((await skills(["install", "--copy", "--dir", dir])).out, /already copied/);
});

test("install refuses a foreign or edited folder without --force, changing nothing, and replaces it with --force", async () => {
  const dir = tempDir("okb-mcp-skills-dir-");
  mkdirSync(path.join(dir, "query-kb"));
  writeFileSync(path.join(dir, "query-kb", "mine.txt"), "mine");
  const refused = await skills(["install", "--dir", dir]);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /Nothing was changed/);
  assert.ok(existsSync(path.join(dir, "query-kb", "mine.txt")));
  assert.equal((await skills(["status", "--dir", dir])).code, 1);

  assert.match((await skills(["install", "--dir", dir, "--force"])).out, /query-kb: linked/);
  assert.ok(lstatSync(path.join(dir, "query-kb")).isSymbolicLink());

  // An edited copy at the right version is refused too.
  const copies = tempDir("okb-mcp-skills-dir-");
  await skills(["install", "--copy", "--dir", copies]);
  const md = path.join(copies, "query-kb", "SKILL.md");
  writeFileSync(md, `${readFileSync(md, "utf8")}\nedited\n`);
  assert.equal((await skills(["install", "--copy", "--dir", copies])).code, 2);
});

test("an older copy is replaced only with --force, so a copy the user added files to survives", async () => {
  const copies = tempDir("okb-mcp-skills-dir-");
  await skills(["install", "--copy", "--dir", copies]);
  const md = path.join(copies, "query-kb", "SKILL.md");
  writeFileSync(md, readFileSync(md, "utf8").replace(/\*\*Version [^*]+\.\*\*/, "**Version 0.0.1.**"));
  writeFileSync(path.join(copies, "query-kb", "notes.md"), "mine");
  assert.match((await skills(["status", "--dir", copies])).out, /out of date/);
  const refused = await skills(["install", "--copy", "--dir", copies]);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /Nothing was changed/);
  assert.equal(readFileSync(path.join(copies, "query-kb", "notes.md"), "utf8"), "mine");
  assert.match((await skills(["install", "--copy", "--dir", copies, "--force"])).out, /copied \(replaced a copy at version 0\.0\.1/);
  assert.ok(!existsSync(path.join(copies, "query-kb", "notes.md")));
});

test("a link to somewhere other than this package is replaced only with --force", async () => {
  const dir = tempDir("okb-mcp-skills-dir-");
  const mine = tempDir("okb-mcp-own-checkout-");
  writeFileSync(path.join(mine, "SKILL.md"), "mine");
  symlinkSync(mine, path.join(dir, "query-kb"), "junction");
  const refused = await skills(["install", "--dir", dir]);
  assert.equal(refused.code, 2);
  assert.equal(readlinkSync(path.join(dir, "query-kb")), mine);
  assert.match((await skills(["install", "--dir", dir, "--force"])).out, /query-kb: linked/);
  assert.equal(realpathSync(path.join(dir, "query-kb")), realpathSync(path.join(BUNDLED, "query-kb")));
  assert.ok(existsSync(path.join(mine, "SKILL.md")), "the user's folder is untouched");
});

test("install refuses the package's own skills folder, or a folder holding it, and leaves it untouched", async () => {
  const bundled = path.join(BUNDLED, "query-kb");
  const before = readFileSync(path.join(bundled, "SKILL.md"), "utf8");
  try {
  for (const dir of [BUNDLED, path.dirname(BUNDLED), path.join(tempDir("okb-mcp-alias-"), "alias")]) {
    if (dir.endsWith("alias")) symlinkSync(BUNDLED, dir, "junction");
    for (const args of [[], ["--copy"], ["--force"], ["--copy", "--force"]]) {
      const r = await skills(["install", "--dir", dir, ...args]);
      assert.equal(r.code, 2, `${dir} ${args}`);
      assert.match(r.err, /skills folder/);
    }
    const viaEnv = await skills(["install"], { OKB_SKILLS_DIR: dir });
    assert.equal(viaEnv.code, 2);
  }
  } finally {
    // A broken install would have replaced the bundled folder with a link to itself; put it back so later tests still run.
    if (lstatSync(bundled).isSymbolicLink() || !existsSync(path.join(bundled, "SKILL.md"))) {
      rmSync(bundled, { recursive: true, force: true });
      mkdirSync(bundled);
      writeFileSync(path.join(bundled, "SKILL.md"), before);
    }
  }
  assert.ok(lstatSync(path.join(BUNDLED, "query-kb")).isDirectory());
  assert.ok(!lstatSync(path.join(BUNDLED, "query-kb")).isSymbolicLink());
  assert.equal(readFileSync(path.join(BUNDLED, "query-kb", "SKILL.md"), "utf8"), before);
  assert.doesNotThrow(() => realpathSync(path.join(BUNDLED, "query-kb")));
});

test("OKB_SKILLS_DIR sets the folder, and --dir wins over it", async () => {
  const fromEnv = tempDir("okb-mcp-skills-env-");
  const r = await skills(["install"], { OKB_SKILLS_DIR: fromEnv });
  assert.ok(lstatSync(path.join(fromEnv, "query-kb")).isSymbolicLink());
  assert.ok(r.out.includes(realpathSync(fromEnv)) || r.out.includes(fromEnv));
  const other = tempDir("okb-mcp-skills-dir-");
  await skills(["install", "--dir", other], { OKB_SKILLS_DIR: fromEnv });
  assert.equal(readlinkSync(path.join(other, "query-kb")), path.join(BUNDLED, "query-kb"));
});

test("usage errors: an unknown flag for the form, extra arguments", async () => {
  assert.equal((await skills(["install", "--json"])).code, 2);
  assert.equal((await skills(["install", "extra"])).code, 2);
  assert.equal((await skills([LUMEN, "--copy"])).code, 2);
  assert.equal((await skills(["--help"])).code, 0);
});

test("a SKILL.md that is a folder is listed as an invalid skill, not a crash", async () => {
  const kb = tempDir("okb-mcp-skills-cli-");
  cpSync(LUMEN, kb, { recursive: true });
  mkdirSync(path.join(kb, "skills", "odd", "SKILL.md"), { recursive: true });
  writeFileSync(path.join(kb, "skills", "odd", "SKILL.md", "x.md"), "x");
  const r = await skills([kb]);
  assert.equal(r.code, 1);
  assert.match(r.out, /^odd \(from the KB\): invalid\. .*SKILL\.md.*isn't a file/m);
});

test("replacing an install leaves no staged or moved-aside entries, and the old one is gone", async () => {
  const dir = tempDir("okb-mcp-skills-dir-");
  await skills(["install", "--copy", "--dir", dir]);
  const md = path.join(dir, "query-kb", "SKILL.md");
  writeFileSync(md, readFileSync(md, "utf8").replace(/\*\*Version [^*]+\.\*\*/, "**Version 0.0.1.**"));
  assert.equal((await skills(["install", "--dir", dir, "--force"])).code, 0);
  assert.deepEqual(readdirSync(dir), ["query-kb"]);
  assert.ok(lstatSync(path.join(dir, "query-kb")).isSymbolicLink());
});

test("a live link whose path says 'no longer exists' still needs --force", async () => {
  const dir = tempDir("okb-mcp-skills-dir-");
  const base = tempDir("okb-mcp-trick-");
  const mine = path.join(base, "no longer exists");
  mkdirSync(mine);
  writeFileSync(path.join(mine, "SKILL.md"), "mine");
  symlinkSync(mine, path.join(dir, "query-kb"), "junction");
  const refused = await skills(["install", "--dir", dir]);
  assert.equal(refused.code, 2);
  assert.equal(readlinkSync(path.join(dir, "query-kb")), mine);
  // A link that really dangles is replaced without --force, as before.
  const dir2 = tempDir("okb-mcp-skills-dir-");
  symlinkSync(path.join(base, "gone"), path.join(dir2, "query-kb"), "junction");
  assert.equal((await skills(["install", "--dir", dir2])).code, 0);
});

test("install refuses a folder inside the package's own skills folder", async () => {
  const bundled = path.join(BUNDLED, "query-kb");
  const before = readFileSync(path.join(bundled, "SKILL.md"), "utf8");
  try {
    for (const dir of [bundled, path.join(bundled, "sub")]) {
      const r = await skills(["install", "--dir", dir]);
      assert.equal(r.code, 2, dir);
      assert.match(r.err, /skills folder/);
    }
  } finally {
    // A broken guard would have put a link inside the bundled skill; remove it so later tests still run.
    rmSync(path.join(bundled, "query-kb"), { recursive: true, force: true });
    rmSync(path.join(bundled, "sub"), { recursive: true, force: true });
  }
  assert.equal(readFileSync(path.join(bundled, "SKILL.md"), "utf8"), before);
  assert.ok(!existsSync(path.join(bundled, "query-kb")));
});

// ---------- asking before replacing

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

/** A skills folder, inside a parent whose `.backup` sibling the test can look at, holding an older copy of query-kb with a file of the user's. */
async function oldCopy() {
  const root = tempDir("okb-mcp-ask-");
  const dir = path.join(root, "skills");
  await skills(["install", "--copy", "--dir", dir]);
  const md = path.join(dir, "query-kb", "SKILL.md");
  writeFileSync(md, readFileSync(md, "utf8").replace(/\*\*Version [^*]+\.\*\*/, "**Version 0.0.1.**"));
  writeFileSync(path.join(dir, "query-kb", "notes.md"), "mine");
  return { root, dir, backup: path.join(root, "skills.backup", `query-kb-${STAMP}`) };
}

test("on a terminal, an older copy is shown with what differs, and 'y' replaces it and keeps it in the backup folder", async () => {
  const { dir, backup } = await oldCopy();
  const ask = answers("Y");
  const r = await skills(["install", "--copy", "--dir", dir], {}, { ask, interactive: true, now: NOW });
  assert.equal(r.code, 0);
  assert.equal(ask.asked.length, 1);
  assert.match(ask.asked[0], /query-kb: .*a copy at version 0\.0\.1/);
  assert.match(ask.asked[0], /Files that differ from the packaged skill: SKILL\.md/);
  assert.match(ask.asked[0], /Files only in the installed folder \(the packaged skill doesn't have them\): notes\.md/);
  assert.match(ask.asked[0], new RegExp(`kept in ${backup.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(ask.asked[0], /Replace it\? \(y\/N\) $/);
  assert.match(r.out, /copied \(replaced a copy at version 0\.0\.1/);
  assert.ok(r.out.includes(backup));
  assert.equal(readFileSync(path.join(backup, "notes.md"), "utf8"), "mine");
  assert.match(readFileSync(path.join(backup, "SKILL.md"), "utf8"), /Version 0\.0\.1\./);
  assert.ok(!existsSync(path.join(dir, "query-kb", "notes.md")));
  assert.deepEqual(readdirSync(dir), ["query-kb"], "nothing is left beside the skill, and the backup is not inside the skills folder");
});

test("'yes' in any case also continues", async () => {
  const { dir } = await oldCopy();
  assert.equal((await skills(["install", "--dir", dir], {}, { ask: answers(" Yes "), interactive: true, now: NOW })).code, 0);
  assert.ok(lstatSync(path.join(dir, "query-kb")).isSymbolicLink());
});

test("'n', an empty answer, anything else and end of input change nothing and exit 2", async () => {
  for (const answer of ["n", "", "no", "maybe", "yep", undefined]) {
    const { root, dir } = await oldCopy();
    const r = await skills(["install", "--dir", dir], {}, { ask: answers(answer), interactive: true, now: NOW });
    assert.equal(r.code, 2, String(answer));
    assert.match(r.err, /Nothing was changed/);
    assert.equal(readFileSync(path.join(dir, "query-kb", "notes.md"), "utf8"), "mine");
    assert.ok(!lstatSync(path.join(dir, "query-kb")).isSymbolicLink());
    assert.ok(!existsSync(path.join(root, "skills.backup")));
    assert.deepEqual(readdirSync(dir), ["query-kb"]);
  }
});

test("without a terminal it refuses, saying how to be asked or to force, and --force replaces and keeps a backup", async () => {
  const { dir, backup } = await oldCopy();
  const ask = answers("y");
  const refused = await skills(["install", "--dir", dir], {}, { ask, interactive: false, now: NOW });
  assert.equal(refused.code, 2);
  assert.match(refused.err, /Nothing was changed/);
  assert.match(refused.err, /run okb-mcp skills install in a terminal to be asked, or pass --force/);
  assert.equal(ask.asked.length, 0, "it never asks without a terminal");
  assert.equal(readFileSync(path.join(dir, "query-kb", "notes.md"), "utf8"), "mine");

  const forced = await skills(["install", "--dir", dir, "--force"], {}, { ask, interactive: false, now: NOW });
  assert.equal(forced.code, 0);
  assert.equal(readFileSync(path.join(backup, "notes.md"), "utf8"), "mine");
});

test("--force on a terminal doesn't ask", async () => {
  const { dir, backup } = await oldCopy();
  const ask = answers();
  assert.equal((await skills(["install", "--dir", dir, "--force"], {}, { ask, interactive: true, now: NOW })).code, 0);
  assert.equal(ask.asked.length, 0);
  assert.ok(existsSync(path.join(backup, "notes.md")));
});

test("nothing there, a current copy or link, and a dangling link are installed without asking", async () => {
  const ask = answers();
  const fresh = tempDir("okb-mcp-ask-");
  assert.equal((await skills(["install", "--dir", path.join(fresh, "skills")], {}, { ask, interactive: true })).code, 0);
  assert.equal((await skills(["install", "--copy", "--dir", path.join(fresh, "skills")], {}, { ask, interactive: true })).code, 0, "a link to this package becomes a copy");
  assert.equal((await skills(["install", "--dir", path.join(fresh, "skills")], {}, { ask, interactive: true })).code, 0, "an identical copy becomes a link");
  const dangling = tempDir("okb-mcp-ask-");
  mkdirSync(path.join(dangling, "skills"));
  symlinkSync(path.join(dangling, "gone"), path.join(dangling, "skills", "query-kb"), "junction");
  assert.equal((await skills(["install", "--dir", path.join(dangling, "skills")], {}, { ask, interactive: true })).code, 0);
  assert.equal(ask.asked.length, 0);
  assert.ok(!existsSync(path.join(fresh, "skills.backup")), "an identical copy loses nothing, so it gets no backup");
});

test("a link to somewhere else is asked about, and replacing it needs no backup", async () => {
  const root = tempDir("okb-mcp-ask-");
  const dir = path.join(root, "skills");
  mkdirSync(dir);
  const mine = tempDir("okb-mcp-own-checkout-");
  writeFileSync(path.join(mine, "SKILL.md"), "mine");
  symlinkSync(mine, path.join(dir, "query-kb"), "junction");
  const ask = answers("y");
  const r = await skills(["install", "--dir", dir], {}, { ask, interactive: true, now: NOW });
  assert.equal(r.code, 0);
  assert.match(ask.asked[0], /linked to .*not to this package/);
  assert.match(ask.asked[0], /a link needs no backup|isn't touched/);
  assert.match(ask.asked[0], /Files that differ from the packaged skill: SKILL\.md/);
  assert.ok(!existsSync(path.join(root, "skills.backup")));
  assert.equal(realpathSync(path.join(dir, "query-kb")), realpathSync(path.join(BUNDLED, "query-kb")));
  assert.ok(existsSync(path.join(mine, "SKILL.md")), "the user's folder is untouched");
});

test("a folder that isn't our skill is asked about and moved to the backup folder", async () => {
  const root = tempDir("okb-mcp-ask-");
  const dir = path.join(root, "skills");
  mkdirSync(path.join(dir, "query-kb"), { recursive: true });
  writeFileSync(path.join(dir, "query-kb", "mine.txt"), "mine");
  const ask = answers("y");
  assert.equal((await skills(["install", "--dir", dir], {}, { ask, interactive: true, now: NOW })).code, 0);
  assert.match(ask.asked[0], /Files only in the installed folder \(the packaged skill doesn't have them\): mine\.txt/);
  assert.match(ask.asked[0], /Files only in the packaged skill \(missing from the installed one\): SKILL\.md/);
  assert.equal(readFileSync(path.join(root, "skills.backup", `query-kb-${STAMP}`, "mine.txt"), "utf8"), "mine");
});

test("`status` is unchanged by the prompt: it never asks and reports the same", async () => {
  const { dir } = await oldCopy();
  const ask = answers();
  const r = await skills(["status", "--dir", dir], {}, { ask, interactive: true });
  assert.equal(r.code, 1);
  assert.match(r.out, /query-kb: out of date, a copy at version 0\.0\.1/);
  assert.match(r.out, /Run okb-mcp skills install to fix this/);
  assert.equal(ask.asked.length, 0);
});

test("with several skills, every check runs first and a 'no' for the second leaves the first untouched", async () => {
  const source = tempDir("okb-mcp-fake-skills-");
  for (const n of ["a-skill", "b-skill"]) {
    mkdirSync(path.join(source, n));
    writeFileSync(path.join(source, n, "SKILL.md"), `---\nname: ${n}\ndescription: x\n---\n**Version 1.0.0.** ${n}\n`);
  }
  const root = tempDir("okb-mcp-ask-");
  const dir = path.join(root, "skills");
  for (const n of ["a-skill", "b-skill"]) {
    mkdirSync(path.join(dir, n), { recursive: true });
    writeFileSync(path.join(dir, n, "SKILL.md"), `---\nname: ${n}\ndescription: x\n---\n**Version 0.9.0.** old ${n}\n`);
  }
  const ask = answers("y", "n");
  await assert.rejects(installSkills(dir, { source, ask, interactive: true, now: NOW }), /Nothing was changed/);
  assert.equal(ask.asked.length, 2, "asked once per skill");
  assert.match(ask.asked[0], /a-skill/);
  assert.match(ask.asked[1], /b-skill/);
  for (const n of ["a-skill", "b-skill"]) assert.match(readFileSync(path.join(dir, n, "SKILL.md"), "utf8"), /old/);
  assert.ok(!existsSync(path.join(root, "skills.backup")));
  assert.deepEqual(readdirSync(dir).sort(), ["a-skill", "b-skill"]);

  const yes = answers("y", "y");
  const lines = await installSkills(dir, { source, copy: true, ask: yes, interactive: true, now: NOW });
  assert.equal(lines.length, 2);
  assert.deepEqual(readdirSync(path.join(root, "skills.backup")).sort(), [`a-skill-${STAMP}`, `b-skill-${STAMP}`]);
});

test("a refusal without a terminal names every skill and changes nothing, even the ones that were fine", async () => {
  const source = tempDir("okb-mcp-fake-skills-");
  for (const n of ["a-skill", "b-skill"]) {
    mkdirSync(path.join(source, n));
    writeFileSync(path.join(source, n, "SKILL.md"), `---\nname: ${n}\ndescription: x\n---\n**Version 1.0.0.** ${n}\n`);
  }
  const dir = path.join(tempDir("okb-mcp-ask-"), "skills");
  mkdirSync(path.join(dir, "b-skill"), { recursive: true });
  writeFileSync(path.join(dir, "b-skill", "mine.txt"), "mine");
  await assert.rejects(installSkills(dir, { source, interactive: false }), /Nothing was changed/);
  assert.ok(!existsSync(path.join(dir, "a-skill")));
});
