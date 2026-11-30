/**
 * `okb skills install` and `okb skills status`: put the skills that ship in this package where Claude
 * Code and Cursor load them from (`~/.claude/skills/`), so they always match the okb that installed them.
 * Nothing here touches an ontology, so it is not one of the `ops`.
 */
import { cpSync, lstatSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OkbError } from "@ontology-kit/reader";

/** The skills in this package. From src/ and from dist/ the package root is one folder up. */
export const PACKAGED_SKILLS_DIR = join(dirname(dirname(fileURLToPath(import.meta.url))), "skills");

/** Where skills go when `--dir` is not given: `$OKB_SKILLS_DIR`, else `~/.claude/skills` (Cursor reads that folder too). */
export function defaultSkillsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.OKB_SKILLS_DIR || join(homedir(), ".claude", "skills");
}

/**
 * - `current`: installed, and the version matches this okb.
 * - `stale`: an okb skill of another version (a copy, or a link into an older or different okb).
 * - `modified`: a copy at this version whose files differ from the packaged ones.
 * - `other-install`: a link to a skill folder outside this package.
 * - `broken-link`: a link to a folder that no longer exists, usually after an update moved the package.
 * - `foreign`: something that is not an okb skill; install leaves it alone unless told to `--force`.
 * - `missing`: not installed.
 */
export type SkillState = "current" | "stale" | "modified" | "other-install" | "broken-link" | "foreign" | "missing";

export interface SkillReport {
  name: string;
  path: string;
  state: SkillState;
  /** How it is installed, when it is. */
  how?: "link" | "copy";
  /** The version line of the installed skill, when it has one. */
  version?: string;
  /** Where a link points. */
  linkTo?: string;
  /** One sentence for people. */
  detail: string;
}

export interface SkillsOptions {
  dir?: string;
  /** The meta-KB version the installed skills must state. */
  metaVersion: string;
}

/** The skill's name and the version it says it is, read from its SKILL.md; undefined when there is no readable SKILL.md. */
function readSkill(dir: string): { name?: string; version?: string } | undefined {
  let text: string;
  try {
    text = readFileSync(join(dir, "SKILL.md"), "utf8");
  } catch {
    return undefined;
  }
  return { name: /^---\n(?:.*\n)*?name:\s*(\S+)/.exec(text)?.[1], version: /^\*\*Version ([^\s*]+?)\.\*\*/m.exec(text)?.[1] };
}

function files(dir: string, base = ""): string[] {
  return readdirSync(join(dir, base), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir, join(base, e.name)) : [join(base, e.name)])).sort();
}

function sameTree(a: string, b: string): boolean {
  const fa = files(a);
  const fb = files(b);
  return fa.length === fb.length && fa.every((f, i) => f === fb[i] && readFileSync(join(a, f)).equals(readFileSync(join(b, f))));
}

/** The names of the skills this package carries. */
export function packagedSkills(): string[] {
  if (!existsSync(PACKAGED_SKILLS_DIR)) throw new OkbError(`This okb has no skills folder (looked in ${PACKAGED_SKILLS_DIR}). Reinstall @ontology-kit/okb.`);
  return readdirSync(PACKAGED_SKILLS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(PACKAGED_SKILLS_DIR, e.name, "SKILL.md"))).map((e) => e.name).sort();
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

function inspect(name: string, dir: string, metaVersion: string): SkillReport {
  const path = join(dir, name);
  const source = join(PACKAGED_SKILLS_DIR, name);
  const st = lstatOrUndefined(path);
  if (!st) return { name, path, state: "missing", detail: "not installed" };
  const versionNote = (v: string | undefined) => (v ? `version ${v}, this okb is ${metaVersion}` : `no version line, this okb is ${metaVersion}`);

  if (st.isSymbolicLink()) {
    const linkTo = resolve(dir, readlinkSync(path));
    if (!existsSync(path)) return { name, path, state: "broken-link", how: "link", linkTo, detail: `a link to ${linkTo}, which no longer exists (an update moved the package?)` };
    const found = readSkill(path);
    if (realpathSync(path) === realpathSync(source)) {
      const ok = found?.version === metaVersion;
      return { name, path, state: ok ? "current" : "stale", how: "link", version: found?.version, linkTo, detail: ok ? `linked to this okb, version ${metaVersion}` : `linked to this okb, but ${versionNote(found?.version)}` };
    }
    if (found?.name !== name) return { name, path, state: "foreign", how: "link", linkTo, detail: `a link to ${linkTo}, which is not the ${name} skill` };
    return { name, path, state: "other-install", how: "link", version: found.version, linkTo, detail: `linked to a different okb at ${linkTo} (${versionNote(found.version)})` };
  }

  const found = st.isDirectory() ? readSkill(path) : undefined;
  if (!found || found.name !== name || !found.version) return { name, path, state: "foreign", detail: st.isDirectory() ? "a folder that is not an okb skill" : "a file, not an okb skill folder" };
  if (found.version !== metaVersion) return { name, path, state: "stale", how: "copy", version: found.version, detail: `a copy at ${versionNote(found.version)}` };
  if (!sameTree(path, source)) return { name, path, state: "modified", how: "copy", version: found.version, detail: `a copy at version ${found.version} whose files differ from this okb's` };
  return { name, path, state: "current", how: "copy", version: found.version, detail: `a copy of this okb's skill, version ${metaVersion}` };
}

/** What is installed in the skills folder, for each skill this package carries. */
export function skillsStatus(opts: SkillsOptions): { dir: string; skills: SkillReport[] } {
  const dir = resolve(opts.dir ?? defaultSkillsDir());
  return { dir, skills: packagedSkills().map((n) => inspect(n, dir, opts.metaVersion)) };
}

/** Gives the answer to a question, or `undefined` when the input ended. Tests pass their own. */
export type Ask = (question: string) => Promise<string | undefined>;

/** Asks on the terminal, with `node:readline`. */
export const terminalAsk: Ask = (question) =>
  new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on("close", () => {
      if (!answered) done(undefined);
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      done(answer);
    });
  });

export interface InstallOptions extends SkillsOptions {
  /** Copy the folders instead of linking to them. */
  copy?: boolean;
  /** Replace without asking. */
  force?: boolean;
  /** Where answers come from. The default reads the terminal. */
  ask?: Ask;
  /** Whether there is a person to ask. The default is that both stdin and stdout are terminals. */
  interactive?: boolean;
  /** The clock for the backup folder's name. */
  now?: () => Date;
}

export interface InstallResult {
  dir: string;
  /** What happened to each skill, one sentence each. */
  lines: string[];
  /** Where each replaced folder was kept. */
  backups: string[];
}

/** Whether install must ask before replacing this: anything that isn't missing, current, a link to this okb or a broken link. */
function needsAsk(r: SkillReport): boolean {
  if (r.state === "foreign" || r.state === "modified" || r.state === "other-install") return true;
  return r.state === "stale" && r.how === "copy"; // a stale link into this okb loses nothing
}

/** Files that differ, only in the installed folder, only in the packaged one. */
function compare(found: string, source: string): { differ: string[]; onlyOld: string[]; onlyNew: string[] } {
  const old = files(found);
  const now = files(source);
  return {
    differ: old.filter((f) => now.includes(f) && !readFileSync(join(found, f)).equals(readFileSync(join(source, f)))),
    onlyOld: old.filter((f) => !now.includes(f)),
    onlyNew: now.filter((f) => !old.includes(f)),
  };
}

/** Where a replaced folder is kept: a sibling of the skills folder, since a host loads every folder in it that has a SKILL.md. */
const backupRoot = (dir: string) => `${dir}.backup`;
const stamp = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");

/** Moves `from` to `to`, copying when they are on different filesystems. */
function moveTo(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** What the person sees before the question: what is there, how it differs, what would change and what is kept. */
function explain(r: SkillReport, source: string, want: "copy" | "link", backup: string | undefined): string {
  const lines = [`${r.name}: ${r.path} is ${r.detail}.`];
  let looked: string | undefined;
  try {
    looked = lstatSync(r.path).isSymbolicLink() ? realpathSync(r.path) : r.path;
    if (!lstatSync(looked).isDirectory()) looked = undefined;
  } catch {
    looked = undefined;
  }
  if (looked) {
    const d = compare(looked, source);
    if (d.differ.length) lines.push(`  Files that differ from the packaged skill: ${d.differ.join(", ")}`);
    if (d.onlyOld.length) lines.push(`  Files only in the installed folder (the packaged skill doesn't have them): ${d.onlyOld.join(", ")}`);
    if (d.onlyNew.length) lines.push(`  Files only in the packaged skill (missing from the installed one): ${d.onlyNew.join(", ")}`);
    if (!d.differ.length && !d.onlyOld.length && !d.onlyNew.length) lines.push("  Its files are the same as the packaged skill's.");
  }
  lines.push(`  It would be replaced with ${want === "copy" ? "a copy of" : "a link to"} ${source}.`);
  lines.push(backup ? `  The old one is moved, not deleted, and kept in ${backup}.` : "  A link needs no backup: only the link is replaced, and what it points to isn't touched.");
  return lines.join("\n");
}

/**
 * Installs the packaged skills. Checks everything first, so a refusal or a "no" changes nothing. Something that would be replaced and might
 * lose something (an older or edited copy, a folder that isn't this skill, a link to somewhere else) is shown and the person is asked,
 * once per skill. Without a terminal it is refused unless `force`. A replaced folder is kept in `<dir>.backup/`.
 */
export async function installSkills(opts: InstallOptions): Promise<InstallResult> {
  const dir = resolve(opts.dir ?? defaultSkillsDir());
  const want = opts.copy ? "copy" : "link";
  const interactive = opts.interactive ?? (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY));
  const ask = opts.ask ?? terminalAsk;
  const at = stamp((opts.now ?? (() => new Date()))());
  const before = packagedSkills().map((n) => inspect(n, dir, opts.metaVersion));
  const toAsk = before.filter(needsAsk);
  const backups = new Map<string, string>();
  for (const r of toAsk) if (!lstatSync(r.path).isSymbolicLink()) backups.set(r.name, join(backupRoot(dir), `${r.name}-${at}`));

  if (toAsk.length && !opts.force) {
    if (!interactive) {
      const why = toAsk.map((r) => `  ${r.path}: ${r.detail}`).join("\n");
      const them = toAsk.length === 1 ? "it" : "them";
      throw new OkbError(`Not installing: ${toAsk.length === 1 ? "this isn't" : "these aren't"} this package's to replace.\n${why}\nNothing was changed. Move ${them} away, run okb skills install in a terminal to be asked, or pass --force to replace ${them} and put the ${want === "copy" ? "copies" : "links"} in place. A replaced folder is kept in ${backupRoot(dir)}.`);
    }
    for (const r of toAsk) {
      const answer = await ask(`${explain(r, join(PACKAGED_SKILLS_DIR, r.name), want, backups.get(r.name))}\nReplace it? (y/N) `);
      if (!/^\s*(y|yes)\s*$/i.test(answer ?? "")) throw new OkbError(`Not installing: the answer for ${r.name} wasn't y. Nothing was changed.`);
    }
  }

  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  const kept: string[] = [];
  for (const r of before) {
    const source = join(PACKAGED_SKILLS_DIR, r.name);
    if (r.state === "current" && r.how === want) {
      lines.push(`${r.name}: already ${want === "copy" ? "copied" : "linked"}, version ${opts.metaVersion}`);
      continue;
    }
    const tmp = join(dir, `.${r.name}.okb-${process.pid}`);
    rmSync(tmp, { recursive: true, force: true });
    if (want === "copy") cpSync(source, tmp, { recursive: true });
    else symlinkSync(source, tmp, "junction");
    let note = "";
    if (lstatOrUndefined(r.path)) {
      // Move the old one aside, activate the new one, then dispose of the old: an interruption leaves one of them in place, never neither.
      // Renaming a link moves the link, not its target.
      const old = join(dir, `.${r.name}.okb-old-${process.pid}`);
      rmSync(old, { recursive: true, force: true });
      renameSync(r.path, old);
      try {
        renameSync(tmp, r.path);
      } catch (err) {
        renameSync(old, r.path);
        rmSync(tmp, { recursive: true, force: true });
        throw err;
      }
      const backup = backups.get(r.name);
      if (backup) {
        moveTo(old, backup);
        kept.push(backup);
        note = `; the old one is kept in ${backup}`;
      } else rmSync(old, { recursive: true, force: true }); // on a link this removes the link, not its target
    } else renameSync(tmp, r.path);
    const verb = want === "copy" ? "copied" : "linked";
    const replaced: Record<SkillState, string> = {
      missing: "", current: ` (was ${r.how === "link" ? "a link" : "a copy"})`, stale: ` (replaced ${r.how === "link" ? "an old link" : `a copy at version ${r.version}`}${note})`,
      modified: ` (replaced a modified copy${note})`, "other-install": " (replaced a link to a different okb)", "broken-link": " (replaced a broken link)", foreign: ` (replaced what was there${note})`,
    };
    lines.push(`${r.name}: ${verb}${replaced[r.state]}`);
  }
  return { dir, lines, backups: kept };
}
