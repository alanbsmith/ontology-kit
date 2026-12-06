import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { parse } from "yaml";

const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const workflow = parse(readFileSync(join(REPO, ".github/workflows/release.yml"), "utf8"));
const step = workflow.jobs.publish.steps.find((s: { name?: string }) => s.name?.startsWith("Publish @ontology-kit/reader"));

type Registry = Record<string, { versions: string[]; tags: Record<string, string> }>;

/**
 * Runs the publish job's real shell with a fake `npm` and `git` on the PATH: `npm view` answers from `registry` (a 404 for what isn't
 * there, or a failure for names in `broken`), `npm publish` is logged, and `git ls-remote` reports the live tag's commit.
 */
function publish(opts: { version: string; registry?: Registry; liveTag?: string; sha?: string; broken?: string[] }) {
  const dir = mkdtempSync(join(tmpdir(), "okb-publish-test-"));
  const alpha = opts.version.includes("-alpha.");
  writeFileSync(join(dir, "registry.json"), JSON.stringify({ registry: opts.registry ?? {}, broken: opts.broken ?? [] }));
  writeFileSync(
    join(dir, "npm"),
    `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require("node:fs");
const { registry, broken } = JSON.parse(readFileSync(${JSON.stringify(join(dir, "registry.json"))}, "utf8"));
const [cmd, spec, field] = process.argv.slice(2);
if (cmd === "publish") { appendFileSync(${JSON.stringify(join(dir, "published.log"))}, spec + "\\n"); process.exit(0); }
const at = spec.lastIndexOf("@");
const [name, version] = at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, undefined];
if (broken.includes(name)) { console.error("npm error code ECONNRESET"); process.exit(1); }
const pkg = registry[name];
const notFound = () => { console.error("npm error code E404"); process.exit(1); };
if (!pkg) notFound();
if (version !== undefined) { if (!pkg.versions.includes(version)) notFound(); console.log(version); process.exit(0); }
const tag = field.replace("dist-tags.", "");
if (pkg.tags[tag]) console.log(pkg.tags[tag]);
`,
  );
  writeFileSync(join(dir, "git"), `#!/bin/sh\nprintf '%s\\trefs/tags/x^{}\\n' "${opts.liveTag ?? opts.sha ?? "abc"}"\n`);
  chmodSync(join(dir, "npm"), 0o755);
  chmodSync(join(dir, "git"), 0o755);
  const result = spawnSync("bash", ["-c", step.run], {
    encoding: "utf8",
    env: { PATH: `${dir}:${process.env.PATH}`, VERSION: opts.version, TAG: `v${opts.version}`, SHA: opts.sha ?? "abc", ALPHA: String(alpha), GH_REPO: "o/r" },
  });
  let published: string[] = [];
  try {
    published = readFileSync(join(dir, "published.log"), "utf8").trim().split("\n");
  } catch {
    // nothing was published
  }
  return { status: result.status, out: `${result.stdout}${result.stderr}`, published };
}

const PKGS = ["@ontology-kit/reader", "@ontology-kit/okb", "@ontology-kit/mcp", "ontology-kit"];
const at = (version: string, tags: Record<string, string>): Registry => Object.fromEntries(PKGS.map((n) => [n, { versions: [version], tags }]));

describe("the publish job's shell", () => {
  it("runs no code from the artifact or the repository", () => {
    assert.doesNotMatch(step.run, /release\.ts|node |tarballs\/[^"' ]*\.(ts|js|mjs)/);
  });

  it("publishes the four packages in order when nothing is on the registry", () => {
    const r = publish({ version: "0.4.0" });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.published, PKGS.map((n) => `./tarballs/${n.replace("@", "").replace("/", "-")}-0.4.0.tgz`));
  });

  it("skips a version already on the registry and publishes the rest", () => {
    const registry: Registry = { "@ontology-kit/reader": { versions: ["0.4.0"], tags: { latest: "0.4.0" } } };
    const r = publish({ version: "0.4.0", registry });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.published.length, 3);
  });

  it("refuses a stable release older than latest, whether or not that is deprecated", () => {
    const r = publish({ version: "0.3.0", registry: { "@ontology-kit/reader": { versions: ["0.4.0"], tags: { latest: "0.4.0" } } } });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /v0\.3\.0 is older than latest \(0\.4\.0\); publishing it would move latest backward\./);
    assert.deepEqual(r.published, []);
    assert.equal(publish({ version: "0.4.1", registry: at("0.4.0", { latest: "0.4.0" }) }).status, 0);
  });

  it("refuses an alpha that is older than the alpha tag, or that a stable release has passed", () => {
    const older = publish({ version: "0.5.0-alpha.3", registry: at("0.5.0-alpha.12", { alpha: "0.5.0-alpha.12", latest: "0.4.0" }) });
    assert.notEqual(older.status, 0);
    assert.match(older.out, /older than the alpha dist-tag \(0\.5\.0-alpha\.12\)/);
    const passed = publish({ version: "0.5.0-alpha.3", registry: at("0.5.0", { alpha: "0.5.0-alpha.2", latest: "0.5.0" }) });
    assert.notEqual(passed.status, 0);
    assert.match(passed.out, /a stable release already passed it/);
    // alpha.10 is newer than alpha.9, not older, and a new alpha on a fresh minor is fine.
    assert.equal(publish({ version: "0.5.0-alpha.10", registry: at("0.5.0-alpha.9", { alpha: "0.5.0-alpha.9", latest: "0.4.0" }) }).status, 0);
    assert.equal(publish({ version: "0.6.0-alpha.0", registry: at("0.5.0-alpha.9", { alpha: "0.5.0-alpha.9", latest: "0.5.0" }) }).status, 0);
  });

  it("stops on a registry error that isn't a 404", () => {
    const r = publish({ version: "0.4.0", broken: ["@ontology-kit/reader"] });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /ECONNRESET/);
    assert.deepEqual(r.published, []);
  });

  it("stops before publishing when the tag no longer points at the built commit, but not for an alpha", () => {
    const moved = publish({ version: "0.4.0", sha: "abc", liveTag: "def" });
    assert.notEqual(moved.status, 0);
    assert.match(moved.out, /points at 'def' now, not at abc/);
    assert.deepEqual(moved.published, []);
    assert.equal(publish({ version: "0.5.0-alpha.1", sha: "abc", liveTag: "def" }).status, 0);
  });
});
