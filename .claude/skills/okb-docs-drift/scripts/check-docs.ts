/**
 * Mechanical drift check for ontology-kit's hand-written docs.
 *
 *   node .claude/skills/okb-docs-drift/scripts/check-docs.ts [--json] [files...]
 *
 * Reads the docs (default: every hand-written markdown file) and reports anything
 * that names something that doesn't exist:
 *   - okb commands/subcommands and their --flags, checked against the command records in packages/okb/src/commands/
 *   - `pnpm <script>`, checked against the scripts in the root package.json and packages/okb/package.json
 *   - contributor commands that use npm (`npm run`, `npm ci`, `npm link`, `npm test`, `npm install`, `npx`): contributors use pnpm
 *   - repo paths (docs/..., sources/..., and packages/okb/{src,meta-kb,tests,examples,skills,bin}/... and packages/reader/{src,tests}/...; a bare src/... resolves inside packages/okb)
 *   - rule ids (hier-*, slot-*, naming-*, ...), checked against the compiled meta-KB
 *   - node and edge types in docs/FORMAT.md tables, checked against packages/okb/meta-kb/src/format.yaml
 *   - meta-KB counts ("55 rules", "34 glossary concepts") and versions ("meta-KB 2.3.0"),
 *     checked against packages/okb/meta-kb/data/manifest.json
 *   - brain/: the living files (every brain/*.md and brain/milestones/*.md) get every check above. Decision
 *     files (brain/decisions/*.md) keep their text, so a path in one that no longer exists is only a warning.
 *     A decision still marked `status: proposed` once it's on main (DRIFT_MAIN_REF, default origin/main) is a
 *     warning too: the owner accepts or rejects decisions in the milestone's last checklist item, before its PR merges.
 * Exit code 1 if anything but a warning is found. It can't judge prose; the skill covers that.
 * DRIFT_ROOT points the check at another tree (the tests use a temporary copy).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const ROOT = process.env.DRIFT_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
/** The okb package: the CLI, meta-KB, skills, examples and tests (repo-relative). */
const PKG = "packages/okb";
/** The tutorial sources (packages/okb/examples/<name>/tutorial-src/*.md); the generated pages next to them copy these. */
const TUTORIAL_SOURCES = existsSync(join(ROOT, PKG, "examples"))
  ? readdirSync(join(ROOT, PKG, "examples"), { withFileTypes: true }).flatMap((e) => {
      const dir = `${PKG}/examples/${e.name}/tutorial-src`;
      return e.isDirectory() && existsSync(join(ROOT, dir)) ? readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".md")).sort().map((f) => `${dir}/${f}`) : [];
    })
  : [];
/** Hand-written markdown directories (docs/getting-started, learn, build, reference): every .md file in each. */
const DOC_DIRS = ["docs/getting-started", "docs/learn", "docs/build", "docs/reference"];
const DIR_DOCS = DOC_DIRS.flatMap((dir) => (existsSync(join(ROOT, dir)) ? readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".md")).sort().map((f) => `${dir}/${f}`) : []));
/** The brain's living files (decisions are checked separately, as warnings). */
const BRAIN_DOCS = [...(existsSync(join(ROOT, "brain")) ? readdirSync(join(ROOT, "brain")).filter((f) => f.endsWith(".md")).sort().map((f) => `brain/${f}`) : []), ...(existsSync(join(ROOT, "brain/milestones")) ? readdirSync(join(ROOT, "brain/milestones")).filter((f) => f.endsWith(".md")).sort().map((f) => `brain/milestones/${f}`) : [])];
/** Decision records keep their text (only typos and supersession front matter change), so a stale path in one is a warning, not a failure. */
const BRAIN_DECISIONS = existsSync(join(ROOT, "brain/decisions")) ? readdirSync(join(ROOT, "brain/decisions")).filter((f) => f.endsWith(".md")).sort().map((f) => `brain/decisions/${f}`) : [];
const isDecision = (f: string) => /^brain\/decisions\/[^/]+\.md$/.test(f);
const DEFAULT_DOCS = [
  "README.md", "CONTRIBUTING.md", "CLAUDE.md", ...DIR_DOCS, "docs/CHANGELOG.md", "docs/FORMAT.md", "docs/EXTRACTION-PIPELINE.md", "docs/CODE-REVIEW.md", `${PKG}/meta-kb/README.md`, "sources/README.md", "packages/reader/README.md",
  `${PKG}/skills/ontology-coach/SKILL.md`, `${PKG}/skills/ontology-review/SKILL.md`, `${PKG}/skills/ontology-maintainer/SKILL.md`, `${PKG}/skills/ontology-signoff/SKILL.md`, `${PKG}/skills/build-domain-kb-from-docs/SKILL.md`, ...TUTORIAL_SOURCES,
  ".claude/skills/write-learn-page/SKILL.md", ".claude/skills/write-tutorial/SKILL.md",
  ...BRAIN_DOCS, ...BRAIN_DECISIONS,
];
/** pnpm commands and tool names that aren't package.json scripts. */
const PNPM_BUILTINS = new Set(["install", "i", "add", "remove", "update", "link", "unlink", "exec", "dlx", "run", "store", "list", "why", "tsc", "prettier", "ignored-builds", "approve-builds", "pack"]);
/** npm commands that contributors run, which should be pnpm. An `npm i -g` end-user install and a one-off `npx ontology-kit` run are fine. */
const NPM_CONTRIBUTOR = /\bnpm (?:run|ci|link|test|install|i|--prefix|exec)\b[^\n`]*|\bnpx\b[^\n`]*/g;
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

interface Problem {
  file: string;
  line: number;
  kind: "command" | "flag" | "npm-script" | "path" | "rule" | "format-type" | "count" | "version" | "status";
  message: string;
  /** A warning is reported but doesn't change the exit code. */
  severity: "error" | "warning";
}

/** The command records (packages/okb/src/commands/), read from the repo this script lives in, not DRIFT_ROOT. */
const { COMMANDS } = (await import(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", PKG, "src", "commands.ts"))) as typeof import("../../../../packages/okb/src/commands.ts");

/** okb command -> its subcommands and flags, from the command records. */
function cliSurface(): Map<string, { subs: Set<string>; flags: Set<string> }> {
  const out = new Map<string, { subs: Set<string>; flags: Set<string> }>();
  const own = (cmd: (typeof COMMANDS)[number]) => ({
    subs: new Set(cmd.forms.map((f) => f.sub).filter((s): s is string => !!s && !s.startsWith("--"))),
    flags: new Set(["C", "json", "help", "h", ...cmd.forms.flatMap((f) => [...Object.keys(f.options ?? {}), ...f.args.map((a) => a[0]).filter((n) => n.startsWith("--")).map((n) => n.slice(2))])]),
  });
  for (const cmd of COMMANDS) out.set(cmd.name, own(cmd));
  for (const cmd of COMMANDS) {
    // Everyday names (property, relationship) rewrite to another command, which takes its subcommands and flags too.
    if (!cmd.rewrite) continue;
    const mine = out.get(cmd.name)!;
    for (const probe of ["add", "property"]) {
      const target = out.get(cmd.rewrite([probe])[0]);
      for (const x of target?.subs ?? []) mine.subs.add(x);
      for (const x of target?.flags ?? []) mine.flags.add(x);
    }
  }
  return out;
}

function ruleKeys(): Set<string> {
  const nodes = JSON.parse(read(`${PKG}/meta-kb/data/nodes.json`)) as { type: string; key?: string }[];
  return new Set(nodes.filter((n) => n.type === "Rule" && n.key).map((n) => n.key!));
}

function formatTypes(): { nodes: Set<string>; edges: Set<string> } {
  const fmt = parseYaml(read(`${PKG}/meta-kb/src/format.yaml`)) as { nodeTypes: { name: string }[]; edgeTypes: { name: string }[] };
  return { nodes: new Set(fmt.nodeTypes.map((t) => t.name)), edges: new Set(fmt.edgeTypes.map((t) => t.name)) };
}

/** Meta-KB node counts by the words docs use for them. */
function metaCounts(): Map<string, number> {
  const { nodeCounts } = JSON.parse(read(`${PKG}/meta-kb/data/manifest.json`)) as { nodeCounts: Record<string, number> };
  return new Map([
    ["rules", nodeCounts.Rule], ["glossary concepts", nodeCounts.Concept], ["concepts", nodeCounts.Concept],
    ["principles", nodeCounts.Principle], ["decision guides", nodeCounts.Decision], ["steps", nodeCounts.Step],
  ]);
}
const COUNTS = metaCounts();
const META_VERSION = (JSON.parse(read(`${PKG}/meta-kb/data/manifest.json`)) as { version: string }).version;

const RULE_ID = /`((?:struct|hier|inst|slot|disjoint|naming|scope|doc|reuse|terms|prov)-[a-z0-9-]+)`/g;
const REPO_PATH = /(?<![\w./-])((?:packages\/[\w-]+\/)?(?:src|docs|meta-kb|tests|examples|skills|bin|sources|brain)\/[\w./*-]*[\w*])/g;

function checkFile(file: string, cli: ReturnType<typeof cliSurface>, rules: Set<string>, fmt: ReturnType<typeof formatTypes>, scripts: Set<string>): Problem[] {
  // A decision file is only checked for paths, and what it finds is a warning.
  const found = scan(file, cli, rules, fmt, scripts);
  if (!isDecision(file)) return found;
  const warnings = found.filter((p) => p.kind === "path").map((p) => ({ ...p, severity: "warning" as const }));
  if (/^status:\s*proposed\s*$/m.test(read(file)) && onMain(file))
    warnings.push({ file, line: 0, kind: "status", severity: "warning", message: `Still 'status: proposed' on ${MAIN_REF}; the owner accepts or rejects a decision in the milestone's last checklist item, before its PR to main merges (brain/README.md).` });
  return warnings;
}

/** The ref that counts as merged. Outside a git checkout, or if the ref is missing, nothing counts as merged. */
const MAIN_REF = process.env.DRIFT_MAIN_REF ?? "origin/main";
function onMain(file: string): boolean {
  return spawnSync("git", ["-C", ROOT, "cat-file", "-e", `${MAIN_REF}:${file}`], { stdio: "ignore" }).status === 0;
}

function scan(file: string, cli: ReturnType<typeof cliSurface>, rules: Set<string>, fmt: ReturnType<typeof formatTypes>, scripts: Set<string>): Problem[] {
  const problems: Omit<Problem, "severity">[] = [];
  const lines = read(file).split("\n");
  let inFence = false;
  lines.forEach((text, i) => {
    const line = i + 1;
    if (/^\s*```/.test(text)) {
      inFence = !inFence;
      return;
    }
    // Only code is checked for commands: a fenced line, or each `inline span`. Prose ("okb falls back...") isn't.
    const code = inFence ? [text.replace(/\s#.*$/, "")] : [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    // A command starts the span or line, or follows && / ; / · / | / "cd x &&" (not prose like "the typed okb file format").
    for (const span of code) for (const m of span.matchAll(/(?:^\s*(?:\$\s*)?|&&\s*|[;·|]\s*)okb ((?:[a-z][\w-]*)(?: [a-z][\w-]*)?)([^|·;&]*)/g)) {
      const [cmd, maybeSub] = m[1].split(" ");
      const spec = cli.get(cmd);
      if (!spec) {
        problems.push({ file, line, kind: "command", message: `'okb ${cmd}' isn't a command in packages/okb/src/commands/.` });
        continue;
      }
      // class/slot/instance (and their aliases) always take a subcommand; the others can take
      // a positional instead (okb quote <source>, okb cq), so only common subcommand words count there.
      const subRequired = ["class", "slot", "instance", "property", "relationship"].includes(cmd);
      const subWord = ["add", "set", "remove", "list", "link", "unlink", "none", "outline", "refresh", "fix", "default", "restrict", "disjoint", "inverse", "property", "show", "delete", "update", "rename"];
      if (maybeSub && /^[a-z]+$/.test(maybeSub) && !spec.subs.has(maybeSub) && (subRequired || subWord.includes(maybeSub))) {
        problems.push({ file, line, kind: "command", message: `'okb ${cmd} ${maybeSub}': ${cmd} has no '${maybeSub}' subcommand (has: ${[...spec.subs].join(", ") || "none"}).` });
      }
      for (const f of m[2].matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)) {
        if (!spec.flags.has(f[1])) problems.push({ file, line, kind: "flag", message: `'okb ${cmd}' has no --${f[1]} option.` });
      }
    }
    if (/meta-KB|method|knowledge base/i.test(text)) {
      for (const m of text.matchAll(/\b(\d+) (glossary concepts|decision guides|concepts|principles|rules|steps)\b/g)) {
        const actual = COUNTS.get(m[2]);
        if (actual !== undefined && Number(m[1]) !== actual) problems.push({ file, line, kind: "count", message: `Says ${m[1]} ${m[2]}; the meta-KB has ${actual}.` });
      }
    }
    for (const m of text.matchAll(/meta-KB (\d+\.\d+\.\d+)/g)) {
      if (m[1] !== META_VERSION) problems.push({ file, line, kind: "version", message: `Says meta-KB ${m[1]}; it's ${META_VERSION}.` });
    }
    for (const m of text.matchAll(/(?:^|`)\s*pnpm (?:run )?([a-z][\w:-]*)/g)) {
      if (!scripts.has(m[1]) && !PNPM_BUILTINS.has(m[1])) problems.push({ file, line, kind: "pnpm-script", message: `no package.json (root, packages/okb or packages/reader) has a '${m[1]}' script.` });
    }
    if (/(?:^|`)\s*pnpm docs\b(?!:)/.test(text)) problems.push({ file, line, kind: "pnpm-script", message: "'pnpm docs' is pnpm's own docs command, not our script; write 'pnpm run docs'." });
    // A package README is its npm page, so it says how a user installs the package.
    for (const m of /^packages\/[\w-]+\/README\.md$/.test(file) ? [] : text.matchAll(NPM_CONTRIBUTOR)) {
      if (!/npm (i|install|add) (-g|--global)\b/.test(m[0]) && !/^npx(?:[\",]| (?:-y )?(?:ontology-kit|@ontology-kit\/(?:okb|mcp))\b)/.test(m[0])) problems.push({ file, line, kind: "npm-command", message: `'${m[0]}': contributors use pnpm here (end-user installs may say 'npm i -g').` });
    }
    for (const m of text.matchAll(RULE_ID)) {
      if (!rules.has(m[1])) problems.push({ file, line, kind: "rule", message: `No meta-KB rule '${m[1]}'.` });
    }
    const okbArgs = new Set(code.filter((c) => /(?<![\w/-])okb /.test(c)).flatMap((c) => [...c.matchAll(REPO_PATH)].map((m) => m[1])));
    for (const m of text.matchAll(REPO_PATH)) {
      const p = m[1].replace(/[.,:)]+$/, "");
      if (okbArgs.has(m[1])) continue; // an argument to okb: a file in the user's own project
      if (p.includes("*") || p.includes("<") || /\/$/.test(p) || text[(m.index ?? 0) + m[1].length] === "|") continue; // globs, placeholders, docs/A|B|C
      const fromFile = join(dirname(file), p);
      if (!existsSync(join(ROOT, p)) && !existsSync(join(ROOT, PKG, p)) && !existsSync(join(ROOT, fromFile)) && !isGenerated(p)) {
        problems.push({ file, line, kind: "path", message: `'${p}' doesn't exist.` });
      }
    }
    // FORMAT.md tables: the first cell of rows under "Node types" / "Edge types" must be a registered type.
    if (file === "docs/FORMAT.md" && !inFence) {
      const cell = text.match(/^\| `([A-Za-z_]+)` \|/)?.[1];
      const section = lines.slice(0, i).reverse().find((l) => l.startsWith("## "));
      if (cell && section === "## Node types" && !fmt.nodes.has(cell)) problems.push({ file, line, kind: "format-type", message: `Node type '${cell}' isn't in packages/okb/meta-kb/src/format.yaml.` });
      if (cell && section === "## Edge types" && !fmt.edges.has(cell)) problems.push({ file, line, kind: "format-type", message: `Edge type '${cell}' isn't in packages/okb/meta-kb/src/format.yaml.` });
    }
  });
  // Shipped skills state the version they were written for, so an agent can check it against okb version.
  if (/^packages\/okb\/skills\/[^/]+\/SKILL\.md$/.test(file)) {
    const stated = read(file).match(/\*\*Version (\d+\.\d+\.\d+)\.\*\*/)?.[1];
    if (!stated) problems.push({ file, line: 0, kind: "version", message: `No "**Version X.Y.Z.**" line; add one matching meta-KB ${META_VERSION}.` });
    else if (stated !== META_VERSION) problems.push({ file, line: 0, kind: "version", message: `Skill says version ${stated}; the meta-KB is ${META_VERSION}. Update the skill's version line.` });
  }
  if (file === "docs/FORMAT.md") {
    const doc = read(file);
    for (const t of fmt.nodes) if (!doc.includes("`" + t + "`")) problems.push({ file, line: 0, kind: "format-type", message: `Registered node type '${t}' isn't documented.` });
    for (const t of fmt.edges) if (!doc.includes("`" + t + "`")) problems.push({ file, line: 0, kind: "format-type", message: `Registered edge type '${t}' isn't documented.` });
  }
  return problems.map((p) => ({ ...p, severity: "error" as const }));
}

/** Paths that only exist after a command runs (PDFs are gitignored, examples are built). */
function isGenerated(p: string): boolean {
  return /^sources\/.*\.pdf$/.test(p) || /^(packages\/okb\/)?examples\/(wine|espresso)\//.test(p);
}

// Main
const args = process.argv.slice(2);
const json = args.includes("--json");
const files = args.filter((a) => !a.startsWith("--")).map((f) => relative(ROOT, resolve(f)));
const cli = cliSurface();
const rules = ruleKeys();
const fmt = formatTypes();
const scripts = new Set(["package.json", `${PKG}/package.json`, "packages/reader/package.json"].flatMap((p) => Object.keys((JSON.parse(read(p)) as { scripts: Record<string, string> }).scripts)));
const problems = (files.length ? files : DEFAULT_DOCS).filter((f) => existsSync(join(ROOT, f))).flatMap((f) => checkFile(f, cli, rules, fmt, scripts));

if (json) console.log(JSON.stringify(problems, null, 2));
else if (!problems.length) console.log("No drift found in the checked docs.");
else {
  for (const p of problems) console.log(`${p.file}:${p.line}  ${p.severity === "warning" ? "warning " : ""}[${p.kind}] ${p.message}`);
  if (!problems.some((p) => p.severity === "error")) console.log("Only warnings (old decisions name paths that have moved, or are still marked proposed); nothing that fails the check.");
}
process.exitCode = problems.some((p) => p.severity === "error") ? 1 : 0;
