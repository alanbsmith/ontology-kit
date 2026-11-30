import assert from "node:assert/strict";
import { test } from "node:test";
import { OkbMcpError } from "../src/errors.ts";
import { EVIDENCE_MODES, describeOntology, find, get, listRules, traverse, type Evidence } from "../src/tools.ts";
import type { GraphEdge, OkbNode, Ontology } from "@ontology-kit/reader";
import { loadForServing } from "../src/serving.ts";
import { lumen, synthetic, writeFolder } from "./helpers.ts";

const ont = lumen();
const count = (text: string, needle: string) => text.split(needle).length - 1;

test("describe_ontology summarizes classes, properties, relationships and rules", () => {
  const text = describeOntology(ont);
  assert.match(text, /10 classes, 2 instances, 8 rules, 3 source documents/);
  assert.match(text, /\n {4}Button — Starts an action/);
  assert.match(text, /size \(small \| medium \| large\) on Button, SegmentedControl/);
  assert.match(text, /preferredOver: Component → Component; edge properties: condition/);
  assert.match(text, /Rules: SHOULD 5, MUST 2, MUST_NOT 1/);
});

test("get on a class lists rules compactly: the quote only when it adds something, and no links or ids", () => {
  const text = get(ont, "Button", "full");
  assert.match(text, /\[MUST\] Icon-only buttons must have an accessible name\./);
  // The quote is identical to the statement, so only where it came from is shown.
  assert.match(text, /source: Button › Accessibility, line 18\n/);
  assert.equal(count(text, "Icon-only buttons must have an accessible name."), 1);
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /id: rule\./);
  assert.match(text, /Button shippedIn lumen-web/);
  // Where the quote says more than the statement, it is shown.
  assert.match(get(ont, "SegmentedControl", "full"), /“Segmented Controls must not be used for navigation between pages\. Use Tabs for that\.” \(Segmented Control › Usage, line 14\)/);
  // Asking for one rule shows everything: the quote, the link and the id.
  const one = get(ont, "rule.icon-only-buttons-must-have-an-accessible", "full");
  assert.match(one, /“Icon-only buttons must have an accessible name\.” \(Button › Accessibility, line 18, https:\/\/example\.com\/lumen\/button\.md\?plain=1#L18\)/);
  assert.match(one, /id: rule\.icon-only-buttons-must-have-an-accessible/);
});

test("get shows passages a class cites that no rule covers", () => {
  const text = get(ont, "Modal");
  assert.match(text, /Source passages:\n\s+“Modals are built on Popup\./);
});

test("relationships read as statements, with their condition and rule", () => {
  const text = get(ont, "SegmentedControl");
  assert.match(text, /RadioGroup preferredOver SegmentedControl \{condition: more than seven options, or each option needs a description\} \[rule: rule\.use-radio-group-instead-of-a\]/);
});

test("get on properties, instances and rules", () => {
  assert.match(get(ont, "size"), /Allowed values: small \| medium \| large/);
  assert.match(get(ont, "lumen-web"), /platform: web/);
  assert.match(get(ont, "rule.modals-must-trap-focus-while-open"), /governs: Modal/);
});

test("find: the thing a query names outranks rules that mention it", () => {
  assert.match(find(ont, { query: "segmented control" }), /^\d+ matches?:\n- class SegmentedControl/);
  // A query about a topic finds the rule about it first.
  assert.match(find(ont, { query: "navigation between pages" }), /^\d+ matches?:\n- rule \[MUST_NOT\]/);
});

test("find: class and where answer aggregation questions", () => {
  const overlays = find(ont, { class: "Overlay", where: { shippedIn: "lumen-web" } });
  assert.match(overlays, /1 match:\n- class Modal/);
  assert.match(find(ont, { class: "Component", where: { shippedIn: "*" } }), /2 matches/);
});

test("find: allows asks what a class permits; where asks what it has", () => {
  const large = find(ont, { class: "Control", allows: { size: "large" }, type: "class" });
  assert.match(large, /2 matches/);
  assert.match(large, /class Button/);
  assert.match(large, /class SegmentedControl/);
  assert.doesNotMatch(large, /RadioGroup/);
  // Nothing has a fixed size, so `where` finds nothing: permitting a value isn't having it.
  assert.match(find(ont, { class: "Control", where: { size: "large" } }), /^No matches/);
  assert.match(find(ont, { allows: { size: "*" }, type: "class" }), /2 matches/);
  assert.throws(() => find(ont, { allows: { colour: "red" } }), OkbMcpError);
});

test("find: unknown filter keys are an error, not an empty result", () => {
  assert.throws(() => find(ont, { where: { colour: "red" } }), (e: unknown) => e instanceof OkbMcpError && /Known: .*size/.test(e.message));
});

test("find: reports truncation", () => {
  assert.match(find(ont, { type: "class", limit: 3 }), /… 7 more/);
});

test("list_rules: filters by subject, modality and text, and orders by strength", () => {
  const all = listRules(ont, {});
  assert.ok(all.indexOf("[MUST]") < all.indexOf("[SHOULD]"));
  const must = listRules(ont, { about: "Button", modality: "must" });
  assert.match(must, /^1 rule:/);
  assert.match(listRules(ont, { modality: "must not" }), /Segmented Controls must not be used for navigation/);
  assert.match(listRules(ont, { query: "focus" }), /Modals must trap focus/);
  assert.equal(listRules(ont, { query: "unicorns" }), "No rules match.");
});

test("list_rules: includes rules inherited from parent classes", () => {
  const withParent = synthetic();
  // Governed on Book; Ann (an Author) has none, but Tides (a Book) inherits both.
  assert.match(listRules(withParent, { about: "Tides" }), /Books should have an author\./);
  assert.match(listRules(withParent, { about: "Ann" }), /No rules match\./);
});

test("traverse: direction, depth and relationship naming", () => {
  assert.match(traverse(ont, { from: ["Button"], relationship: "shipped in" }), /Button —shippedIn→ lumen-web/);
  assert.match(traverse(ont, { from: ["Popup"], relationship: "builtOn", direction: "in" }), /Modal —builtOn→ Popup/);
  assert.match(traverse(ont, { from: ["Popup"], relationship: "builtOn" }), /No "builtOn" relationships from Popup/);
  assert.throws(() => traverse(ont, { from: ["Button"], relationship: "nope" }), /Relationships in this ontology: builtOn, preferredOver, shippedIn/);
});

test("traverse: reading an inverse name defaults to the backwards direction", () => {
  // Asked for by its inverse name, it comes back phrased with that name too.
  assert.match(traverse(synthetic(), { from: ["Ann"], relationship: "wrote" }), /Ann —wrote→ Tides/);
  assert.match(traverse(synthetic(), { from: ["Tides"], relationship: "writtenBy" }), /Tides —writtenBy→ Ann/);
});

// Evidence modes: what the reader sees of the quote behind a rule ---------

const NAVIGATION_QUOTE_ONLY = "Use Tabs for that"; // in the quote, but not in the extracted rule statement

/** Every tool, called on every class and rule, in one mode. */
function everything(evidence: Evidence, o: Ontology = ont): string {
  const names = o.ofType("Class").map((c) => c.name).concat(o.ofType("Source").map((s) => String(s.title)));
  return [
    describeOntology(o, evidence),
    listRules(o, {}, evidence),
    find(o, { type: "rule" }, evidence),
    ...names.map((n) => get(o, n, evidence)),
    ...o.ofType("Rule").map((r) => get(o, r.id, evidence)),
  ].join("\n");
}

test("evidence modes: full shows the quote and its place", () => {
  const text = get(ont, "SegmentedControl", "full");
  assert.match(text, new RegExp(NAVIGATION_QUOTE_ONLY));
  assert.match(text, /“Segmented Controls must not be used for navigation between pages\./);
});

test("evidence modes: locator shows where, never the text", () => {
  const text = get(ont, "Button", "locator");
  assert.match(text, /source: Button › Accessibility, line 18\n/);
  // A single rule still gives the link, so it can be followed to verify the rule.
  assert.match(get(ont, "rule.icon-only-buttons-must-have-an-accessible", "locator"), /source: Button › Accessibility, line 18, https:\/\/example\.com\/lumen\/button\.md\?plain=1#L18/);
  const all = everything("locator");
  assert.doesNotMatch(all, /“/);
  assert.doesNotMatch(all, new RegExp(NAVIGATION_QUOTE_ONLY));
  assert.match(all, /source: Segmented Control › Usage, line 14/);
});

test("evidence modes: none shows no quote and no location, but keeps rules and their caveats", () => {
  const all = everything("none");
  assert.doesNotMatch(all, /“/);
  assert.doesNotMatch(all, new RegExp(NAVIGATION_QUOTE_ONLY));
  assert.doesNotMatch(all, /source:|line \d|https?:\/\//);
  assert.match(all, /\[MUST_NOT\] Segmented Controls must not be used for navigation between pages\./);
  const book = get(synthetic({ includeUnverified: true }), "Book", "none");
  assert.match(book, /\(corrected from the first draft\)/);
  assert.match(book, /\(not verified against its quote\)/);
  assert.match(book, /\(verification: overreach\)/);
});

test("evidence modes: quote text isn't searchable unless it's shown", () => {
  // "Tabs" appears only in the quote, never in a statement, name or description.
  assert.match(find(ont, { query: "Tabs" }, "full"), /rule \[MUST_NOT\]/);
  assert.match(listRules(ont, { query: "Tabs" }, "full"), /navigation between pages/);
  for (const mode of ["locator", "none"] as const) {
    assert.match(find(ont, { query: "Tabs" }, mode), /^No matches/, mode);
    assert.equal(listRules(ont, { query: "Tabs" }, mode), "No rules match.", mode);
  }
});

test("evidence modes: a source lists quotes, locations or nothing", () => {
  const source = (mode: Evidence) => get(ont, "source:Modal", mode);
  assert.match(source("full"), /3 quoted passages:\n\s+“Modals must trap focus/);
  assert.match(source("locator"), /3 cited locations:\n\s+Accessibility, line 16/);
  assert.doesNotMatch(source("locator"), /“/);
  assert.equal(source("none"), "Source: Modal");
});

test("evidence modes: the overview describes its provenance accurately", () => {
  assert.match(describeOntology(ont, "full"), /Each cites a verbatim quote/);
  assert.match(describeOntology(ont, "locator"), /Each cites its location/);
  assert.match(describeOntology(ont, "none"), /Each was verified against its source document/);
});

test("sources can be found and looked up by their title", () => {
  assert.match(find(ont, { type: "source" }), /3 matches:\n- source Button\n/);
  assert.match(get(ont, "Segmented Control", "full"), /^Class:/); // the class, not its source document
  assert.match(get(ont, "source:Segmented Control", "none"), /^Source: Segmented Control$/);
});

test("a source's file path is shown, and searchable, only when read_source is on", () => {
  assert.doesNotMatch(find(ont, { type: "source" }), /docs\//);
  assert.doesNotMatch(get(ont, "source:Modal", "locator"), /docs\//);
  assert.match(find(ont, { type: "source", query: "docs" }), /^No matches/);
  assert.match(find(ont, { type: "source" }, "full", true), /- source Button \(docs\/button\.md\)/);
  assert.match(get(ont, "source:Modal", "none", true), /^Source: Modal \(docs\/modal\.md\)/);
  assert.match(find(ont, { type: "source", query: "docs" }, "full", true), /source Modal \(docs\/modal\.md\)/);
});

test("evidence modes: the three modes are exactly full, locator and none", () => {
  assert.deepEqual([...EVIDENCE_MODES], ["full", "locator", "none"]);
});

// Rules that aren't verified ------------------------------------------

const HELD_BACK_TEXT = ["Books must always have a genre", "Poems are never prose", "Every book has a genre", "Books may have a genre", "rule.overreach", "rule.unsupported", "rule.unverified"];

/** Every tool, in every evidence mode, over the synthetic ontology. */
function everythingSynthetic(o: Ontology): string {
  return EVIDENCE_MODES.flatMap((mode) => [
    describeOntology(o, mode),
    listRules(o, {}, mode),
    listRules(o, { query: "genre poems" }, mode),
    find(o, { query: "genre poems prose" }, mode),
    find(o, { type: "rule" }, mode),
    find(o, { type: "source" }, mode),
    get(o, "Book", mode),
    get(o, "Ann", mode),
    get(o, "source:Guide", mode),
    traverse(o, { from: ["Ann"], relationship: "wrote" }),
  ]).join("\n");
}

test("unverified rules, their quotes and the links they justify never reach a reader by default", () => {
  const all = everythingSynthetic(synthetic());
  for (const text of HELD_BACK_TEXT) assert.doesNotMatch(all, new RegExp(text), text);
  assert.doesNotMatch(all, /Echoes/); // the link is gone, so nothing says Ann wrote it
  assert.match(all, /Books should have an author/); // the verified rule is still there
  assert.match(describeOntology(synthetic(), "full"), /Rules: SHOULD 1/);
  assert.throws(() => get(synthetic(), "rule.overreach"), OkbMcpError);
});

test("--include-unverified serves them, flagged with their status", () => {
  const o = synthetic({ includeUnverified: true });
  const book = get(o, "Book", "full");
  assert.match(book, /\[MUST\] Books must always have a genre\. \(verification: overreach\)/);
  assert.match(book, /\[MUST_NOT\] Poems are never prose\. \(verification: unsupported\)/);
  assert.match(get(o, "source:Guide", "full"), /3 quoted passages/);
  assert.match(find(o, { query: "poems prose" }, "full"), /rule \[MUST_NOT\]/);
  assert.match(get(o, "Ann", "full"), /Ann wrote Echoes \[rule: rule\.overreach\]/);
});

test("by default a source lists only the quotes verified rules cite", () => {
  const text = get(synthetic(), "source:Guide", "full");
  assert.match(text, /1 quoted passage:\n\s+“Books must have an author\./);
  assert.doesNotMatch(text, /genre|Poems/);
});

test("find: a category (abstract class) is left out of filtered results, but its members inherit its values", () => {
  const nodes = [
    { type: "Ontology", id: "ontology", name: "Cat" },
    { type: "Slot", id: "s.pkg", name: "package", valueType: "Enumerated", allowedValues: ["main", "preview"], cardinality: "single" },
    { type: "Class", id: "c.component", name: "Component", abstract: true },
    // Button is a category; its variants are the components.
    { type: "Class", id: "c.button", name: "Button", abstract: true, fixedValues: { "s.pkg": "main" } },
    { type: "Class", id: "c.primary", name: "PrimaryButton" },
    { type: "Class", id: "c.secondary", name: "SecondaryButton" },
    { type: "Class", id: "c.modal", name: "Modal", fixedValues: { "s.pkg": "main" } },
  ] as unknown as OkbNode[];
  const edges: GraphEdge[] = [
    { from: "c.component", type: "HAS_SLOT", to: "s.pkg" },
    { from: "c.button", type: "IS_A", to: "c.component" },
    { from: "c.primary", type: "IS_A", to: "c.button" },
    { from: "c.secondary", type: "IS_A", to: "c.button" },
    { from: "c.modal", type: "IS_A", to: "c.component" },
  ];
  const o = loadForServing(writeFolder(nodes, edges)).ontology;
  const filtered = find(o, { class: "Component", where: { package: "main" } });
  assert.match(filtered, /^3 matches:/);
  assert.doesNotMatch(filtered, /- class Button /);
  assert.match(filtered, /- class PrimaryButton/);
  assert.match(filtered, /- class SecondaryButton/);
  assert.match(filtered, /- class Modal/);
  // Unfiltered listing still shows the category, since it is part of the hierarchy.
  assert.match(find(o, { class: "Component", type: "class" }), /- class Button /);
});

test("find: an abstract category is labelled as one when a class listing includes it", () => {
  const text = find(ont, { class: "Component", type: "class" }, "none");
  assert.match(text, /- class Control \(abstract category; kind of Component\)/);
  // A concrete class is not labelled.
  assert.match(text, /- class Button \(kind of Control\)|- class Button \(kind of Component\)/);
  assert.doesNotMatch(text, /- class Button \(abstract category/);
});

test("the overview doesn't say every rule was verified when unverified ones are served", () => {
  const all = synthetic({ includeUnverified: true });
  const text = describeOntology(all, "none");
  assert.doesNotMatch(text, /Each was verified/);
  assert.match(text, /1 of 4 rules were verified against their source document; the other 3 haven't been/);
  // Held back by default, everything served is verified.
  assert.match(describeOntology(synthetic(), "none"), /Each was verified/);
});

/** Book with a numeric slot and a genre slot, and a Poem subclass that narrows the genre. */
function numbersAndFacets(): Ontology {
  const nodes = [
    { type: "Ontology", id: "ontology", name: "N" },
    { type: "Class", id: "c.book", name: "Book" },
    { type: "Class", id: "c.poem", name: "Poem", facetOverrides: { "s.genre": { allowedValues: ["poetry"] } } },
    { type: "Class", id: "c.sonnet", name: "Sonnet" },
    { type: "Slot", id: "s.pages", name: "pages", valueType: "Number", cardinality: "single" },
    { type: "Slot", id: "s.genre", name: "genre", valueType: "Enumerated", cardinality: "single", allowedValues: ["poetry", "prose", "drama"] },
    { type: "Instance", id: "i.a", name: "Minus", values: { "s.pages": -1 } },
    { type: "Instance", id: "i.b", name: "One", values: { "s.pages": 1 } },
    { type: "Instance", id: "i.c", name: "OneAndHalf", values: { "s.pages": 1.5 } },
    { type: "Instance", id: "i.d", name: "Fifteen", values: { "s.pages": 15 } },
    { type: "Instance", id: "i.e", name: "Words", values: { "s.genre": "poetry" } },
  ] as unknown as OkbNode[];
  const edges: GraphEdge[] = [
    { from: "c.book", type: "HAS_SLOT", to: "s.pages" },
    { from: "c.book", type: "HAS_SLOT", to: "s.genre" },
    { from: "c.poem", type: "IS_A", to: "c.book" },
    { from: "c.sonnet", type: "IS_A", to: "c.poem" },
    ...["a", "b", "c", "d", "e"].map((x) => ({ from: `i.${x}`, type: "INSTANCE_OF", to: "c.book" }) as GraphEdge),
  ];
  return loadForServing(writeFolder(nodes, edges)).ontology;
}

test("find where compares numbers as numbers, and text as before", () => {
  const o = numbersAndFacets();
  const hits = (w: Record<string, string | number | boolean>) => find(o, { type: "instance", where: w }).split("\n").filter((l) => l.startsWith("- ")).map((l) => /instance (\w+)/.exec(l)![1]);
  assert.deepEqual(hits({ pages: 1 }), ["One"]);
  assert.deepEqual(hits({ pages: -1 }), ["Minus"]);
  assert.deepEqual(hits({ pages: 1.5 }), ["OneAndHalf"]);
  assert.deepEqual(hits({ pages: "15" }), ["Fifteen"]);
  assert.deepEqual(hits({ genre: "Poetry" }), ["Words"], "text still ignores case");
});

test("allows and get use the class's own facets, not only the slot's", () => {
  const o = numbersAndFacets();
  const classes = (allows: Record<string, string>) => find(o, { type: "class", allows }).split("\n").filter((l) => l.startsWith("- class")).map((l) => /class (\w+)/.exec(l)![1]);
  assert.deepEqual(classes({ genre: "prose" }), ["Book"]);
  assert.deepEqual(classes({ genre: "poetry" }).sort(), ["Book", "Poem", "Sonnet"]);
  assert.match(get(o, "Book"), /genre: poetry \| prose \| drama/);
  assert.match(get(o, "Poem"), /genre: poetry \(inherited from Book\)/);
  assert.match(get(o, "Sonnet"), /genre: poetry \(inherited from Book\)/);
});
