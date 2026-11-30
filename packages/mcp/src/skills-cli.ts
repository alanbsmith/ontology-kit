// The `okb-mcp skills` subcommands: list the skills the server can serve, install the bundled ones, check what's installed.
// Reads skills with `skills.ts`, so the numbers are the ones the server serves. It doesn't use okb, which installs its own skills.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import path from "node:path";
import { parseArgs } from "node:util";
import { OkbMcpError } from "./errors.ts";
import { BUNDLED_SKILLS_DIR, isLinkedSkillsRoot, KB_SKILLS_FOLDER, loadSkill, type Skill } from "./skills.ts";

const USAGE = `Usage: okb-mcp skills [<ontology-folder>] [--json]
       okb-mcp skills install [--dir <folder>] [--copy] [--force]
       okb-mcp skills status [--dir <folder>] [--json]

  okb-mcp skills [<ontology-folder>]
      Lists the skills the server can serve: the bundled ones, and with a folder also the ones in its
      skills/ folder. Those are instructions the KB's author wrote, and the server serves them only with
      --skills all. Shows each one's source, file count, size, the digest of its SKILL.md and its
      description. A skill that fails the server's checks is listed with the reason, and the exit code is 1.

  okb-mcp skills install
      Puts the bundled skills (today query-kb) where Claude Code and Cursor load them from, for a host
      that doesn't support the MCP skills extension. It never installs a KB's own skills. By default each
      skill is a link to the folder in this package, so updating the package updates the skill.
      --dir <folder>   the skills folder (default $OKB_SKILLS_DIR, else ~/.claude/skills)
      --copy           copy the folders instead of linking to them
      --force          replace without asking (for scripts and CI)
      If something other than a link to this package is there (an older or edited copy, a folder that isn't
      this skill, a link to somewhere else), it shows what it found and which files differ, and asks
      "Replace it? (y/N)". Only y or yes continues; the old folder is moved to <skills folder>.backup/
      (a link needs no backup). Without a terminal it refuses unless you pass --force.

  okb-mcp skills status
      Says for each bundled skill whether it's installed and whether its version matches this package.
      Exits 1 when one is missing or out of date.
`;

const SUBCOMMANDS = ["install", "status"];

/** Where skills go when `--dir` isn't given: `$OKB_SKILLS_DIR`, else `~/.claude/skills`, as `okb skills install` does. */
export function defaultSkillsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.OKB_SKILLS_DIR || path.join(homedir(), ".claude", "skills");
}

// ---------- list

export interface SkillListing {
  name: string;
  source: "bundled" | "kb";
  /** Why the server would refuse it; the other fields are then absent. */
  error?: string;
  files?: number;
  bytes?: number;
  /** The digest of SKILL.md, as `skills/list` reports it. */
  digest?: string;
  description?: string;
  /** Every file with its digest and size, as `skills/list` reports them. */
  resources?: { path: string; digest: string; size: number }[];
}

function listing(skill: Skill, source: "bundled" | "kb"): SkillListing {
  const main = skill.files.find((f) => f.uri === skill.uri)!;
  return {
    name: skill.name,
    source,
    files: skill.files.length,
    bytes: skill.files.reduce((n, f) => n + f.size, 0),
    digest: main.digest,
    description: String(skill.frontmatter.description).trim(),
    resources: skill.files.map((f) => ({ path: f.uri.slice(`skill://${skill.name}/`.length), digest: f.digest, size: f.size })),
  };
}

/** The bundled skills and, for a KB folder, each skill in its `skills/` folder. A broken KB skill is listed with its reason. */
export function listSkills(kb?: string): SkillListing[] {
  const out: SkillListing[] = [];
  const bundled = new Set<string>();
  for (const e of readdirSync(BUNDLED_SKILLS_DIR, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const skill = loadSkill(path.join(BUNDLED_SKILLS_DIR, e.name)); // a broken bundled skill is a bug in the package, so let it throw
    bundled.add(skill.name);
    out.push(listing(skill, "bundled"));
  }
  if (kb) {
    const dir = path.join(kb, KB_SKILLS_FOLDER);
    if (isLinkedSkillsRoot(dir)) {
      out.push({ name: KB_SKILLS_FOLDER, source: "kb", error: `${dir} is a symbolic link. The ${KB_SKILLS_FOLDER}/ folder has to be a real folder inside the KB.` });
    } else if (existsSync(dir)) {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith(".")) continue;
        const where = path.join(dir, e.name);
        try {
          if (!e.isDirectory() || lstatSync(where).isSymbolicLink()) throw new OkbMcpError(`${where} isn't a skill folder. ${KB_SKILLS_FOLDER}/ holds only folders, one per skill.`);
          const skill = loadSkill(where);
          if (bundled.has(skill.name)) throw new OkbMcpError(`The KB's skill "${skill.name}" has the name of a skill the server bundles. Rename its folder and \`name\`.`);
          out.push(listing(skill, "kb"));
        } catch (err) {
          if (!(err instanceof OkbMcpError)) throw err;
          out.push({ name: e.name, source: "kb", error: err.message });
        }
      }
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const size = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KiB`);

function describeListing(l: SkillListing): string[] {
  const label = l.source === "bundled" ? "bundled" : "from the KB";
  if (l.error) return [`${l.name} (${label}): invalid. ${l.error}`];
  return [`${l.name} (${label}): ${l.files} file${l.files === 1 ? "" : "s"}, ${size(l.bytes!)}, SKILL.md ${l.digest}`, `  ${l.description}`];
}

// ---------- install and status

/** The version a skill says it is: its `**Version X.Y.Z.**` line. */
function versionOf(dir: string): string | undefined {
  try {
    return /^\*\*Version ([^\s*]+?)\.\*\*/m.exec(readFileSync(path.join(dir, "SKILL.md"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

function tree(dir: string, base = ""): string[] {
  return readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(dir, path.join(base, e.name)) : [path.join(base, e.name)])).sort();
}

function sameTree(a: string, b: string): boolean {
  const fa = tree(a);
  const fb = tree(b);
  return fa.length === fb.length && fa.every((f, i) => f === fb[i] && readFileSync(path.join(a, f)).equals(readFileSync(path.join(b, f))));
}

/**
 * - `current`: installed, at this package's version and files.
 * - `stale`: a link elsewhere, a broken link, or a copy at another version. Only a broken link is replaced without `--force`.
 * - `modified`: a copy at this version whose files differ.
 * - `foreign`: something that isn't this skill. Install leaves it alone unless told to `--force`.
 * - `missing`: not installed.
 */
type State = "current" | "stale" | "modified" | "foreign" | "missing";

interface Report {
  name: string;
  path: string;
  state: State;
  how?: "link" | "copy";
  version?: string;
  /** A link whose target is gone: the one stale case that is safe to replace without `--force`. */
  dangling?: boolean;
  detail: string;
}

function inspect(name: string, dir: string, from: string): Report {
  const target = path.join(dir, name);
  const source = path.join(from, name);
  const want = versionOf(source);
  let st;
  try {
    st = lstatSync(target);
  } catch {
    return { name, path: target, state: "missing", detail: "not installed" };
  }
  if (st.isSymbolicLink()) {
    const to = path.resolve(dir, readlinkSync(target));
    if (!existsSync(target)) return { name, path: target, state: "stale", how: "link", dangling: true, detail: `a link to ${to}, which no longer exists (an update moved the package?)` };
    if (realpathSync(target) === realpathSync(source)) return { name, path: target, state: "current", how: "link", version: want, detail: `linked to this package, version ${want}` };
    return { name, path: target, state: "stale", how: "link", version: versionOf(target), detail: `linked to ${to}, not to this package` };
  }
  const found = st.isDirectory() ? versionOf(target) : undefined;
  if (!found) return { name, path: target, state: "foreign", detail: st.isDirectory() ? "a folder that isn't this package's skill" : "a file, not a skill folder" };
  if (found !== want) return { name, path: target, state: "stale", how: "copy", version: found, detail: `a copy at version ${found}, this package is ${want}` };
  if (!sameTree(target, source)) return { name, path: target, state: "modified", how: "copy", version: found, detail: `a copy at version ${found} whose files differ from this package's` };
  return { name, path: target, state: "current", how: "copy", version: found, detail: `a copy of this package's skill, version ${want}` };
}

/** Whether install must ask before replacing this: anything that isn't missing, current, or a dangling link. */
function needsAsk(r: Report): boolean {
  if (r.state === "foreign" || r.state === "modified") return true;
  return r.state === "stale" && !r.dangling;
}

/** `realpathSync` that also works for a folder that doesn't exist yet: the real path of its nearest existing ancestor, plus the rest. */
function realpathLoose(p: string): string {
  const rest: string[] = [];
  let cur = path.resolve(p);
  while (!existsSync(cur) && path.dirname(cur) !== cur) {
    rest.unshift(path.basename(cur));
    cur = path.dirname(cur);
  }
  return path.join(realpathSync(cur), ...rest);
}

/** Refuses a skills folder that is, or holds, this package's own `skills/` folder: installing there would replace the bundled skill with a link to itself. */
function refuseOwnFolder(dir: string): void {
  const real = realpathLoose(dir);
  const bundled = realpathSync(BUNDLED_SKILLS_DIR);
  if (real === bundled || bundled.startsWith(real + path.sep) || real.startsWith(bundled + path.sep)) {
    const what = real === bundled ? "this package's own skills folder" : real.startsWith(bundled + path.sep) ? `inside this package's own skills folder (${bundled})` : `a folder that holds this package's own skills folder (${bundled})`;
    throw new OkbMcpError(`${dir} is ${what}, so installing there would replace or break the bundled skills. Choose another skills folder with --dir.`);
  }
}

function bundledNames(from: string): string[] {
  return readdirSync(from, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(path.join(from, e.name, "SKILL.md"))).map((e) => e.name).sort();
}

export function skillsStatus(dir: string): Report[] {
  return bundledNames(BUNDLED_SKILLS_DIR).map((n) => inspect(n, path.resolve(dir), BUNDLED_SKILLS_DIR));
}

/** Gives the answer to a question, or `undefined` when the input ended. Tests pass their own. */
export type Ask = (question: string) => Promise<string | undefined>;

/** Asks on the terminal, with `node:readline`. */
export const terminalAsk: Ask = (question) =>
  new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on("close", () => {
      if (!answered) resolve(undefined);
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
  });

export interface InstallOptions {
  copy?: boolean;
  force?: boolean;
  /** Where answers come from. The default reads the terminal. */
  ask?: Ask;
  /** Whether there is a person to ask. The default is that both stdin and stdout are terminals. */
  interactive?: boolean;
  /** The clock for the backup folder's name. */
  now?: () => Date;
  /** The folder holding the skills to install. The default is this package's own; tests use another. */
  source?: string;
}

/** Files that differ, only in the installed folder, only in the packaged one. */
function compare(found: string, source: string): { differ: string[]; onlyOld: string[]; onlyNew: string[] } {
  const old = tree(found);
  const now = tree(source);
  return {
    differ: old.filter((f) => now.includes(f) && !readFileSync(path.join(found, f)).equals(readFileSync(path.join(source, f)))),
    onlyOld: old.filter((f) => !now.includes(f)),
    onlyNew: now.filter((f) => !old.includes(f)),
  };
}

/** Where a replaced folder is kept: a sibling of the skills folder, since a host loads every folder in it that has a SKILL.md. */
const backupRoot = (dir: string) => `${dir}.backup`;
const stamp = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");

/** Moves `from` to `to`, copying when they are on different filesystems. */
function moveTo(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** What the person sees before the question: what is there, how it differs, what would change and what is kept. */
function explain(r: Report, source: string, want: "copy" | "link", backup: string | undefined): string {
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
 * Installs the bundled skills. Checks everything first, so a refusal or a "no" changes nothing. Something that would be replaced and might
 * lose something (an older or edited copy, a folder that isn't this skill, a link to somewhere else) is shown and the person is asked,
 * once per skill. Without a terminal it is refused unless `force`. A replaced folder is kept in `<dir>.backup/`. Returns one line per skill.
 */
export async function installSkills(dirOption: string, opts: InstallOptions = {}): Promise<string[]> {
  const dir = path.resolve(dirOption);
  const want = opts.copy ? "copy" : "link";
  const from = opts.source ?? BUNDLED_SKILLS_DIR;
  const interactive = opts.interactive ?? (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY));
  const ask = opts.ask ?? terminalAsk;
  const at = stamp((opts.now ?? (() => new Date()))());
  refuseOwnFolder(dir);
  const before = bundledNames(from).map((n) => inspect(n, dir, from));
  const toAsk = before.filter(needsAsk);
  const backups = new Map<string, string>();
  for (const r of toAsk) if (!lstatSync(r.path).isSymbolicLink()) backups.set(r.name, path.join(backupRoot(dir), `${r.name}-${at}`));
  if (toAsk.length && !opts.force) {
    if (!interactive) {
      const why = toAsk.map((r) => `  ${r.path}: ${r.detail}`).join("\n");
      const them = toAsk.length === 1 ? "it" : "them";
      throw new OkbMcpError(`Not installing: ${toAsk.length === 1 ? "this isn't" : "these aren't"} this package's to replace.\n${why}\nNothing was changed. Move ${them} away, run okb-mcp skills install in a terminal to be asked, or pass --force to replace ${them} and put the ${want === "copy" ? "copies" : "links"} in place. A replaced folder is kept in ${backupRoot(dir)}.`);
    }
    for (const r of toAsk) {
      const answer = await ask(`${explain(r, path.join(from, r.name), want, backups.get(r.name))}\nReplace it? (y/N) `);
      if (!/^\s*(y|yes)\s*$/i.test(answer ?? "")) throw new OkbMcpError(`Not installing: the answer for ${r.name} wasn't y. Nothing was changed.`);
    }
  }
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  for (const r of before) {
    const source = path.join(from, r.name);
    const verb = want === "copy" ? "copied" : "linked";
    if (r.state === "current" && r.how === want) {
      lines.push(`${r.name}: already ${verb}, version ${r.version}`);
      continue;
    }
    const tmp = path.join(dir, `.${r.name}.okb-mcp-${process.pid}`);
    rmSync(tmp, { recursive: true, force: true });
    if (want === "copy") cpSync(source, tmp, { recursive: true });
    else symlinkSync(source, tmp, "junction");
    let kept = "";
    if (r.state === "missing") renameSync(tmp, r.path);
    else {
      // Move the old one aside, activate the new one, then dispose of the old: an interruption leaves one of them in place, never neither.
      // Renaming a link moves the link, not its target.
      const old = path.join(dir, `.${r.name}.okb-mcp-old-${process.pid}`);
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
        kept = `; the old one is kept in ${backup}`;
      } else rmSync(old, { recursive: true, force: true }); // on a link this removes the link, not its target
    }
    lines.push(`${r.name}: ${verb}${r.state === "missing" ? "" : ` (replaced ${r.detail}${kept})`}`);
  }
  return lines;
}

// ---------- entry point

/** Runs a `skills` subcommand and returns the exit code: 0 on success, 1 for an invalid or missing skill, 2 on a usage error or refusal. */
export async function main(argv: string[], io: Pick<InstallOptions, "ask" | "interactive" | "now"> = {}): Promise<number> {
  const sub = SUBCOMMANDS.includes(argv[0] ?? "") ? argv[0] : undefined;
  const args = sub ? argv.slice(1) : argv;
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { dir: { type: "string" }, copy: { type: "boolean" }, force: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    });
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.error(USAGE);
    return 0;
  }
  const flagsFor = { install: ["dir", "copy", "force"], status: ["dir", "json"], list: ["json"] }[sub ?? "list"]!;
  const stray = Object.keys(values).filter((k) => k !== "help" && !flagsFor.includes(k));
  if (stray.length || positionals.length > (sub ? 0 : 1)) {
    console.error(`${stray.length ? `--${stray[0]} doesn't go with ${sub ? `skills ${sub}` : "skills"}.` : "Too many arguments."}\n\n${USAGE}`);
    return 2;
  }
  try {
    if (!sub) {
      const kb = positionals[0] ? path.resolve(positionals[0]) : undefined;
      if (kb && !existsSync(kb)) throw new OkbMcpError(`${kb} doesn't exist.`);
      const skills = listSkills(kb);
      if (values.json) console.log(JSON.stringify({ skills }, null, 2));
      else {
        for (const l of skills) for (const line of describeListing(l)) console.log(line);
        if (skills.some((l) => l.source === "kb")) {
          console.log("\nThe KB's own skills are instructions its author wrote. The server serves them only with --skills all, so use that only for a KB you trust.");
        } else if (kb) console.log(`\nThe KB has no skills of its own in ${path.join(kb, KB_SKILLS_FOLDER)}.`);
      }
      return skills.some((l) => l.error) ? 1 : 0;
    }
    const dir = values.dir ?? defaultSkillsDir();
    if (sub === "install") {
      const lines = await installSkills(dir, { copy: values.copy, force: values.force, ...io });
      console.log(`Skills in ${path.resolve(dir)}`);
      for (const l of lines) console.log(`  ${l}`);
      console.log("Start a new session so the host loads them. The bundled skills only: a KB's own skills aren't installed.");
      return 0;
    }
    const reports = skillsStatus(dir);
    if (values.json) console.log(JSON.stringify({ dir: path.resolve(dir), skills: reports }, null, 2));
    else {
      console.log(`Skills in ${path.resolve(dir)}`);
      const label: Record<State, string> = { current: "up to date", stale: "out of date", modified: "modified", foreign: "not this skill", missing: "not installed" };
      for (const r of reports) console.log(`  ${r.name}: ${label[r.state]}${r.state === "missing" ? "" : `, ${r.detail}`}`);
      if (reports.some((r) => r.state !== "current")) console.log("Run okb-mcp skills install to fix this. It asks before replacing a copy or a link to somewhere else; scripts pass --force.");
    }
    return reports.every((r) => r.state === "current") ? 0 : 1;
  } catch (err) {
    if (err instanceof OkbMcpError) {
      console.error(err.message);
      return 2;
    }
    throw err;
  }
}
