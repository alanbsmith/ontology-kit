import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
 * Runs the publish job's real shell with a fake `npm` and `git` on the PATH and a local server standing in for the registry (the
 * script's registry URL is swapped for it): the server answers 404 for what isn't in `registry`, `npm publish` is logged, and
 * `git ls-remote` reports the live tag's commit.
 */
async function publish(opts: { version: string; registry?: Registry; liveTag?: string; sha?: string; status?: number }) {
  const dir = mkdtempSync(join(tmpdir(), "okb-publish-test-"));
  const alpha = opts.version.includes("-alpha.");
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? "").slice(1));
    const pkg = opts.registry?.[name];
    if (opts.status) {
      res.statusCode = opts.status;
      res.end("{}");
    } else if (!pkg) {
      res.statusCode = 404;
      res.end("{}");
    } else {
      res.end(JSON.stringify({ versions: Object.fromEntries(pkg.versions.map((v) => [v, {}])), "dist-tags": pkg.tags }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  writeFileSync(join(dir, "npm"), `#!/bin/sh\necho "$2" >> ${JSON.stringify(join(dir, "published.log"))}\n`);
  writeFileSync(join(dir, "git"), `#!/bin/sh\nprintf '%s\\trefs/tags/x^{}\\n' "${opts.liveTag ?? opts.sha ?? "abc"}"\n`);
  chmodSync(join(dir, "npm"), 0o755);
  chmodSync(join(dir, "git"), 0o755);
  const script = (step.run as string).replace("https://registry.npmjs.org/", `http://127.0.0.1:${port}/`);
  const child = spawn("bash", ["-c", script], {
    env: { PATH: `${dir}:${process.env.PATH}`, VERSION: opts.version, TAG: `v${opts.version}`, SHA: opts.sha ?? "abc", ALPHA: String(alpha), GH_REPO: "o/r" },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
  server.close();
  let published: string[] = [];
  try {
    published = readFileSync(join(dir, "published.log"), "utf8").trim().split("\n");
  } catch {
    // nothing was published
  }
  return { status, out, published };
}

const PKGS = ["@ontology-kit/reader", "@ontology-kit/okb", "@ontology-kit/mcp", "ontology-kit"];
const at = (version: string, tags: Record<string, string>): Registry => Object.fromEntries(PKGS.map((n) => [n, { versions: [version], tags }]));

describe("the publish job's shell", () => {
  it("runs no code from the artifact or the repository", () => {
    assert.doesNotMatch(step.run, /release\.ts|tarballs\/[^"' ]*\.(ts|js|mjs)/);
  });

  it("publishes the four packages in order when nothing is on the registry", async () => {
    const r = await publish({ version: "0.4.0" });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.published, PKGS.map((n) => `./tarballs/${n.replace("@", "").replace("/", "-")}-0.4.0.tgz`));
  });

  it("skips a version already on the registry and publishes the rest", async () => {
    const r = await publish({ version: "0.4.0", registry: { "@ontology-kit/reader": { versions: ["0.4.0"], tags: { latest: "0.4.0" } } } });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.published.length, 3);
  });

  it("refuses a stable release older than latest", async () => {
    const r = await publish({ version: "0.3.0", registry: { "@ontology-kit/reader": { versions: ["0.4.0"], tags: { latest: "0.4.0" } } } });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /v0\.3\.0 is older than latest \(0\.4\.0\); publishing it would move latest backward\./);
    assert.deepEqual(r.published, []);
    assert.equal((await publish({ version: "0.4.1", registry: at("0.4.0", { latest: "0.4.0" }) })).status, 0);
  });

  it("refuses an older alpha when only the alpha dist-tag exists, and one that a stable release has passed", async () => {
    const onlyAlpha = await publish({ version: "2.0.0-alpha.9", registry: at("2.0.0-alpha.10", { alpha: "2.0.0-alpha.10" }) });
    assert.notEqual(onlyAlpha.status, 0);
    assert.match(onlyAlpha.out, /2\.0\.0-alpha\.9 is older than alpha \(2\.0\.0-alpha\.10\); refusing to publish a stale alpha\./);
    const passed = await publish({ version: "0.5.0-alpha.3", registry: at("0.5.0", { alpha: "0.5.0-alpha.2", latest: "0.5.0" }) });
    assert.match(passed.out, /older than latest \(0\.5\.0\); refusing to publish a stale alpha/);
    // alpha.10 is newer than alpha.9, and a new alpha on a fresh minor is fine.
    assert.equal((await publish({ version: "0.5.0-alpha.10", registry: at("0.5.0-alpha.9", { alpha: "0.5.0-alpha.9", latest: "0.4.0" }) })).status, 0);
    assert.equal((await publish({ version: "0.6.0-alpha.0", registry: at("0.5.0-alpha.9", { alpha: "0.5.0-alpha.9", latest: "0.5.0" }) })).status, 0);
  });

  it("fails closed on a dist-tag version it can't parse, such as a beta with the same core", async () => {
    const r = await publish({ version: "2.0.0-alpha.9", registry: at("2.0.0-beta.1", { alpha: "2.0.0-beta.1" }) });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /Unexpected release version: 2\.0\.0-beta\.1/);
    assert.deepEqual(r.published, []);
  });

  it("stops on a registry error that isn't a 404", async () => {
    const r = await publish({ version: "0.4.0", status: 503 });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /npm registry returned HTTP 503/);
    assert.deepEqual(r.published, []);
  });

  it("stops before publishing when the tag no longer points at the built commit, but not for an alpha", async () => {
    const moved = await publish({ version: "0.4.0", sha: "abc", liveTag: "def" });
    assert.notEqual(moved.status, 0);
    assert.match(moved.out, /points at 'def' now, not at abc/);
    assert.deepEqual(moved.published, []);
    assert.equal((await publish({ version: "0.5.0-alpha.1", sha: "abc", liveTag: "def" })).status, 0);
  });
});
