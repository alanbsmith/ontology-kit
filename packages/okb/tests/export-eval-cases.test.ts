// okb export --format eval-cases (issue #165, decision 0036): shape, skipped questions, the pinned release.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { Ontology } from "@ontology-kit/reader";
import { EVAL_CASES_FORMAT, exportEvalCases } from "../src/export-eval-cases.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(PKG, "src", "cli.ts");
const ESPRESSO = join(PKG, "examples", "espresso");
const ENV = { ...process.env, SOURCE_DATE_EPOCH: "1790000000", NO_COLOR: "1" };

let tmp: string;
let kb: string;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "okb-eval-cases-"));
  kb = join(tmp, "espresso");
  mkdirSync(kb);
  for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl"]) cpSync(join(ESPRESSO, f), join(kb, f));
  // A release pins the registered source files too.
  cpSync(join(ESPRESSO, "tutorial-src", "sources"), join(kb, "tutorial-src", "sources"), { recursive: true });
});
after(() => rmSync(tmp, { recursive: true, force: true }));

function okb(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "-C", kb, ...args], { encoding: "utf8", env: ENV });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

describe("eval cases", () => {
  it("exports a case for each question with a stored answer and skips the rest", () => {
    const e = exportEvalCases(Ontology.load(ESPRESSO));
    assert.equal(e.format, EVAL_CASES_FORMAT);
    assert.equal(e.kb.name, "Espresso drinks");
    assert.deepEqual(e.cases.map((c) => c.number), [1, 2, 3, 4, 5]);
    assert.deepEqual(e.skipped.map((s) => s.number), [6]);
    assert.match(e.skipped[0].reason, /no stored answer/);
  });

  it("a case holds the question, the stored query, the expected names and what the question needs", () => {
    const c = exportEvalCases(Ontology.load(ESPRESSO)).cases.find((x) => x.number === 5)!;
    assert.deepEqual(Object.keys(c).sort(), ["expect", "id", "match", "needs", "number", "query", "question"]);
    assert.equal(c.question, "Which drinks on the menu come with chocolate?");
    assert.deepEqual(c.query, { find: { class: "Drink", where: { contains: "Chocolate syrup" } } });
    assert.deepEqual(c.expect, ["Vertex mocha"]);
    assert.equal(c.match, "exact");
    assert.ok(c.needs.length > 0);
    for (const n of c.needs) assert.deepEqual(Object.keys(n), ["id", "type", "name"]);
  });

  it("names no version before a release, and says so", () => {
    const e = exportEvalCases(Ontology.load(ESPRESSO));
    assert.deepEqual(e.kb, { name: "Espresso drinks", id: null, version: null });
    assert.match(e.notes[0], /okb release/);
  });

  it("records the released version and the release id", () => {
    assert.equal(okb("release", "1.0.0").status, 0);
    const r = okb("export", "--format", "eval-cases");
    assert.equal(r.status, 0, r.err);
    const e = JSON.parse(r.out);
    assert.deepEqual(e.kb, { name: "Espresso drinks", id: "espresso-drinks", version: "1.0.0" });
    assert.deepEqual(e.notes, []);
  });

  it("writes a file with --out and says what it skipped", () => {
    const out = join(tmp, "cases.json");
    const r = okb("export", "--format", "eval-cases", "--out", out);
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /5 eval cases from release 1\.0\.0, skipped 1 with no stored answer \(6\)/);
    assert.equal(JSON.parse(readFileSync(out, "utf8")).cases.length, 5);
  });

  it("refuses when the folder changed since the release, because the version would be wrong", () => {
    writeFileSync(join(kb, "nodes.jsonl"), readFileSync(join(kb, "nodes.jsonl"), "utf8") + "\n");
    const r = okb("export", "--format", "eval-cases");
    assert.equal(r.status, 2);
    assert.match(r.err, /changed since release 1\.0\.0/);
  });

  it("refuses flags that belong to the other formats", () => {
    const r = okb("export", "--format", "eval-cases", "--no-rules");
    assert.equal(r.status, 2);
    assert.match(r.err, /doesn't take --no-rules/);
  });

  it("refuses a KB that names a version but has no manifest.json, instead of writing a null id", () => {
    const dir = join(tmp, "no-manifest");
    mkdirSync(dir);
    for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl"]) cpSync(join(ESPRESSO, f), join(dir, f));
    const manifest = JSON.parse(readFileSync(join(dir, "okb.json"), "utf8"));
    writeFileSync(join(dir, "okb.json"), JSON.stringify({ ...manifest, version: "2.0.0" }));
    assert.throws(() => exportEvalCases(Ontology.load(dir)), /no manifest\.json|There is no manifest\.json/i);
  });
});
