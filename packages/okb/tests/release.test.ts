import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { changelogEntry, check, checkDispatch, compareVersions, distTagConflict, distTagFor, npmStatus, tagState, packageVersions, releaseVersion } from "../../../scripts/release.ts";
import { PACKAGE_VERSION } from "../src/version.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO = dirname(dirname(PKG));

/** A throwaway repo layout: four package.json files and a changelog. */
function fixture(versions: [string, string, string, string], changelog: string): string {
  const root = mkdtempSync(join(tmpdir(), "okb-release-test-"));
  const names = ["@ontology-kit/reader", "@ontology-kit/okb", "ontology-kit", "@ontology-kit/mcp"];
  ["packages/reader", "packages/okb", "packages/ontology-kit", "packages/mcp"].forEach((d, i) => {
    mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, d, "package.json"), JSON.stringify({ name: names[i], version: versions[i] }));
  });
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs", "CHANGELOG.md"), changelog);
  return root;
}

const LOG = "# Changelog\n\n## Package releases\n\n### 0.2.0 (2030-01-02)\n\nNew things.\n\n#### Added\n\n- A thing.\n\n### 0.1.0 (2030-01-01)\n\nFirst.\n\n## Meta-KB changes\n\n### v2.1\n\nOld.\n";

describe("release checks", () => {
  it("keeps all four packages at one version, and okb version reports it", () => {
    const versions = packageVersions(REPO);
    assert.deepEqual(Object.keys(versions), ["@ontology-kit/reader", "@ontology-kit/okb", "ontology-kit", "@ontology-kit/mcp"], "every publishable package is checked, in publish order");
    assert.equal(new Set(Object.values(versions)).size, 1, `the packages must share a version: ${JSON.stringify(versions)}`);
    assert.equal(PACKAGE_VERSION, releaseVersion(REPO));
    const out = execFileSync(process.execPath, [join(PKG, "src", "cli.ts"), "version"], { encoding: "utf8" });
    assert.match(out, new RegExp(`^okb ${PACKAGE_VERSION.replace(/\./g, "\\.")} · meta-KB \\d+\\.\\d+\\.\\d+`));
  });

  it("has a changelog entry for the version in package.json", () => {
    const { notes } = changelogEntry(releaseVersion(REPO), REPO);
    assert.ok(notes.length > 0);
  });

  it("extracts exactly one entry, with its subsections", () => {
    const root = fixture(["0.2.0", "0.2.0", "0.2.0", "0.2.0"], LOG);
    try {
      const { notes } = changelogEntry("0.2.0", root);
      assert.match(notes, /^New things\./);
      assert.match(notes, /#### Added/);
      assert.doesNotMatch(notes, /First\./);
      assert.equal(changelogEntry("0.1.0", root).notes, "First.");
      assert.equal(check("v0.2.0", root), "0.2.0");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails on differing versions, a wrong tag, a missing entry or an unreleased one", () => {
    const bad: [string, [string, string, string, string], string, string | undefined][] = [
      ["versions differ", ["0.2.0", "0.2.0", "0.2.0", "0.1.0"], LOG, "v0.2.0"],
      ["format differs", ["0.1.0", "0.2.0", "0.2.0", "0.2.0"], LOG, "v0.2.0"],
      ["tag mismatch", ["0.2.0", "0.2.0", "0.2.0", "0.2.0"], LOG, "v0.1.0"],
      ["no entry", ["0.3.0", "0.3.0", "0.3.0", "0.3.0"], LOG, "v0.3.0"],
      ["unreleased", ["0.2.0", "0.2.0", "0.2.0", "0.2.0"], LOG.replace("(2030-01-02)", "(unreleased)"), "v0.2.0"],
      ["undated", ["0.2.0", "0.2.0", "0.2.0", "0.2.0"], LOG.replace(" (2030-01-02)", ""), "v0.2.0"],
      ["empty entry", ["0.2.0", "0.2.0", "0.2.0", "0.2.0"], LOG.replace("New things.\n\n#### Added\n\n- A thing.\n\n", ""), "v0.2.0"],
    ];
    for (const [label, versions, log, tag] of bad) {
      const root = fixture(versions, log);
      try {
        assert.throws(() => check(tag, root), /./, label);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("accepts only a stable vX.Y.Z tag, even when the packages and the changelog agree with another one", () => {
    for (const tag of ["v0.2.0-alpha.1", "v0.4.0-alpha.12", "v1.0.0-alpha", "v0.2.0-rc.1", "v0.2.0-bootstrap.0", "0.2.0", "v0.2", "v0.2.0 "]) {
      const version = tag.trim().replace(/^v/, "");
      const root = fixture([version, version, version, version], LOG.replace("### 0.2.0 (2030-01-02)", `### ${version} (2030-01-02)`));
      try {
        assert.throws(() => check(tag, root), /isn't a stable version tag/, tag);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("exits non-zero from the command line when the tag is wrong", () => {
    assert.throws(() => execFileSync(process.execPath, [join(REPO, "scripts", "release.ts"), "notes", "v9.9.9"], { stdio: "pipe" }));
  });

  it("refuses to publish a package folder, so only the packed tarballs can go out", () => {
    for (const dir of ["reader", "okb", "ontology-kit", "mcp"]) {
      const pkg = JSON.parse(readFileSync(join(REPO, "packages", dir, "package.json"), "utf8"));
      assert.equal(pkg.scripts.prepublishOnly, "node ../../scripts/publish-guard.ts", dir);
    }
    assert.throws(() => execFileSync(process.execPath, [join(REPO, "scripts", "publish-guard.ts")], { stdio: "pipe" }), /Don't publish a package folder/);
  });
});

/** A git repo with the fixture's files committed on `main`, with a `feature` branch one commit ahead. */
function repoFixture(version = "0.2.0"): { root: string; sha: string; ahead: string } {
  const root = fixture([version, version, version, version], LOG);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "release");
  const sha = git("rev-parse", "HEAD");
  git("switch", "-q", "-c", "feature");
  git("commit", "-q", "--allow-empty", "-m", "off main");
  const ahead = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  return { root, sha, ahead };
}

describe("release by workflow run", () => {
  it("tells a missing tag from one already on the commit, and never accepts one elsewhere", () => {
    const { root, sha, ahead } = repoFixture();
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
      assert.equal(tagState("v0.2.0", sha, root), "missing");
      git("tag", "-a", "v0.2.0", "-m", "v0.2.0");
      assert.equal(tagState("v0.2.0", sha, root), "at-commit");
      assert.throws(() => tagState("v0.2.0", ahead, root), /never moves a tag/);
      git("tag", "light", ahead);
      assert.equal(tagState("light", ahead, root), "at-commit");
      // A tag on a tree isn't a missing tag; it's an error.
      git("tag", "on-tree", "HEAD^{tree}");
      assert.throws(() => tagState("on-tree", sha, root), /doesn't point at a commit/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("accepts a version on main whose packages and changelog agree, and a rerun after the tag exists", () => {
    const { root, sha } = repoFixture();
    try {
      assert.deepEqual(checkDispatch("0.2.0", sha, "main", root), { tag: "v0.2.0", state: "missing" });
      execFileSync("git", ["tag", "-a", "v0.2.0", "-m", "v0.2.0"], { cwd: root });
      assert.deepEqual(checkDispatch("0.2.0", sha, "main", root), { tag: "v0.2.0", state: "at-commit" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a bad version input, a version the packages don't have, a commit off main, a moved checkout and a tag elsewhere", () => {
    const { root, sha, ahead } = repoFixture();
    try {
      for (const bad of ["", "v0.2.0", "0.2", "0.2.0-alpha.1", "0.2.0 ", "0.2.0\n", "0.1.0\n0.2.0", "0.2.0\n0.2.1"]) {
        assert.throws(() => checkDispatch(bad, sha, "main", root), /isn't a stable version/, bad);
      }
      assert.throws(() => checkDispatch("0.1.0", sha, "main", root), /expected v0.2.0/);
      assert.throws(() => checkDispatch("0.2.0", ahead, "main", root), /not on main/);
      execFileSync("git", ["tag", "v0.2.0", ahead], { cwd: root });
      assert.throws(() => checkDispatch("0.2.0", sha, "main", root), /never moves a tag/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the commit's files are read as data", () => {
  it("checks the packages and changelog of the commit, whatever the working copy holds", () => {
    const { root, sha } = repoFixture();
    try {
      // The working copy drifts after the commit: the check still reads the commit.
      writeFileSync(join(root, "packages/okb/package.json"), JSON.stringify({ name: "@ontology-kit/okb", version: "9.9.9" }));
      writeFileSync(join(root, "docs", "CHANGELOG.md"), "# Changelog\n");
      assert.equal(checkDispatch("0.2.0", sha, "main", root).tag, "v0.2.0");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("dist-tags and the registry", () => {
  it("orders versions as semver does", () => {
    const ordered = ["0.4.0-alpha.2", "0.4.0-alpha.10", "0.4.0-alpha.x", "0.4.0-beta.1", "0.4.0", "0.4.1", "0.10.0", "1.0.0"];
    for (let i = 0; i < ordered.length - 1; i++) {
      assert.ok(compareVersions(ordered[i], ordered[i + 1]) < 0, `${ordered[i]} < ${ordered[i + 1]}`);
      assert.ok(compareVersions(ordered[i + 1], ordered[i]) > 0);
    }
    assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
    assert.throws(() => compareVersions("1.2", "1.2.3"), /not a semver/);
  });

  it("names the dist-tag each kind of version publishes under", () => {
    assert.equal(distTagFor("0.4.0-alpha.3"), "alpha");
    assert.equal(distTagFor("0.4.0-rc.1"), "next");
    assert.equal(distTagFor("0.4.0"), "latest");
  });

  it("refuses an alpha that would move alpha backward, or that a stable release has passed, and a stable one that would move latest back", () => {
    const entry = (tags: Record<string, string>, versions: string[] = []) => ({ "dist-tags": tags, versions });
    assert.equal(distTagConflict("0.4.0-alpha.5", entry({ alpha: "0.4.0-alpha.4", latest: "0.3.0" })), undefined);
    assert.match(distTagConflict("0.4.0-alpha.5", entry({ alpha: "0.4.0-alpha.9", latest: "0.3.0" }))!, /alpha dist-tag is at 0.4.0-alpha.9/);
    assert.match(distTagConflict("0.4.0-alpha.5", entry({ alpha: "0.4.0-alpha.4", latest: "0.4.0" }))!, /latest dist-tag is at 0.4.0/);
    assert.match(distTagConflict("0.3.0", entry({ latest: "0.3.1" }))!, /latest dist-tag/);
    assert.equal(distTagConflict("0.3.2", entry({ latest: "0.3.1" })), undefined);
    // A version the registry already has is skipped, so it never conflicts; a package that isn't published has no tags.
    assert.equal(distTagConflict("0.4.0-alpha.5", entry({ alpha: "0.4.0-alpha.9" }, ["0.4.0-alpha.5"])), undefined);
    assert.equal(distTagConflict("0.4.0-alpha.5", undefined), undefined);
  });

  it("reports published, missing, or a conflict from a registry entry", () => {
    assert.equal(npmStatus("x", "0.4.0", undefined), "missing");
    assert.equal(npmStatus("x", "0.4.0", { versions: ["0.4.0"], "dist-tags": { latest: "0.5.0" } }), "published");
    assert.equal(npmStatus("x", "0.4.0", { versions: ["0.3.0"], "dist-tags": { latest: "0.3.0" } }), "missing");
    assert.throws(() => npmStatus("x", "0.4.0", { versions: ["0.5.0"], "dist-tags": { latest: "0.5.0" } }), /x: .*backward/);
  });
});
