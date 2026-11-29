// okb export --format cypher --since (issue #113): a change set takes a database from release A to release B.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { changeSetCypher } from "../src/export-changes.ts";
import type { ExportGraph } from "../src/export.ts";
import { emptyModel, run, snapshot, statements } from "./cypher-model.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(PKG, "src", "cli.ts");
const WINE = join(PKG, "examples", "wine");

const okb = (dir: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, "-C", dir, ...args], { encoding: "utf8", env: { ...process.env, SOURCE_DATE_EPOCH: "1790000000", NO_COLOR: "1" } });
  return { out: r.stdout, err: r.stderr, status: r.status };
};
const lines = (f: string): any[] => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const writeLines = (f: string, rows: any[]) => writeFileSync(f, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

let tmp: string;
let kb: string;

before(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "okb-since-")));
  kb = join(tmp, "wine");
  mkdirSync(kb);
  for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl"]) copyFileSync(join(WINE, f), join(kb, f));
  const r = okb(kb, "release", "1.0.0");
  assert.equal(r.status, 0, r.err + r.out);

  // Release 1.1.0: a changed value, a removed value, a removed instance, a new instance and a swapped link.
  const nodes = lines(join(kb, "nodes.jsonl"));
  const edges = lines(join(kb, "edges.jsonl"));
  const beaujolais = nodes.find((n) => n.id === "i.chateau-morgon-beaujolais-ygb1b8");
  beaujolais.values["s.body"] = "medium";
  delete beaujolais.values["s.tannin-level"];
  nodes.splice(nodes.findIndex((n) => n.id === "i.riesling-grape-139wgt"), 1);
  edges.splice(0, edges.length, ...edges.filter((e) => e.from !== "i.riesling-grape-139wgt" && e.to !== "i.riesling-grape-139wgt"));
  nodes.push({ id: "i.new-winery-aaaaaa", type: "Instance", name: "New Winery", values: { "s.location": "Oregon, USA" } });
  edges.push({ from: "i.new-winery-aaaaaa", type: "INSTANCE_OF", to: "c.winery" });
  const merlot = edges.find((e) => e.from === "i.sterling-vineyards-merlot-8nm0jf" && e.type === "MAKER");
  merlot.to = "i.new-winery-aaaaaa";
  writeLines(join(kb, "nodes.jsonl"), nodes);
  writeLines(join(kb, "edges.jsonl"), edges);
  const r2 = okb(kb, "release", "1.1.0");
  assert.equal(r2.status, 0, r2.err + r2.out);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const fullExport = (dir: string, ...flags: string[]) => okb(dir, "export", "--format", "cypher", ...flags).out;
const changeSet = (since: string, ...flags: string[]) => okb(kb, "export", "--format", "cypher", "--since", since, ...flags);

for (const flags of [[], ["--with-schema"], ["--no-inherited", "--include-unverified"]]) {
  describe(`a change set from 1.0.0 to 1.1.0 (${flags.join(" ") || "default flags"})`, () => {
    it("takes a database loaded from 1.0.0 to exactly what a load of 1.1.0 gives", () => {
      const cs = changeSet("1.0.0", ...flags);
      assert.equal(cs.status, 0, cs.err);
      const a = emptyModel();
      run(a, fullExport(join(kb, "releases", "1.0.0"), ...flags));
      assert.deepEqual([...a.releases], [["Wine and Food", "1.0.0"]]);
      run(a, cs.out);
      const b = emptyModel();
      run(b, fullExport(kb, ...flags));
      assert.deepEqual(snapshot(a), snapshot(b));
      assert.deepEqual([...a.releases], [["Wine and Food", "1.1.0"]]);
      // The change is real: the two releases differ, so the test isn't comparing two equal things.
      const before = emptyModel();
      run(before, fullExport(join(kb, "releases", "1.0.0"), ...flags));
      assert.notDeepEqual(snapshot(before), snapshot(b));
    });

    it("stops before changing anything at the wrong version", () => {
      const cs = changeSet("1.0.0", ...flags).out;
      const b = emptyModel();
      run(b, fullExport(kb, ...flags)); // already at 1.1.0
      const was = JSON.stringify(snapshot(b));
      assert.throws(() => run(b, cs), /guard/);
      assert.equal(JSON.stringify(snapshot(b)), was);
      const empty = emptyModel(); // a database that never had a release stamp
      assert.throws(() => run(empty, cs), /guard/);
      assert.equal(empty.nodes.size, 0);
      // Running it a second time after it succeeded is refused too.
      const a = emptyModel();
      run(a, fullExport(join(kb, "releases", "1.0.0"), ...flags));
      run(a, cs);
      assert.throws(() => run(a, cs), /guard/);
    });
  });
}

describe("what the script says", () => {
  it("names both versions, guards first, and moves the version last", () => {
    const text = changeSet("1.0.0").out;
    assert.match(text.split("\n")[0], /Wine and Food: change set from 1\.0\.0 to 1\.1\.0/);
    const st = statements(text);
    assert.match(st[0], /^OPTIONAL MATCH \(r:OkbRelease \{ontology: "Wine and Food"\}\)/);
    assert.match(st[0], /r\.version = "1\.0\.0"/);
    assert.match(st.at(-1)!, /^MATCH \(r:OkbRelease .*SET r\.version = "1\.1\.0"/);
    assert.match(text, /DETACH DELETE n;/);
    assert.match(text, /DELETE r;/);
    assert.match(text, /REMOVE n\.[`\w-]+;/);
    // deletes come before adds
    assert.ok(text.indexOf("DETACH DELETE") < text.indexOf("MERGE (n:OkbNode"));
    assert.ok(text.indexOf("DELETE r;") < text.indexOf("MERGE (a)-[r:"));
  });

  it("is deterministic, and the full export records the release it loads", () => {
    assert.equal(changeSet("1.0.0").out, changeSet("1.0.0").out);
    assert.match(fullExport(kb), /MERGE \(r:OkbRelease \{ontology: "Wine and Food"\}\) SET r\.version = "1\.1\.0";/);
    assert.doesNotMatch(readFileSync(join(WINE, "wine.cypher"), "utf8"), /OkbRelease/, "an unreleased KB's export has no release node");
  });

  it("accepts a git ref as well as a release folder", () => {
    const repo = join(tmp, "repo");
    mkdirSync(repo);
    const sh = (...a: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@e.x", "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", ...a], { cwd: repo, encoding: "utf8" });
    sh("init", "-q", "-b", "main");
    for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl"]) copyFileSync(join(kb, "releases", "1.0.0", f), join(repo, f));
    sh("add", "-A");
    sh("commit", "-q", "-m", "one");
    sh("tag", "v1.0.0");
    for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl", "manifest.json"]) copyFileSync(join(kb, f), join(repo, f));
    const viaFolder = changeSet("1.0.0").out;
    const viaRef = okb(repo, "export", "--format", "cypher", "--since", "v1.0.0");
    assert.equal(viaRef.status, 0, viaRef.err);
    assert.equal(viaRef.out, viaFolder);
  });

  it("refuses what it can't guard", () => {
    const bad = (args: string[], re: RegExp) => {
      const r = okb(kb, "export", ...args);
      assert.notEqual(r.status, 0);
      assert.match(r.err, re);
    };
    bad(["--format", "cypher", "--since", "1.1.0"], /same as the current version/);
    bad(["--format", "json", "--since", "1.0.0"], /only exists as --format cypher/);
    bad(["--format", "cypher", "--style", "simple", "--since", "1.0.0"], /batched/);
    bad(["--format", "cypher", "--since", "no-such-ref"], /git/);
    // The folder moved on without a release: the end version would be a lie.
    const dirty = join(tmp, "dirty");
    mkdirSync(dirty);
    for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl", "manifest.json"]) copyFileSync(join(kb, f), join(dirty, f));
    writeFileSync(join(dirty, "nodes.jsonl"), readFileSync(join(dirty, "nodes.jsonl"), "utf8") + JSON.stringify({ id: "i.x-bbbbbb", type: "Instance", name: "X" }) + "\n");
    cpReleases(kb, dirty);
    const r = okb(dirty, "export", "--format", "cypher", "--since", "1.0.0");
    assert.notEqual(r.status, 0);
    assert.match(r.err, /changed since release 1\.1\.0/);
  });
});

function cpReleases(from: string, to: string) {
  for (const v of ["1.0.0", "1.1.0"]) {
    mkdirSync(join(to, "releases", v), { recursive: true });
    for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl", "manifest.json"]) copyFileSync(join(from, "releases", v, f), join(to, "releases", v, f));
  }
}

describe("changeSetCypher on small graphs", () => {
  const g = (nodes: ExportGraph["nodes"], relationships: ExportGraph["relationships"]): ExportGraph => ({ format: "okb-export/2", ontology: "T", metaKbVersion: "x", notes: [], nodes, relationships });
  const from = { ontology: "T", version: "1.0.0" };
  const to = { ontology: "T", version: "2.0.0" };

  it("handles odd names, label order and removed edge properties", () => {
    const a = g(
      [
        { id: "a", labels: ["X", "Y"], properties: { okbId: "a", "odd key": 1, keep: "k" } },
        { id: "b", labels: ["X"], properties: { okbId: "b" } },
      ],
      [{ type: "KNOWS", from: "a", to: "b", properties: { since: 1, note: "x" } }],
    );
    const b = g(
      [
        { id: "a", labels: ["Y", "X"], properties: { okbId: "a", keep: "k" } }, // the odd key is gone; label order is not a change
        { id: "b", labels: ["X", "Z"], properties: { okbId: "b" } },
      ],
      [{ type: "KNOWS", from: "a", to: "b", properties: { since: 2 } }],
    );
    const cs = changeSetCypher(a, b, { from, to });
    assert.deepEqual(cs.summary, { nodesAdded: 0, nodesChanged: 2, nodesRemoved: 0, relationshipsAdded: 0, relationshipsChanged: 1, relationshipsRemoved: 0 });
    assert.match(cs.text, /REMOVE n\.`odd key`;/);
    assert.match(cs.text, /REMOVE r\.note;/);
    const ma = emptyModel();
    run(ma, `MERGE (r:OkbRelease {ontology: "T"}) SET r.version = "1.0.0";`);
    for (const n of a.nodes) ma.nodes.set(n.id, { labels: new Set(["OkbNode", ...n.labels]), props: { ...n.properties } });
    ma.rels.set(["a", "KNOWS", "b"].join("\0"), { since: 1, note: "x" });
    run(ma, cs.text);
    const mb = emptyModel();
    mb.releases.set("T", "2.0.0");
    for (const n of b.nodes) mb.nodes.set(n.id, { labels: new Set(["OkbNode", ...n.labels]), props: { ...n.properties } });
    mb.rels.set(["a", "KNOWS", "b"].join("\0"), { since: 2 });
    assert.deepEqual(snapshot(ma), snapshot(mb));
  });

  it("doesn't list a relationship that goes with a removed node, and keeps properties other systems added", () => {
    const a = g([{ id: "a", labels: ["X"], properties: { okbId: "a" } }, { id: "b", labels: ["X"], properties: { okbId: "b" } }], [{ type: "KNOWS", from: "a", to: "b", properties: {} }]);
    const b = g([{ id: "a", labels: ["X"], properties: { okbId: "a", n: 1 } }], []);
    const cs = changeSetCypher(a, b, { from, to });
    assert.equal(cs.summary.relationshipsRemoved, 0);
    assert.doesNotMatch(cs.text, /DELETE r;/);
    assert.match(cs.text, /SET n \+= row/);
    assert.doesNotMatch(cs.text, /SET n = row/);
  });
});

describe("comment lines in a script can't be ended by a name", () => {
  const evil = "x\nMATCH (n) DETACH DELETE n;//";
  const graph = (over: Partial<ExportGraph> = {}): ExportGraph => ({
    format: "okb-export/2", ontology: evil, metaKbVersion: "m", notes: [`a note\r${evil}`, "line\u2028two\u2029three\u0085four"],
    nodes: [{ id: "a", labels: ["T"], properties: { okbId: "a", name: "a" } }], relationships: [], ...over,
  });
  /** Every line that doesn't start a comment must be one the exporter meant to write. */
  const stray = (text: string) => text.split(/\r\n|[\n\r\u2028\u2029\u0085\v\f]/).filter((l) => l && !l.startsWith("//") && !/^(CREATE|UNWIND|MERGE|MATCH|OPTIONAL|WITH|RETURN|\]|\s+\{|  )/.test(l) || /^MATCH \(n\) DETACH/.test(l));
  it("the full script, in both styles, keeps a hostile name and note inside comments", async () => {
    const { toCypher } = await import("../src/export.ts");
    const release = { ontology: evil, version: "1.0.0\nMATCH (n) DETACH DELETE n;" };
    for (const style of ["batched", "simple"] as const) assert.deepEqual(stray(toCypher(graph(), { style, release })), [], style);
  });
  it("the change set keeps a hostile name, version and flags inside comments", () => {
    const from = { ontology: evil, version: "1.0.0\nDROP" };
    const to = { ontology: evil, version: "1.1.0\r\nDROP" };
    const { text } = changeSetCypher(graph(), graph({ nodes: [{ id: "b", labels: ["T"], properties: { okbId: "b" } }] }), { from, to, flags: `--x\n${evil}` });
    assert.deepEqual(stray(text), []);
  });
});
