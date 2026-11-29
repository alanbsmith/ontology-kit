import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { today } from "../src/clock.ts";
import { cmdAnchor, renderCheatSheet, renderCliDocs } from "../src/clidocs.ts";
import { cheatSheet, COMMANDS, documented } from "../src/commands.ts";
import { MetaKB } from "../src/metakb.ts";
import { SITE_URL, ruleUrl } from "../src/site.ts";
import * as naming from "../src/naming.ts";
import { findQuote } from "../src/quotes.ts";
import { Ontology, type OkbNode } from "@ontology-kit/reader";
import * as ops from "../src/ops.ts";
import { runChecks } from "../src/checks.ts";
import { STEP_CHECKS, computeStatus } from "../src/status.ts";
import { exportGraph, toCypher } from "../src/export.ts";
import { buildReview } from "../src/review.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// docs/ lives at the repo root, two levels above this package.
const REPO = dirname(dirname(ROOT));

describe("naming", () => {
  it("converts between styles", () => {
    assert.equal(naming.convert("red wine", "PascalCase"), "RedWine");
    assert.equal(naming.convert("RedWine", "camelCase"), "redWine");
    assert.equal(naming.convert("tanninLevel", "snake_case"), "tannin_level");
    assert.equal(naming.convert("red_wine", "Title Case"), "Red Wine");
  });
  it("guesses plurals conservatively", () => {
    for (const w of ["Wines", "Wineries", "Grapes", "Children"]) assert.ok(naming.isPlural(w), w);
    for (const w of ["Wine", "Glass", "Status", "Analysis", "Rosé", "Bordeaux", "Series"]) assert.ok(!naming.isPlural(w), w);
    assert.equal(naming.singularize("Wineries"), "Winery");
    assert.equal(naming.pluralize("Winery"), "Wineries");
  });
});

describe("quotes", () => {
  it("matches across line breaks, split words, curly quotes and page numbers", () => {
    const pages = ["...instances of those classes will have to migrate often from one class t o\n", "18\nanother. More “text”."];
    assert.deepEqual(findQuote("will have to migrate often from one class to another.", pages), { found: true, pages: [1, 2] });
    assert.equal(findQuote("More \"text\".", pages).found, true);
    assert.equal(findQuote("migrate rarely", pages).found, false);
  });
  it("supports ... gaps, in order", () => {
    const pages = ["alpha beta gamma delta"];
    assert.equal(findQuote("alpha ... delta", pages).found, true);
    assert.equal(findQuote("delta ... alpha", pages).found, false);
  });
});

describe("meta-KB", () => {
  const meta = MetaKB.get();
  it("every sourced rule cites at least one verbatim quote", () => {
    for (const r of meta.ofType("Rule")) {
      if (r.basis === "operational") continue;
      assert.ok(meta.citations(r.id).length > 0, r.key);
    }
  });
  it("modality never exceeds what severity allows without a stated reason", () => {
    const def: Record<string, string> = { MUST: "error", MUST_NOT: "error", SHOULD: "warning", SHOULD_NOT: "warning", MAY: "info" };
    for (const r of meta.ofType("Rule")) if (r.severity !== def[r.modality]) assert.ok(r.severityReason, r.key);
  });
  it("was built from the current YAML (run pnpm build:meta if this fails)", () => {
    const before = readFileSync(join(ROOT, "meta-kb/data/nodes.json"), "utf8");
    execFileSync(process.execPath, [join(ROOT, "meta-kb/build.ts")], { stdio: "ignore" });
    assert.equal(readFileSync(join(ROOT, "meta-kb/data/nodes.json"), "utf8"), before);
  });
  it("explain resolves rules, concepts, aliases and step numbers", () => {
    assert.equal(meta.resolve("hier-no-cycles")[0].id, "rule.hier-no-cycles");
    assert.equal(meta.resolve("range")[0].id, "concept.range");
    assert.equal(meta.resolve("is-a")[0].id, "concept.subclass");
    assert.equal(meta.resolve("4")[0].id, "step.4-classes");
  });
});

describe("dates", () => {
  it("SOURCE_DATE_EPOCH pins today(), and a bad value is refused", () => {
    const saved = process.env.SOURCE_DATE_EPOCH;
    try {
      process.env.SOURCE_DATE_EPOCH = String(Date.parse("2026-09-23T23:59:59Z") / 1000);
      assert.equal(today(), "2026-09-23");
      process.env.SOURCE_DATE_EPOCH = "yesterday";
      assert.throws(() => today(), /whole seconds/);
      delete process.env.SOURCE_DATE_EPOCH;
      assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
    } finally {
      if (saved === undefined) delete process.env.SOURCE_DATE_EPOCH;
      else process.env.SOURCE_DATE_EPOCH = saved;
    }
  });
});

describe("step progress", () => {
  const finding = (rule: string) => ({ rule, severity: "error" as const, message: "", nodes: [] });
  const ont = Ontology.fromData([{ type: "Ontology", id: "ontology", name: "T" } as OkbNode], []);
  it("counts errors from the rules the meta-KB applies at a step, plus structure errors", () => {
    assert.equal(STEP_CHECKS.no_errors_hierarchy(ont, [finding("naming-unique")]), false);
    assert.equal(STEP_CHECKS.no_errors_hierarchy(ont, [finding("slot-value-type-declared")]), true);
    assert.equal(STEP_CHECKS.no_errors_slots(ont, [finding("slot-value-type-declared")]), false, "step 5 rules count for step 6");
    assert.equal(STEP_CHECKS.no_errors_instances(ont, [finding("slot-values-respect-facets")]), false);
    for (const check of ["no_errors_hierarchy", "no_errors_slots", "no_errors_instances"]) {
      assert.equal(STEP_CHECKS[check](ont, [finding("struct-well-formed")]), false, check);
    }
  });
});

describe("question families", () => {
  const wine = () => {
    const ont = Ontology.fromData([{ type: "Ontology", id: "ontology", name: "T" } as OkbNode], []);
    ops.setConventions(ont, {});
    ops.addClass(ont, "Wine", { description: "d" });
    for (const c of ["RedWine", "WhiteWine", "RoseWine"]) ops.addClass(ont, c, { parents: ["Wine"], description: "d" });
    ops.addSlot(ont, "body", { on: ["Wine"], type: "String", card: "single", description: "d" });
    ops.addSlot(ont, "sugar", { on: ["Wine"], type: "String", card: "single", description: "d" });
    ops.addCQ(ont, "What body does a red wine have?");
    ops.addCQ(ont, "Is a rose wine sweet?");
    return ont;
  };
  it("suggests the same question about siblings, and more about the subject, after linking", () => {
    const ont = wine();
    const notes = ops.linkCQ(ont, "1", ["RedWine", "body"]);
    const last = notes[notes.length - 1];
    assert.ok(typeof last !== "string" && last.kind === "tip", "the family suggestion is a tip");
    const tip = ops.noteText(last);
    assert.match(tip, /^Tip: cq\.[0-9a-hjkmnp-tv-z]{6} is one example of a family/);
    assert.match(tip, /same question about WhiteWine, RoseWine/);
    assert.match(tip, /more about RedWine \(sugar\)/, "body is already used by the question, so it isn't suggested");
    assert.match(tip, /okb scope --out-of-scope/);
    assert.deepEqual(ops.linkCQ(ont, "1", ["body"], true).length, 1, "unlinking doesn't suggest anything");
  });
  it("leaves out what another question already covers", () => {
    const ont = wine();
    ops.linkCQ(ont, "2", ["RoseWine", "sugar"]);
    const tip = ops.noteText(ops.linkCQ(ont, "1", ["RedWine"]).at(-1)!);
    assert.match(tip, /same question about WhiteWine\b/);
    assert.doesNotMatch(tip, /RoseWine|sugar/);
  });
  it("okb review lists every family under scope-cq-families", () => {
    const ont = wine();
    ops.linkCQ(ont, "1", ["RedWine", "body"]);
    const item = buildReview(ont, true).find((i) => i.rule === "scope-cq-families")!;
    assert.ok(item.prompts.some((p) => p.startsWith(`${ont.find("1", "CompetencyQuestion").id} "What body does a red wine have?": would you also ask the same question about WhiteWine, RoseWine`)), item.prompts.join("\n"));
  });
});

describe("indexes", () => {
  it("stay equal to a full rebuild through adds, links, inverses, renames and removals", () => {
    const ont = Ontology.fromData([{ type: "Ontology", id: "ontology", name: "T" } as OkbNode], []);
    ops.setConventions(ont, {});
    ops.addClass(ont, "Wine", { description: "d" });
    ops.addClass(ont, "RedWine", { parents: ["Wine"], description: "d" });
    ops.addClass(ont, "Winery", { description: "d" });
    ops.addSlot(ont, "maker", { on: ["Wine"], type: "Instance", range: ["Winery"], card: "single", description: "d" });
    ops.addSlot(ont, "produces", { on: ["Winery"], type: "Instance", range: ["Wine"], card: "multiple", description: "d" });
    for (const i of [1, 2, 3]) {
      ops.addInstance(ont, `Winery ${i}`, { of: ["Winery"] });
      ops.addInstance(ont, `Wine ${i}`, { of: ["RedWine"], assignments: [`maker=Winery ${i}`] });
    }
    ops.inverse(ont, "maker", "produces");
    ops.rename(ont, "maker", "madeBy");
    ops.remove(ont, "Wine 2");
    const fresh = Ontology.fromData(structuredClone(ont.nodes), structuredClone(ont.edges));
    const types = [...new Set(ont.edges.map((e) => e.type))];
    for (const n of ont.nodes) {
      assert.deepEqual(ont.get(n.id), fresh.get(n.id));
      for (const t of types) {
        assert.deepEqual(ont.outEdges(n.id, t), fresh.outEdges(n.id, t), `out ${n.id} ${t}`);
        assert.deepEqual(ont.inEdges(n.id, t), fresh.inEdges(n.id, t), `in ${n.id} ${t}`);
      }
    }
    assert.deepEqual(ont.rel.values(ont.find("Winery 1", "Instance").id, "s.produces"), [ont.find("Wine 1", "Instance").id]);
  });
});

describe("worked example", () => {
  it("builds the wine ontology with no errors and all steps complete", () => {
    execFileSync(process.execPath, [join(ROOT, "examples/build-wine.ts")], { stdio: "ignore" });
    const ont = Ontology.load(join(ROOT, "examples/wine"));
    const findings = runChecks(ont, { all: true }).findings;
    assert.equal(findings.filter((f) => f.severity === "error").length, 0);
    assert.equal(findings.filter((f) => f.severity === "warning" && !f.explainedBy).length, 0);
    const st = computeStatus(ont, findings);
    assert.ok(st.steps.every((s) => s.complete), JSON.stringify(st.steps.filter((s) => !s.complete)));
  });
  it("builds the espresso ontology with no errors and the two warnings about question 6", () => {
    execFileSync(process.execPath, [join(ROOT, "examples/build-espresso.ts")], { stdio: "ignore" });
    const dir = join(ROOT, "examples/espresso");
    const findings = runChecks(Ontology.load(dir), { all: true }).findings;
    assert.equal(findings.filter((f) => f.severity === "error").length, 0);
    const open = findings.filter((f) => f.severity === "warning" && !f.explainedBy);
    assert.deepEqual(open.map((f) => f.rule).sort(), ["scope-cq-coverage", "scope-cq-expected-answer"], "the landing page shows these warnings, both about the price question");
  });
  it("stores each relationship once, under its own type", () => {
    const ont = Ontology.load(join(ROOT, "examples/wine"));
    assert.ok(ont.edgesOf("MAKER").length >= 2);
    assert.equal(ont.edgesOf("PRODUCES").length, 0);
    assert.equal(ont.edges.filter((e) => e.type === "HAS_VALUE").length, 0);
  });
  it("exports instances as nodes labeled with their class chain, with inherited fixed values", () => {
    const ont = Ontology.load(join(ROOT, "examples/wine"));
    const g = exportGraph(ont);
    const morgon = g.nodes.find((n) => n.properties.name === "Chateau Morgon Beaujolais")!;
    assert.deepEqual(morgon.labels, ["Beaujolais", "RedWine", "Wine"]);
    assert.equal(morgon.properties.color, "red", "fixed on RedWine, materialized on the instance");
    assert.equal(morgon.properties.body, "light");
    assert.ok(g.relationships.some((r) => r.type === "MAKER" && r.from === morgon.id));
    assert.ok(!g.nodes.some((n) => n.labels.includes("OkbClass")));
    const withSchema = exportGraph(ont, { schema: true });
    assert.ok(withSchema.relationships.some((r) => r.type === "GOES_WELL_WITH" && r.properties.classLevel));
    const simple = toCypher(g, { style: "simple" });
    assert.match(simple, /CREATE \(:Beaujolais:RedWine:Wine \{okbId: "i\.chateau-morgon-beaujolais-[0-9a-z]{6}"/);
    assert.match(simple, /CREATE \(a\)-\[:MAKER\]->\(b\);/);
    const cypher = toCypher(g);
    assert.match(cypher, /^CREATE CONSTRAINT okb_id_unique IF NOT EXISTS FOR \(n:OkbNode\) REQUIRE n\.okbId IS UNIQUE;$/m);
    assert.match(cypher, /UNWIND \[\n  \{okbId: "i\.chateau-morgon-beaujolais-[0-9a-z]{6}"[^\n]*\n\] AS row MERGE \(n:OkbNode \{okbId: row\.okbId\}\) SET n = row, n:Beaujolais:RedWine:Wine;/);
    assert.match(cypher, /\] AS row MATCH \(a:OkbNode \{okbId: row\.from\}\) MATCH \(b:OkbNode \{okbId: row\.to\}\) MERGE \(a\)-\[r:MAKER\]->\(b\) SET r = row\.props;/);
    assert.ok(!/\bCREATE \(/.test(cypher), "batched style never CREATEs a node");
  });
  it("migrates okb-lpg/1 HAS_VALUE edges on load", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "okb-v1-"));
    writeFileSync(join(dir, "okb.json"), JSON.stringify({ format: "okb-lpg/1", currentStep: 7 }));
    writeFileSync(join(dir, "nodes.json"), JSON.stringify([
      { type: "Ontology", id: "ontology", name: "T" },
      { type: "Class", id: "c.a", name: "A" }, { type: "Slot", id: "s.knows", name: "knows", valueType: "Instance" },
      { type: "Instance", id: "i.x", name: "X" }, { type: "Instance", id: "i.y", name: "Y" },
    ]));
    writeFileSync(join(dir, "edges.json"), JSON.stringify([{ from: "i.x", type: "HAS_VALUE", to: "i.y", slot: "s.knows" }]));
    const ont = Ontology.load(dir);
    assert.deepEqual(ont.edges, [{ from: "i.x", type: "KNOWS", to: "i.y" }]);
    assert.equal(ont.manifest.format, "okb-lpg/3");
  });
});

describe("docs/CLI.md", () => {
  it("is generated from the command records and covers every documented command", () => {
    const page = readFileSync(join(REPO, "docs/CLI.md"), "utf8");
    assert.equal(page, renderCliDocs() + "\n", "docs/CLI.md is stale: run pnpm run docs");
    for (const cmd of documented()) assert.ok(page.includes(`<a id="${cmdAnchor(cmd.name)}"></a>`), cmd.name);
  });
  it("has a cheat sheet that is current and uses real commands", () => {
    assert.equal(readFileSync(join(REPO, "docs/CLI-CHEAT-SHEET.md"), "utf8"), renderCheatSheet() + "\n", "docs/CLI-CHEAT-SHEET.md is stale: run pnpm run docs");
    const names = new Set(COMMANDS.map((c) => c.name));
    for (const c of cheatSheet()) assert.ok(names.has(c.example.split(" ")[1]), c.example);
  });
});

describe("site links", () => {
  const rulesPage = readFileSync(join(REPO, "docs", "RULES.md"), "utf8");
  it("has a rule-<key> anchor on the Rules page for every rule", () => {
    for (const r of MetaKB.get().ofType("Rule")) {
      assert.equal(ruleUrl(r.id), `${SITE_URL}/reference/rules/#rule-${r.key}`);
      assert.ok(rulesPage.includes(`<a id="rule-${r.key}"></a>`), `no anchor for ${r.key}`);
    }
  });
});
