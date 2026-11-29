// okb cq answer and okb cq check (issue #97): stored queries, expected names, and the failures they report.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { OkbError, Ontology, query, resultNames } from "@ontology-kit/reader";
import { checkQuestion, checkQuestions, compare, describeResult, evaluate, parseQuery } from "../src/cqanswer.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(PKG, "src", "cli.ts");
const WINE = join(PKG, "examples", "wine");

function okb(cwd: string, ...args: string[]) {
  const r = spawnSync("node", [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("queries", () => {
  const wine = Ontology.load(WINE);
  const run = (q: object) => evaluate(wine, parseQuery(JSON.stringify(q)));

  it("find returns instances of a class and its subclasses that match slot values, including fixed ones", () => {
    assert.deepEqual(run({ find: { class: "Wine", where: { color: "red" } } }), ["Chateau Morgon Beaujolais", "Sterling Vineyards Merlot"]);
    assert.deepEqual(run({ find: { class: "Wine", where: { color: "white" } } }), []);
    assert.deepEqual(run({ find: { class: "Merlot", where: { body: "medium", sugar: "dry" } } }), ["Sterling Vineyards Merlot"]);
  });
  it("traverse reads relationships (either direction) and class-level values", () => {
    assert.deepEqual(run({ traverse: { from: "Chateau Morgon", slot: "produces" } }), ["Chateau Morgon Beaujolais"]);
    assert.deepEqual(run({ traverse: { from: "Chateau Morgon Beaujolais", slot: "maker" } }), ["Chateau Morgon"]);
    assert.deepEqual(run({ traverse: { from: "Bordeaux", slot: "color" } }), ["red"]);
  });
  it("slots lists what a class has", () => {
    assert.ok(run({ slots: { of: "RedWine" } }).includes("tanninLevel"));
  });
  it("rejects a query with the wrong shape, and a name that doesn't exist", () => {
    assert.throws(() => parseQuery("{nope"), OkbError);
    assert.throws(() => parseQuery('{"find":{"class":"Wine"},"slots":{"of":"Wine"}}'), /one key/);
    assert.throws(() => parseQuery('{"find":{"class":"Wine","color":"red"}}'), /doesn't take "color"/);
    assert.throws(() => parseQuery('{"traverse":{"from":"Wine"}}'), /needs "slot"/);
    assert.throws(() => run({ find: { class: "Nope" } }), OkbError);
  });
  it("compares names ignoring case; exact fails on extras, includes doesn't", () => {
    assert.equal(compare(["A", "B"], { query: {}, expect: ["a", "b"] }).status, "pass");
    const exact = compare(["A", "B"], { query: {}, expect: ["a", "c"] });
    assert.deepEqual([exact.status, exact.missing, exact.extra], ["fail", ["c"], ["B"]]);
    assert.equal(compare(["A", "B"], { query: {}, expect: ["a"], match: "includes" }).status, "pass");
    assert.equal(compare(["A"], { query: {}, expect: ["a", "c"], match: "includes" }).status, "fail");
  });
  it("the reader's query layer returns the stored expected names for every wine question", () => {
    const answered = wine.ofType("CompetencyQuestion").filter((q) => q.answer);
    assert.equal(answered.length, 6);
    for (const q of answered) {
      const a = q.answer!;
      const names = resultNames(query(wine, a.query));
      assert.deepEqual(names, evaluate(wine, a.query), q.text);
      assert.equal(compare(names, a).status, "pass", q.text);
    }
  });
  it("notes a stored where with * (now \"has any value\") on a check result", () => {
    const q = wine.ofType("CompetencyQuestion")[0];
    const stored = { ...q, answer: { query: { find: { class: "Wine", where: { color: "*" } } }, expect: ["Chateau Morgon Beaujolais", "Sterling Vineyards Merlot"] } };
    const r = checkQuestion(wine, stored as typeof q);
    assert.match(describeResult(r), /Note: "\*" in where means "has any value"/);
    assert.equal(r.status, "pass");
  });
  it("every wine question has an expected answer and passes", () => {
    const results = checkQuestions(wine);
    assert.equal(results.length, 6);
    assert.deepEqual(results.filter((r) => r.status !== "pass"), []);
  });
});

describe("okb cq answer and okb cq check", () => {
  let tmp: string;
  let dir: string;
  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "okb-cq-"));
    dir = join(tmp, "kb");
    mkdirSync(dir);
    for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl"]) copyFileSync(join(WINE, f), join(dir, f));
  });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  it("passes on the wine example", () => {
    const r = okb(dir, "cq", "check");
    assert.equal(r.code, 0, r.out + r.err);
    const json = JSON.parse(okb(dir, "cq", "check", "--json").out);
    assert.equal(json.length, 6);
    assert.ok(json.every((x: any) => x.status === "pass"));
  });
  it("stores an answer and refuses a query that can't run", () => {
    const ok = okb(dir, "cq", "answer", "1", "--query", '{"slots":{"of":"Wine"}}', "--expect", "color", "--includes");
    assert.equal(ok.code, 0, ok.err);
    const q = JSON.parse(okb(dir, "cq", "list", "--json").out)[0];
    assert.deepEqual(q.answer, { query: { slots: { of: "Wine" } }, expect: ["color"], match: "includes" });
    const bad = okb(dir, "cq", "answer", "1", "--query", '{"find":{"class":"Nope"}}', "--expect", "x");
    assert.equal(bad.code, 2);
    assert.match(bad.err, /Nope/);
    assert.equal(okb(dir, "cq", "answer", "1", "--query", "{}").code, 2);
    assert.equal(okb(dir, "cq", "answer", "1", "--query", "{}", "--expect", "x", "--exact", "--includes").code, 2);
  });
  it("fails with the missing name when an instance the answer needs is removed", () => {
    const f = join(dir, "nodes.jsonl");
    const nodes = readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const gone = nodes.find((n) => n.name === "Sterling Vineyards Merlot");
    writeFileSync(f, nodes.filter((n) => n !== gone).map((n) => JSON.stringify(n)).join("\n") + "\n");
    const edges = join(dir, "edges.jsonl");
    writeFileSync(edges, readFileSync(edges, "utf8").split("\n").filter((l) => l && !l.includes(gone.id)).join("\n") + "\n");
    const r = okb(dir, "cq", "check");
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /missing Sterling Vineyards Merlot/);
    const check = JSON.parse(okb(dir, "check", "--json").out);
    assert.equal(check.ok, false);
    assert.ok(check.steps.some((s: any) => s.id === "competency-questions" && s.status === "fail"));
  });
  it("reports a question with no answer stored without failing", () => {
    const blank = join(tmp, "blank");
    mkdirSync(blank);
    for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl"]) copyFileSync(join(WINE, f), join(blank, f));
    const nodes = readFileSync(join(blank, "nodes.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    for (const n of nodes) delete n.answer;
    writeFileSync(join(blank, "nodes.jsonl"), nodes.map((n) => JSON.stringify(n)).join("\n") + "\n");
    const r = okb(blank, "cq", "check");
    assert.equal(r.code, 0);
    assert.match(r.out, /no answer stored/);
  });
});
