import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { OkbNode } from "@ontology-kit/reader";
import { checkQuestionsThroughServer, describeResult, type CheckResult } from "../src/check.ts";
import { loadForServing } from "../src/serving.ts";
import { LUMEN, WINE, syntheticData, tempDir, writeFolder } from "./helpers.ts";

const CLI = path.join(import.meta.dirname, "..", "src", "cli.ts");

type Answer = { query: unknown; expect: string[]; match?: "exact" | "includes" } | null;

/** A copy of the Lumen fixture whose three questions carry the given stored answers (cq.1, cq.2, cq.3). */
function lumenWithAnswers(answers: Answer[]): string {
  const dir = tempDir("okb-mcp-check-");
  cpSync(LUMEN, dir, { recursive: true });
  const file = path.join(dir, "nodes.jsonl");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  for (const [i, answer] of answers.entries()) {
    const q = lines.find((n) => n.id === `cq.${i + 1}`)!;
    if (answer) q.answer = answer;
  }
  writeFileSync(file, lines.map((n) => JSON.stringify(n)).join("\n") + "\n");
  return dir;
}

const run = (folder: string, ...args: string[]) => spawnSync(process.execPath, [CLI, "check", folder, ...args], { encoding: "utf8" });
const results = (folder: string): Promise<CheckResult[]> => checkQuestionsThroughServer(loadForServing(folder).ontology);

test("every stored question on the wine example passes through the server's tools", async () => {
  const rs = await results(WINE);
  assert.equal(rs.length, 6);
  assert.deepEqual(rs.map((r) => r.status), Array(6).fill("pass"));
  // All three stored shapes were asked: relationship, property and slots, and a filter.
  assert.deepEqual([...new Set(rs.map((r) => r.tool))].sort(), ["find", "get", "traverse"]);
});

test("the report and exit code match okb cq check on a passing KB", () => {
  const r = run(WINE);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^6\. Which wines does a given winery produce\?: pass \(Chateau Morgon Beaujolais\)$/m);
  assert.match(r.stdout, /^2\. Is Bordeaux a red or white wine\?: pass \(red\)$/m);
});

test("Lumen questions with no stored answer are reported and don't fail the run", () => {
  const r = run(LUMEN);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /1\. When should I use a Modal instead of a Dialog\?: no answer stored/);
});

test("a stored answer the tools no longer give is a failure with the missing and extra names", async () => {
  const dir = lumenWithAnswers([
    { query: { traverse: { from: "Modal", slot: "builtOn" } }, expect: ["Popup"] },
    { query: { traverse: { from: "Button", slot: "shippedIn" } }, expect: ["lumen-web"] },
    { query: { find: { class: "Package", where: { platform: "ios" } } }, expect: ["lumen-ios"] },
  ]);
  const rs = await results(dir);
  assert.equal(rs[0]!.status, "pass");
  assert.equal(rs[1]!.status, "fail");
  assert.deepEqual(rs[1]!.extra, ["lumen-ios"]);
  assert.match(describeResult(rs[1]!), /^2\. Which components must be accessible by name\?: fail, extra lumen-ios$/);
  assert.equal(rs[2]!.status, "pass", describeResult(rs[2]!));

  const r = run(dir);
  assert.equal(r.status, 1);
  const json = run(dir, "--json");
  assert.equal(json.status, 1);
  const parsed = JSON.parse(json.stdout) as CheckResult[];
  assert.deepEqual(parsed.map((p) => p.status), ["pass", "fail", "pass"]);
});

test("includes lets extra names through, as in okb cq check", async () => {
  const dir = lumenWithAnswers([{ query: { traverse: { from: "Button", slot: "shippedIn" } }, expect: ["lumen-web"], match: "includes" }, null, null]);
  assert.equal((await results(dir))[0]!.status, "pass");
});

test("a name the server can't resolve fails with the server's message", async () => {
  const dir = lumenWithAnswers([{ query: { traverse: { from: "Nonesuch", slot: "builtOn" } }, expect: ["Popup"] }, null, null]);
  const [r] = await results(dir);
  assert.equal(r!.status, "fail");
  assert.match(r!.error ?? "", /Nonesuch/);
  assert.match(describeResult(r!), /: can't run the query: /);
});

test("a stored query the tools can't express says so, fails, and doesn't crash or pass", async () => {
  const dir = lumenWithAnswers([
    // Several values for one property mean "all of them"; the find tool takes one value per property.
    { query: { find: { class: "Component", where: { size: ["small", "large"] } } }, expect: ["Button"] },
    // A property read backwards: the tools read a property from the thing that has it.
    { query: { traverse: { from: "ios", slot: "platform", direction: "in" } }, expect: ["lumen-ios"] },
    // A shape the reader doesn't know.
    { query: { count: { class: "Button" } }, expect: ["3"] },
  ]);
  const rs = await results(dir);
  assert.deepEqual(rs.map((r) => r.status), ["unsupported", "unsupported", "unsupported"]);
  assert.match(describeResult(rs[0]!), /^1\. When should I use a Modal instead of a Dialog\?: can't be asked through the tools: .*several values/);
  assert.match(rs[1]!.unsupported ?? "", /property/);
  assert.match(rs[2]!.unsupported ?? "", /isn't one the tools understand/);

  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /can't be asked through the tools/);
});

test("usage errors exit 2", () => {
  assert.equal(spawnSync(process.execPath, [CLI, "check"], { encoding: "utf8" }).status, 2);
  assert.equal(run(path.join(tempDir(), "missing")).status, 2);
});

/** A copy of the wine example (its three data files) whose cq.4mz6a9 carries the given stored answer. */
function wineWithAnswer(answer: Answer): string {
  const dir = tempDir("okb-mcp-check-wine-");
  mkdirSync(dir, { recursive: true });
  for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl"]) cpSync(path.join(WINE, f), path.join(dir, f));
  const file = path.join(dir, "nodes.jsonl");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  lines.find((n) => n.id === "cq.4mz6a9")!.answer = answer;
  writeFileSync(file, lines.map((n) => JSON.stringify(n)).join("\n") + "\n");
  return dir;
}

const cq4 = (rs: CheckResult[]) => rs.find((r) => r.id === "cq.4mz6a9")!;

test("an explicit direction is relative to the slot named, as in okb cq check, even for an inverse slot", async () => {
  // produces is the inverse of maker: "out" of produces is Winery -> Wine, which the tool reads as direction "in".
  const out = await results(wineWithAnswer({ query: { traverse: { from: "Chateau Morgon", slot: "produces", direction: "out" } }, expect: ["Chateau Morgon Beaujolais"] }));
  assert.equal(cq4(out).status, "pass", describeResult(cq4(out)));
  // "in" on produces reads Wine -> Winery.
  const back = await results(wineWithAnswer({ query: { traverse: { from: "Chateau Morgon Beaujolais", slot: "produces", direction: "in" } }, expect: ["Chateau Morgon"] }));
  assert.equal(cq4(back).status, "pass", describeResult(cq4(back)));
  // The stored slot itself is unchanged, and an omitted direction still means the slot's own.
  const stored = await results(wineWithAnswer({ query: { traverse: { from: "Chateau Morgon Beaujolais", slot: "maker", direction: "out" } }, expect: ["Chateau Morgon"] }));
  assert.equal(cq4(stored).status, "pass", describeResult(cq4(stored)));
});

test("when both ends of a link are starting points, the far end is the one the traversal reached", async () => {
  // Reading produces backwards through its declared inverse prints "Winery —produces→ Wine"; the wine is the far end.
  const rs = await results(wineWithAnswer({ query: { traverse: { from: ["Chateau Morgon", "Chateau Morgon Beaujolais"], slot: "produces" } }, expect: ["Chateau Morgon Beaujolais"] }));
  assert.equal(cq4(rs).status, "pass", describeResult(cq4(rs)));
  assert.deepEqual(cq4(rs).actual, ["Chateau Morgon Beaujolais"]);
  const stored = await results(wineWithAnswer({ query: { traverse: { from: ["Chateau Morgon", "Chateau Morgon Beaujolais"], slot: "maker" } }, expect: ["Chateau Morgon"] }));
  assert.deepEqual(cq4(stored).actual, ["Chateau Morgon"]);
});

test("a property value with a comma in it is one answer, and a list of values is still several", async () => {
  const { nodes, edges } = syntheticData();
  const rec = (id: string) => nodes.find((n) => n.id === id) as unknown as Record<string, unknown>;
  rec("i.tides")!.values = { "s.genre": "ACME, Inc.", "s.tags": ["a, b", "plain", 'say "hi"'] };
  nodes.push(
    ...([
    { type: "Slot", id: "s.tags", name: "tags", valueType: "String", cardinality: "multiple" },
    { type: "CompetencyQuestion", id: "cq.1", text: "genre?", createdAt: "2026-01-01T00:00:00Z", answer: { query: { traverse: { from: "Tides", slot: "genre" } }, expect: ["ACME, Inc."] } },
    { type: "CompetencyQuestion", id: "cq.2", text: "tags?", createdAt: "2026-01-01T00:00:01Z", answer: { query: { traverse: { from: "Tides", slot: "tags" } }, expect: ["a, b", "plain", 'say "hi"'] } },
  ] as unknown as OkbNode[]),
  );
  edges.push({ from: "c.book", type: "HAS_SLOT", to: "s.genre" }, { from: "c.book", type: "HAS_SLOT", to: "s.tags" });
  const rs = await results(writeFolder(nodes, edges));
  assert.deepEqual(rs.map((r) => r.status), ["pass", "pass"], rs.map(describeResult).join("\n"));
  assert.deepEqual(rs[0]!.actual, ["ACME, Inc."]);
});

test("a value that looks like inheritance metadata, or has a line break, is read whole", async () => {
  const { nodes, edges } = syntheticData();
  const rec = (id: string) => nodes.find((n) => n.id === id) as unknown as Record<string, unknown>;
  rec("i.tides")!.values = { "s.genre": "message (from Ann)", "s.note": "first line\nsecond line" };
  nodes.push(
    ...([
      { type: "Slot", id: "s.note", name: "note", valueType: "String", cardinality: "single" },
      { type: "CompetencyQuestion", id: "cq.1", text: "genre?", createdAt: "2026-01-01T00:00:00Z", answer: { query: { traverse: { from: "Tides", slot: "genre" } }, expect: ["message (from Ann)"] } },
      { type: "CompetencyQuestion", id: "cq.2", text: "note?", createdAt: "2026-01-01T00:00:01Z", answer: { query: { traverse: { from: "Tides", slot: "note" } }, expect: ["first line\nsecond line"] } },
      // A wrong expectation that only matches the damaged reading must fail.
      { type: "CompetencyQuestion", id: "cq.3", text: "genre, damaged?", createdAt: "2026-01-01T00:00:02Z", answer: { query: { traverse: { from: "Tides", slot: "genre" } }, expect: ["message"] } },
      { type: "CompetencyQuestion", id: "cq.4", text: "note, first line only?", createdAt: "2026-01-01T00:00:03Z", answer: { query: { traverse: { from: "Tides", slot: "note" } }, expect: ["first line"] } },
    ] as unknown as OkbNode[]),
  );
  edges.push({ from: "c.book", type: "HAS_SLOT", to: "s.genre" }, { from: "c.book", type: "HAS_SLOT", to: "s.note" });
  const rs = await results(writeFolder(nodes, edges));
  assert.deepEqual(rs.map((r) => r.status), ["pass", "pass", "fail", "fail"], rs.map(describeResult).join("\n"));
});

test("a class's fixed value that has a comma and a dash in it is one answer", async () => {
  const { nodes, edges } = syntheticData();
  const book = nodes.find((n) => n.id === "c.book") as unknown as Record<string, unknown>;
  book.fixedValues = { "s.genre": "ACME, Inc. — Global" };
  nodes.push(
    ...([
      { type: "CompetencyQuestion", id: "cq.1", text: "genre?", createdAt: "2026-01-01T00:00:00Z", answer: { query: { traverse: { from: "Book", slot: "genre" } }, expect: ["ACME, Inc. — Global"] } },
      { type: "CompetencyQuestion", id: "cq.2", text: "genre, cut?", createdAt: "2026-01-01T00:00:01Z", answer: { query: { traverse: { from: "Book", slot: "genre" } }, expect: ["ACME", "Inc."] } },
    ] as unknown as OkbNode[]),
  );
  edges.push({ from: "c.book", type: "HAS_SLOT", to: "s.genre" });
  const rs = await results(writeFolder(nodes, edges));
  assert.deepEqual(rs.map((r) => r.status), ["pass", "fail"], rs.map(describeResult).join("\n"));
  assert.deepEqual(rs[0]!.actual, ["ACME, Inc. — Global"]);
});

test("a class's fixed value that contains an inherited-from separator in the middle is one answer", async () => {
  const { nodes, edges } = syntheticData();
  const book = nodes.find((n) => n.id === "c.book") as unknown as Record<string, unknown>;
  book.fixedValues = { "s.genre": "ACME (inherited from Ann) Global" };
  nodes.push(
    { type: "CompetencyQuestion", id: "cq.1", text: "genre?", createdAt: "2026-01-01T00:00:00Z", answer: { query: { traverse: { from: "Book", slot: "genre" } }, expect: ["ACME (inherited from Ann) Global"] } } as unknown as OkbNode,
    { type: "CompetencyQuestion", id: "cq.2", text: "genre, cut?", createdAt: "2026-01-01T00:00:01Z", answer: { query: { traverse: { from: "Book", slot: "genre" } }, expect: ["ACME"] } } as unknown as OkbNode,
  );
  edges.push({ from: "c.book", type: "HAS_SLOT", to: "s.genre" });
  const rs = await results(writeFolder(nodes, edges));
  assert.deepEqual(rs.map((r) => r.status), ["pass", "fail"], rs.map(describeResult).join("\n"));
  assert.deepEqual(rs[0]!.actual, ["ACME (inherited from Ann) Global"]);
});
