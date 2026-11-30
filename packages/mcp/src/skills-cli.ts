// The `okb-mcp skills` subcommands: list the skills the server can serve, install the bundled ones, check what's installed.
// Reads skills with `skills.ts`, so the numbers are the ones the server serves. It doesn't use okb, which installs its own skills.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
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
      --force          replace what's there when it isn't a link to this package: a folder that isn't this
                       skill, a copy (older or edited, since a copy can't be told from one you changed), or a
                       link to somewhere else, such as your own checkout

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

function inspect(name: string, dir: string): Report {
  const target = path.join(dir, name);
  const source = path.join(BUNDLED_SKILLS_DIR, name);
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

/** Whether install must not replace this without `--force`: anything that isn't missing, current, or a dangling link. */
function needsForce(r: Report): boolean {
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

function bundledNames(): string[] {
  return readdirSync(BUNDLED_SKILLS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(path.join(BUNDLED_SKILLS_DIR, e.name, "SKILL.md"))).map((e) => e.name).sort();
}

export function skillsStatus(dir: string): Report[] {
  return bundledNames().map((n) => inspect(n, path.resolve(dir)));
}

/** Installs the bundled skills. Checks everything first, so a refusal changes nothing. Returns one line per skill. */
export function installSkills(dirOption: string, opts: { copy?: boolean; force?: boolean } = {}): string[] {
  const dir = path.resolve(dirOption);
  const want = opts.copy ? "copy" : "link";
  refuseOwnFolder(dir);
  const before = bundledNames().map((n) => inspect(n, dir));
  const refused = before.filter((r) => needsForce(r) && !opts.force);
  if (refused.length) {
    const why = refused.map((r) => `  ${r.path}: ${r.detail}`).join("\n");
    const them = refused.length === 1 ? "it" : "them";
    throw new OkbMcpError(`Not installing: ${refused.length === 1 ? "this isn't" : "these aren't"} this package's to replace.\n${why}\nNothing was changed. Move ${them} away, or run okb-mcp skills install --force to delete ${them} and put the ${want === "copy" ? "copies" : "links"} in place.`);
  }
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  for (const r of before) {
    const source = path.join(BUNDLED_SKILLS_DIR, r.name);
    const verb = want === "copy" ? "copied" : "linked";
    if (r.state === "current" && r.how === want) {
      lines.push(`${r.name}: already ${verb}, version ${r.version}`);
      continue;
    }
    const tmp = path.join(dir, `.${r.name}.okb-mcp-${process.pid}`);
    rmSync(tmp, { recursive: true, force: true });
    if (want === "copy") cpSync(source, tmp, { recursive: true });
    else symlinkSync(source, tmp, "junction");
    if (r.state === "missing") renameSync(tmp, r.path);
    else {
      // Move the old one aside, activate the new one, then delete the old: an interruption leaves one of them in place, never neither.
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
      rmSync(old, { recursive: true, force: true }); // on a link this removes the link, not its target
    }
    lines.push(`${r.name}: ${verb}${r.state === "missing" ? "" : ` (replaced ${r.detail})`}`);
  }
  return lines;
}

// ---------- entry point

/** Runs a `skills` subcommand and returns the exit code: 0 on success, 1 for an invalid or missing skill, 2 on a usage error or refusal. */
export async function main(argv: string[]): Promise<number> {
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
      const lines = installSkills(dir, { copy: values.copy, force: values.force });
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
      if (reports.some((r) => r.state !== "current")) console.log("Run okb-mcp skills install to fix this. It needs --force to replace a copy or a link to somewhere else.");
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
