/**
 * Release helpers, used by .github/workflows/release.yml and tested in packages/okb/tests/release.test.ts.
 *
 *   node scripts/release.ts check [vX.Y.Z]   All four packages have the same version (and it matches the tag, if given),
 *                                            and docs/CHANGELOG.md has a dated entry for it. Only a stable `vX.Y.Z` tag is accepted: alphas are never tagged.
 *   node scripts/release.ts check-dispatch X.Y.Z SHA [mainRef]
 *                                            What a run started with a version input must pass before it tags SHA: see `checkDispatch`.
 *   node scripts/release.ts tag-state vX.Y.Z SHA
 *                                            Prints `missing` or `at-commit`, and fails if the tag exists anywhere else or isn't a commit.
 *   node scripts/release.ts npm-status NAME VERSION
 *                                            Prints `published` or `missing`, and fails if publishing would move a dist-tag backward (see `distTagConflict`).
 *   node scripts/release.ts notes <vX.Y.Z>   Prints the GitHub release notes: that changelog entry, formatted for a release page.
 *   node scripts/release.ts version          Prints the package version.
 *   node scripts/release.ts alpha-version    Prints the alpha version for HEAD: the next minor after the newest stable tag, plus
 *                                            `-alpha.N`, N being the commits since that minor's first release (so it only grows). Nothing is written.
 *   node scripts/release.ts set-version X    Writes X into the four package.json files (the alpha pack job does this, uncommitted).
 *
 * Versions are read from the package.json files, so nothing here is typed by hand.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// The four packages. The release workflow publishes them in dependency order: the reader first, then okb and mcp (both depend on it), then the
// ontology-kit wrapper (which depends on okb). This list is for reading and writing versions, so its order doesn't matter.
export const PACKAGES = ["packages/reader", "packages/okb", "packages/ontology-kit", "packages/mcp"];

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
/** A tag that may start a release: a stable version with a leading v, and nothing after it. */
const STABLE_TAG = /^v\d+\.\d+\.\d+$/;

/** Where release files are read from: a folder, or a function that returns a repo-relative file's text (a commit's file, say). */
export type Source = string | ((path: string) => string);

function readFrom(source: Source, path: string): string {
  return typeof source === "string" ? readFileSync(join(source, path), "utf8") : source(path);
}

export function packageVersions(root: Source = ROOT): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dir of PACKAGES) {
    const pkg = JSON.parse(readFrom(root, `${dir}/package.json`));
    out[pkg.name] = pkg.version;
  }
  return out;
}

/** The release's version: every package's, which must agree. Throws if they don't. */
export function releaseVersion(root: Source = ROOT): string {
  const versions = packageVersions(root);
  const distinct = [...new Set(Object.values(versions))];
  if (distinct.length !== 1) {
    throw new Error(`The packages must share one version, but they have: ${Object.entries(versions).map(([n, v]) => `${n} ${v}`).join(", ")}`);
  }
  if (!SEMVER.test(distinct[0])) throw new Error(`"${distinct[0]}" is not a semver version`);
  return distinct[0];
}

/** The changelog entry for `version`: the text under its `### <version>` heading, and the heading line. */
export function changelogEntry(version: string, root: Source = ROOT): { heading: string; notes: string } {
  const lines = readFrom(root, "docs/CHANGELOG.md").split("\n");
  const start = lines.findIndex((l) => l.startsWith("### ") && l.split(" ")[1] === version);
  if (start < 0) throw new Error(`docs/CHANGELOG.md has no "### ${version}" entry. Add one before tagging.`);
  let end = lines.findIndex((l, i) => i > start && /^#{1,3} /.test(l));
  if (end < 0) end = lines.length;
  const notes = lines.slice(start + 1, end).join("\n").trim();
  if (!notes) throw new Error(`The "### ${version}" entry in docs/CHANGELOG.md is empty.`);
  return { heading: lines[start], notes };
}

/**
 * The changelog entry as a GitHub release page shows it: the `####` sections become `###` (the release's own
 * title is the page heading), links relative to docs/ point at the files in the repository at that tag (a release page
 * has no folder to resolve them from), and a link to the full comparison with the previous release ends it.
 */
export function releaseNotes(notes: string, opts: { tag: string; repo?: string; previousTag?: string }): string {
  const { tag, repo, previousTag } = opts;
  let fenced = false;
  const lines = notes.split("\n").map((line) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) return line;
    if (line.startsWith("#### ")) return line.slice(1);
    if (!repo) return line;
    return line.replace(/\]\(((?!https?:|#|mailto:)[^)\s]+)\)/g, (_m, target: string) => {
      const [path, anchor] = target.split("#");
      const file = posix.normalize(posix.join("docs", path));
      return `](https://github.com/${repo}/blob/${tag}/${file}${anchor ? `#${anchor}` : ""})`;
    });
  });
  const out = lines.join("\n").trim();
  return repo && previousTag ? `${out}\n\n**Full changelog**: https://github.com/${repo}/compare/${previousTag}...${tag}\n` : `${out}\n`;
}

/** The newest stable `v*` tag before `tag` (alpha tags don't count), or undefined if there is none or the tags aren't fetched. */
function previousTagOf(tag: string): string | undefined {
  try {
    return execFileSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v*", "--exclude", "v*-*", `${tag}^`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Throws unless the tag, the packages and the changelog agree. Returns the version. */
export function check(tag?: string, root: Source = ROOT): string {
  // Only a stable tag (vX.Y.Z) starts a release. Alphas publish from the prerelease/alpha branch with a computed
  // version and are never tagged, and no other prerelease is tagged either, so anything else is a mistake (a tag like
  // v0.4.0-alpha.1 would publish under the alpha dist-tag and make a GitHub release).
  if (tag !== undefined && !STABLE_TAG.test(tag)) {
    throw new Error(`${tag} isn't a stable version tag (vX.Y.Z). Only stable releases are tagged: alphas publish from the prerelease/alpha branch with a computed version and are never tagged. Delete the tag.`);
  }
  const version = releaseVersion(root);
  if (tag !== undefined && tag !== `v${version}`) {
    throw new Error(`The tag is ${tag}, but the packages are at version ${version} (expected v${version}).`);
  }
  const { heading } = changelogEntry(version, root);
  if (/unreleased/i.test(heading)) throw new Error(`The changelog entry is still marked unreleased: "${heading}". Put the release date in its heading.`);
  if (!/\(\d{4}-\d{2}-\d{2}\)\s*$/.test(heading)) throw new Error(`The changelog entry has no release date: "${heading}". Write it as "### ${version} (YYYY-MM-DD)".`);
  return version;
}

/**
 * Where the tag `tag` stands relative to `sha`: `missing` (no such tag), or `at-commit` (an annotated or lightweight tag
 * that already points at it, as after a rerun). A tag on any other commit throws: a release never moves a tag.
 */
export function tagState(tag: string, sha: string, cwd = ROOT): "missing" | "at-commit" {
  const git = (args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]);
  } catch {
    return "missing";
  }
  // The tag exists, so anything that stops it peeling to a commit is an error, not a missing tag.
  let target: string;
  try {
    target = git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`]);
  } catch {
    throw new Error(`The tag ${tag} exists but doesn't point at a commit. A release never moves a tag.`);
  }
  if (target !== sha) throw new Error(`The tag ${tag} already exists and points at ${target}, not ${sha}. A release never moves a tag.`);
  return "at-commit";
}

/**
 * Throws unless a release run started with a `version` input can tag `sha`: the version is a plain single-line X.Y.Z, `sha` is on
 * `mainRef`, the packages and the changelog in that commit agree with the version (see `check`), and the tag doesn't exist yet or
 * already points at `sha`. Returns the tag's name and whether it already exists at `sha`. The commit's files are read as data with
 * `git show`, so no code from it runs and no checkout of it is needed.
 */
export function checkDispatch(version: string, sha: string, mainRef = "refs/remotes/origin/main", cwd = ROOT): { tag: string; state: "missing" | "at-commit" } {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" isn't a stable version (X.Y.Z). Only stable releases are tagged.`);
  const git = (args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git(["merge-base", "--is-ancestor", sha, mainRef]);
  } catch {
    throw new Error(`The commit ${sha} is not on main. A release is what was merged and reviewed.`);
  }
  const tag = `v${version}`;
  const state = tagState(tag, sha, cwd);
  check(tag, (path) => git(["show", `${sha}:${path}`]));
  return { tag, state };
}

/** Orders two semver versions: negative if `a` is older than `b`, positive if newer, 0 if equal (build metadata ignored). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v);
    if (!m) throw new Error(`"${v}" is not a semver version`);
    return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] === undefined ? undefined : m[4].split(".") };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  if (x.pre === undefined || y.pre === undefined) return x.pre === y.pre ? 0 : x.pre === undefined ? 1 : -1; // a release outranks its prereleases
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1; // numeric identifiers sort below alphanumeric ones
    return p < q ? -1 : 1;
  }
  return 0;
}

/** The dist-tag a version publishes under: `alpha` for an alpha, `next` for another prerelease, `latest` for a stable release. */
export function distTagFor(version: string): "alpha" | "next" | "latest" {
  return /-alpha\./.test(version) ? "alpha" : version.includes("-") ? "next" : "latest";
}

/**
 * Why publishing `version` of a package would be wrong, or undefined if it's fine. A package that already has `version` is skipped by the
 * release, so it never conflicts. Otherwise the dist-tag the publish sets must not move backward, and an alpha must not go out once a newer
 * `latest` exists (a stable release already passed it).
 */
export function distTagConflict(version: string, entry: { versions?: string[]; "dist-tags"?: Record<string, string> } | undefined): string | undefined {
  if (!entry || entry.versions?.includes(version)) return undefined;
  const tags = entry["dist-tags"] ?? {};
  const own = distTagFor(version);
  const check = own === "alpha" ? ["alpha", "latest"] : [own];
  for (const name of check) {
    const at = tags[name];
    if (at !== undefined && compareVersions(at, version) > 0) {
      return `The ${name} dist-tag is at ${at}, which is newer than ${version}. Publishing ${version} would move it backward${name === "latest" ? " (a stable release already passed this alpha)" : ""}. Nothing was published.`;
    }
  }
  return undefined;
}

type RegistryEntry = { versions?: string[]; "dist-tags"?: Record<string, string> };

/** `npm view <name> --json`, or undefined when the registry answers 404 (the package, or a name, isn't published). Any other failure throws. */
function registryEntry(name: string): RegistryEntry | undefined {
  try {
    const out = execFileSync("npm", ["view", name, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(out);
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    if (/E404|404 Not Found/.test(`${err.stdout ?? ""}${err.stderr ?? ""}`)) return undefined;
    throw new Error(`Could not read ${name} from the npm registry: ${(err.stderr || String(e)).trim().split("\n")[0]}`);
  }
}

/** `published` if the registry has `name@version`, `missing` if it doesn't and publishing it is safe. Throws if publishing would move a dist-tag backward. */
export function npmStatus(name: string, version: string, entry: RegistryEntry | undefined = registryEntry(name)): "published" | "missing" {
  if (entry?.versions?.includes(version)) return "published";
  const conflict = distTagConflict(version, entry);
  if (conflict) throw new Error(`${name}: ${conflict}`);
  return "missing";
}

/** `0.2.0` -> `0.3.0`: alphas are builds of the next minor. (Before 1.0 a minor is where breaking changes go.) */
export function nextMinor(version: string): string {
  const m = /^(\d+)\.(\d+)\.\d+$/.exec(version);
  if (!m) throw new Error(`"${version}" is not a stable X.Y.Z version`);
  return `${m[1]}.${Number(m[2]) + 1}.0`;
}

/**
 * The version an alpha build of HEAD publishes as, computed at publish time and never committed (a forward merge of a
 * stable release commit would conflict in the four package.json files if it were): the next minor after the newest
 * stable tag reachable from HEAD, then `-alpha.N`.
 *
 * N is the number of commits since the `vX.Y.0` tag of the newest stable minor (`v0.2.0` while `v0.2.1` is the newest
 * stable tag), so `alpha.11` is 11 commits past that release. The baseline is the minor's `.0` tag, not the newest tag,
 * because a forward merge of `main` can make a newer patch tag (`v0.2.1`) reachable without changing the next minor;
 * counting from it would restart at a small number and could equal an alpha already on npm. The count since a fixed tag
 * only grows as the branch grows, so a later commit never reuses a number, and a numeric identifier sorts correctly
 * under semver (`alpha.10` after `alpha.9`). It can't be zero-padded: semver forbids leading zeros in a numeric
 * identifier, so `alpha.011` is not a valid version and npm rejects it. The version sorts below the stable release it
 * leads up to.
 *
 * It refuses a shallow clone: the count would be too low and could equal an alpha already on npm. (The release workflow
 * checks out with `fetch-depth: 0`.) `nextMinor` is a pre-1.0 rule; after 1.0 a breaking change needs a major, so
 * revisit this when 1.0 ships.
 */
export function alphaVersion(cwd = ROOT): string {
  const git = (args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (git(["rev-parse", "--is-shallow-repository"]) === "true") {
    throw new Error("This is a shallow clone, so the alpha number would be too low and could repeat one already published. Fetch the full history (fetch-depth: 0).");
  }
  let tag: string;
  try {
    tag = git(["describe", "--tags", "--abbrev=0", "--match", "v*", "--exclude", "v*-*", "HEAD"]);
  } catch {
    throw new Error("No stable v* tag is reachable from HEAD, so there is no base for an alpha version. Fetch the tags (fetch-depth: 0).");
  }
  const [major, minor] = tag.slice(1).split(".");
  let base = `v${major}.${minor}.0`;
  try {
    git(["rev-parse", "--verify", "--quiet", `refs/tags/${base}^{commit}`]);
    git(["merge-base", "--is-ancestor", base, "HEAD"]);
  } catch {
    base = tag; // the minor's .0 tag isn't there or isn't an ancestor: count from the newest stable tag
  }
  return `${nextMinor(tag.slice(1))}-alpha.${git(["rev-list", "--count", `${base}..HEAD`])}`;
}

/** Writes `version` into every package's package.json, keeping each file's formatting. */
export function setVersion(version: string, root = ROOT): void {
  if (!SEMVER.test(version)) throw new Error(`"${version}" is not a semver version`);
  for (const dir of PACKAGES) {
    const file = join(root, dir, "package.json");
    const text = readFileSync(file, "utf8");
    const next = text.replace(/^(\s*"version":\s*)"[^"]*"/m, `$1"${version}"`);
    if (next === text && JSON.parse(text).version !== version) throw new Error(`Could not find the version in ${dir}/package.json`);
    writeFileSync(file, next);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === "check") console.log(`OK: ${check(arg)}`);
    else if (cmd === "check-dispatch") {
      const [, , , sha, mainRef] = process.argv;
      if (!arg || !sha) throw new Error("Usage: release.ts check-dispatch X.Y.Z SHA [mainRef]");
      const { tag, state } = checkDispatch(arg, sha, mainRef);
      console.log(`${tag} ${state}`);
    } else if (cmd === "tag-state") {
      const sha = process.argv[4];
      if (!arg || !sha) throw new Error("Usage: release.ts tag-state vX.Y.Z SHA");
      console.log(tagState(arg, sha));
    } else if (cmd === "npm-status") {
      const version = process.argv[4];
      if (!arg || !version) throw new Error("Usage: release.ts npm-status NAME VERSION");
      console.log(npmStatus(arg, version));
    } else if (cmd === "notes") {
      if (!arg) throw new Error("Usage: release.ts notes vX.Y.Z");
      const version = arg.replace(/^v/, "");
      if (arg !== `v${version}`) throw new Error(`Expected a tag like v${version}`);
      process.stdout.write(releaseNotes(changelogEntry(version).notes, { tag: arg, repo: process.env.GITHUB_REPOSITORY, previousTag: previousTagOf(arg) }));
    } else if (cmd === "version") console.log(releaseVersion());
    else if (cmd === "alpha-version") {
      releaseVersion(); // the four packages must still agree
      console.log(alphaVersion());
    } else if (cmd === "set-version") {
      if (!arg) throw new Error("Usage: release.ts set-version X.Y.Z");
      setVersion(arg);
      console.log(`OK: ${releaseVersion()}`);
    } else throw new Error("Usage: release.ts check [vX.Y.Z] | check-dispatch X.Y.Z SHA [mainRef] | tag-state vX.Y.Z SHA | npm-status NAME VERSION | notes vX.Y.Z | version | alpha-version | set-version X.Y.Z");
  } catch (e) {
    console.error(`::error::${(e as Error).message}`);
    process.exit(1);
  }
}
