import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Ontology, edgeProps } from "@ontology-kit/reader";
import { OkbMcpError } from "../src/errors.ts";
import { holdBack, isVerified, loadForServing } from "../src/serving.ts";
import { relationshipsOf, resolve } from "../src/graph.ts";
import { ESPRESSO, LUMEN, WINE, okb, okbBuiltWithUnverifiedRule, synthetic, syntheticData, syntheticFolder, tempDir, writeFolder } from "./helpers.ts";

test("loads a folder with the reader and holds nothing back when every rule is verified", () => {
  for (const folder of [LUMEN, WINE, ESPRESSO]) {
    const { ontology, held, root } = loadForServing(folder);
    assert.equal(root, path.resolve(folder));
    assert.deepEqual(held, { rules: 0, links: 0 }, folder);
    assert.ok(ontology.ofType("Class").length > 0);
  }
  assert.equal(loadForServing(LUMEN).ontology.ofType("Rule").length, 8);
});

test("reads a folder still on nodes.json and edges.json (an older okb-lpg version)", () => {
  const dir = tempDir();
  const lines = (f: string) => readFileSync(path.join(LUMEN, f), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  writeFileSync(path.join(dir, "okb.json"), JSON.stringify({ format: "okb-lpg/2", name: "Old", currentStep: 8 }));
  writeFileSync(path.join(dir, "nodes.json"), JSON.stringify(lines("nodes.jsonl")));
  writeFileSync(path.join(dir, "edges.json"), JSON.stringify(lines("edges.jsonl")));
  const { ontology } = loadForServing(dir);
  assert.equal(ontology.ofType("Rule").length, 8);
});

test("refuses a folder that isn't an ontology, with the reader's message", () => {
  assert.throws(() => loadForServing(tempDir()), (e: unknown) => e instanceof OkbMcpError && /No ontology found/.test(e.message));
});

test("resolves names loosely: spacing, case, ids, type prefixes and synonyms", () => {
  const ont = loadForServing(LUMEN).ontology;
  for (const ref of ["Segmented Control", "segmentedcontrol", "segmented-control", "c.segmented-control", "class:SegmentedControl"]) {
    assert.equal(resolve(ont, ref).id, "c.segmented-control", ref);
  }
  assert.equal(resolve(synthetic(), "volume").id, "c.book");
});

test("a class beats a slot of the same name, and unknown names suggest alternatives", () => {
  const ont = synthetic();
  assert.equal(resolve(ont, "genre").id, "c.genre");
  assert.equal(resolve(ont, "slot:genre").id, "s.genre");
  assert.throws(() => resolve(loadForServing(LUMEN).ontology, "Segmented Wizard"), (e: unknown) => e instanceof OkbMcpError && /Similar: SegmentedControl/.test(e.message));
});

// Holding back rules that aren't verified ------------------------------

test("by default only verified rules are served, and everything that leans on the others goes with them", () => {
  const { ontology: ont, held } = loadForServing(syntheticFolder());
  assert.deepEqual(ont.ofType("Rule").map((r) => r.id), ["rule.corrected"]);
  assert.deepEqual(held, { rules: 3, links: 1 });
  assert.equal(ont.get("rule.overreach"), undefined);
  // The link justified only by a held-back rule is gone; the instances stay.
  assert.deepEqual(relationshipsOf(ont, resolve(ont, "Ann")).map((r) => r.other.id), ["i.tides"]);
  assert.ok(ont.get("i.echoes"));
  // The inverse reads the same stored edges, so the link is gone from the other end too.
  assert.deepEqual(relationshipsOf(ont, resolve(ont, "Echoes")), []);
  // Quotes cited only by held-back rules are gone; the verified rule's quote stays.
  assert.deepEqual(ont.sources("src.guide", "PART_OF"), ["loc.guide.1"]);
  assert.equal(ont.get("loc.guide.2"), undefined);
  assert.equal(ont.sources("c.book", "GOVERNS").length, 1);
});

test("includeUnverified serves everything, with the link and its rule", () => {
  const { ontology: ont, held } = loadForServing(syntheticFolder(), { includeUnverified: true });
  assert.equal(ont.ofType("Rule").length, 4);
  assert.deepEqual(held, { rules: 0, links: 0 });
  const wrote = relationshipsOf(ont, resolve(ont, "Ann")).find((r) => r.other.id === "i.echoes");
  assert.equal(wrote?.props.rule, "rule.overreach");
  assert.equal(ont.sources("src.guide", "PART_OF").length, 3);
});

test("a shared quote survives while any verified rule or node still cites it", () => {
  const { nodes, edges } = syntheticData();
  // The unsupported rule also cites the quote the corrected rule cites.
  edges.push({ from: "rule.unsupported", type: "CITES", to: "loc.guide.1" });
  const ont = loadForServing(writeFolder(nodes, edges)).ontology;
  assert.ok(ont.get("loc.guide.1"));
  assert.equal(ont.get("loc.guide.3"), undefined);
});

test("the edges a held-back rule has in the rule layer go too: REFINES and FULFILLS", () => {
  const { nodes, edges } = syntheticData();
  edges.push(
    { from: "rule.overreach", type: "REFINES", to: "rule.corrected", adds: "always" },
    { from: "i.tides", type: "FULFILLS", to: "rule.overreach" },
    { from: "i.tides", type: "FULFILLS", to: "rule.corrected" },
  );
  const { ontology } = loadForServing(writeFolder(nodes, edges));
  assert.deepEqual(ontology.edges.filter((e) => e.type === "REFINES"), []);
  assert.deepEqual(ontology.edges.filter((e) => e.type === "FULFILLS").map((e) => e.to), ["rule.corrected"]);
});

test("holdBack leaves the edges' properties alone and returns the counts", () => {
  const { nodes, edges } = syntheticData();
  edges.push({ from: "i.ann", type: "WROTE", to: "i.tides", condition: "x" } as never);
  const held = holdBack(nodes, edges);
  assert.equal(held.held.links, 1);
  assert.ok(held.edges.some((e) => e.type === "WROTE" && edgeProps(e).condition === "x"));
  assert.equal(holdBack(nodes.filter((n) => n.type !== "Rule"), edges.filter((e) => !e.type.match(/GOVERNS|CITES/) && !edgeProps(e).rule)).held.rules, 0);
});

test("verified means SUPPORTED, and an approved correction is SUPPORTED", () => {
  const rule = (verification?: object) => ({ type: "Rule", id: "r", verification }) as never;
  assert.equal(isVerified(rule({ status: "SUPPORTED" })), true);
  assert.equal(isVerified(rule({ status: "SUPPORTED", approvedAfter: "OVERREACH" })), true);
  for (const status of ["OVERREACH", "UNSUPPORTED"]) assert.equal(isVerified(rule({ status })), false);
  assert.equal(isVerified(rule()), false);
});

test("a KB built by the real okb CLI: its unverified rule, quote and link are held back, and the rest is served", () => {
  const { dir, ruleId, quoteId, quote } = okbBuiltWithUnverifiedRule();
  const full = Ontology.load(dir);
  assert.ok(full.get(ruleId) && full.get(quoteId), "the folder holds them");
  assert.equal(full.edges.filter((e) => edgeProps(e).rule === ruleId).length, 1);

  const { ontology, held } = loadForServing(dir);
  assert.deepEqual(held, { rules: 1, links: 1 });
  assert.equal(ontology.get(ruleId), undefined);
  assert.equal(ontology.get(quoteId), undefined);
  assert.ok(!JSON.stringify([ontology.nodes, ontology.edges]).includes(quote), "the quote's text is in no node or edge");
  assert.ok(!JSON.stringify([ontology.nodes, ontology.edges]).includes(ruleId), "nor is the rule's id");
  const shippedIn = ontology.rel.edgeTypes().get("SHIPPED_IN")!;
  assert.deepEqual(ontology.rel.values("c.modal", shippedIn).map((id) => ontology.label(id)), ["lumen-web"]);
  assert.deepEqual(full.rel.values("c.modal", shippedIn).map((id) => full.label(id)).sort(), ["lumen-ios", "lumen-web"]);
  // Everything verified is still there: the same rules, and the same links except the justified one.
  assert.equal(ontology.ofType("Rule").length, 8);
  // Only the rule's own edges (governs, cites), the quote's place in its source and the justified link went.
  assert.equal(ontology.edges.length, full.edges.length - 4);
  assert.deepEqual(loadForServing(dir, { includeUnverified: true }).held, { rules: 0, links: 0 });
  assert.equal(loadForServing(dir, { includeUnverified: true }).ontology.ofType("Rule").length, 9);
  // Once it's verified through okb, it is served.
  okb(dir, "verify", ruleId, "--status", "SUPPORTED");
  assert.deepEqual(loadForServing(dir).held, { rules: 0, links: 0 });
});

test("root is the folder that holds okb.json, even when the path names a subfolder", () => {
  const sub = path.join(LUMEN, "docs");
  for (const options of [{}, { includeUnverified: true }]) assert.equal(loadForServing(sub, options).root, path.resolve(LUMEN));
  const { dir } = okbBuiltWithUnverifiedRule();
  assert.equal(loadForServing(path.join(dir, "docs")).root, path.resolve(dir), "also when rules are held back and the view is rebuilt");
});
