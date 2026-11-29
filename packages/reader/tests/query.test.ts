// The read-only query layer (issue #182, decision 0034): the stored cq shapes, the kept MCP behaviors, and get.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, it } from "node:test";
import {
  OkbError, Ontology, checkQuery, query, queryFind, queryGet, querySlots, queryTraverse, resultNames,
} from "../src/index.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const WINE = join(dirname(dirname(PKG)), "packages", "okb", "examples", "wine");
const wine = Ontology.load(WINE);
const names = (q: object) => resultNames(query(wine, q));

describe("the shapes okb cq answer stores (the cq tests' queries, one answer each)", () => {
  it("find: instances of a class and its subclasses, filtered by stated and fixed values", () => {
    assert.deepEqual(names({ find: { class: "Wine", where: { color: "red" } } }), ["Chateau Morgon Beaujolais", "Sterling Vineyards Merlot"]);
    assert.deepEqual(names({ find: { class: "Wine", where: { color: "white" } } }), []);
    assert.deepEqual(names({ find: { class: "Merlot", where: { body: "medium", sugar: "dry" } } }), ["Sterling Vineyards Merlot"]);
  });
  it("traverse: relationships in either direction, and class-level values", () => {
    assert.deepEqual(names({ traverse: { from: "Chateau Morgon", slot: "produces" } }), ["Chateau Morgon Beaujolais"]);
    assert.deepEqual(names({ traverse: { from: "Chateau Morgon Beaujolais", slot: "maker" } }), ["Chateau Morgon"]);
    assert.deepEqual(names({ traverse: { from: "Bordeaux", slot: "color" } }), ["red"]);
  });
  it("slots: what a class has", () => {
    assert.ok(names({ slots: { of: "RedWine" } }).includes("tanninLevel"));
  });
  it("matches values by trimmed, lower-cased text, as before (not punctuation-insensitively)", () => {
    assert.deepEqual(names({ find: { class: "Wine", where: { color: " RED " } } }), ["Chateau Morgon Beaujolais", "Sterling Vineyards Merlot"]);
  });
  it("throws an OkbError for a name that doesn't exist, and for a wrong shape", () => {
    assert.throws(() => query(wine, { find: { class: "Nope" } }), OkbError);
    assert.throws(() => query(wine, { find: { class: "Wine", where: { nope: "x" } } }), OkbError);
    assert.throws(() => query(wine, { traverse: { from: "Nope", slot: "maker" } }), OkbError);
    assert.throws(() => checkQuery({ find: { class: "Wine" }, slots: { of: "Wine" } }), /one key/);
    assert.throws(() => checkQuery({ find: { class: "Wine", color: "red" } }), /doesn't take "color"/);
    assert.throws(() => checkQuery({ traverse: { from: "Wine" } }), /needs "slot"/);
  });
  it("treats keys that exist on Object.prototype as unknown, not as shapes", () => {
    for (const json of ['{"toString":{}}', '{"constructor":{}}', '{"__proto__":{}}', '{"hasOwnProperty":{}}']) {
      assert.throws(() => checkQuery(JSON.parse(json)), (e: unknown) => e instanceof OkbError && /one key: find, traverse, slots/.test(e.message), json);
    }
  });
});

describe("results are typed data", () => {
  it("find returns nodes, traverse says where each value came from", () => {
    const [h] = queryFind(wine, { class: "Merlot" });
    assert.deepEqual(Object.keys(h).sort(), ["id", "name", "type"]);
    assert.equal(h.type, "Instance");
    const [t] = queryTraverse(wine, { from: "Bordeaux", slot: "color" });
    assert.equal(t.name, "red");
    assert.equal(t.id, undefined, "a property value is not a node");
    assert.equal(t.inheritedFrom, wine.find("RedWine", "Class").id, "the class fixed it");
    const [r] = queryTraverse(wine, { from: "Chateau Morgon", slot: "produces" });
    assert.equal(r.type, "Instance");
    assert.equal(r.from, wine.find("Chateau Morgon").id);
    assert.equal(r.depth, 1);
  });
  it("slots returns the slot nodes' facts", () => {
    const s = querySlots(wine, { of: "Chateau Morgon Beaujolais" }).find((x) => x.name === "maker");
    assert.deepEqual([s?.relationship, s?.valueType], [true, "Instance"]);
  });
});

describe("get is the data okb show --json prints", () => {
  it("returns the node and the edges on both sides", () => {
    const g = queryGet(wine, "Chateau Morgon Beaujolais");
    assert.equal(g.node.id, wine.find("Chateau Morgon Beaujolais").id);
    assert.deepEqual(g.out, wine.edges.filter((e) => e.from === g.node.id));
    assert.deepEqual(g.in, wine.edges.filter((e) => e.to === g.node.id));
    assert.deepEqual(queryGet(wine, "class:Wine").node, wine.find("Wine", "Class"));
    assert.throws(() => queryGet(wine, "Nope"), OkbError);
  });
});

describe("the MCP behaviors the layer keeps", () => {
  it('"*" in where means has any value', () => {
    const any = names({ find: { class: "Wine", where: { color: "*" } } });
    assert.ok(any.includes("Chateau Morgon Beaujolais"));
    assert.deepEqual(names({ find: { class: "Wine", where: { color: ["*", "red"] } } }), names({ find: { class: "Wine", where: { color: "red" } } }));
    assert.deepEqual(names({ find: { class: "Wine", where: { maker: "*" } } }), ["Chateau Morgon Beaujolais", "Sterling Vineyards Merlot"], "a relationship counts as a value");
    assert.deepEqual(names({ find: { class: "Winery", where: { maker: "*" } } }), []);
  });

  // A small graph with a chain, an inverse pair and edge properties.
  const node = (type: string, id: string, name: string, extra: object = {}) => ({ type, id, name, ...extra });
  const ont = Ontology.fromData(
    [
      node("Ontology", "ontology", "t"),
      node("Class", "c.part", "Part"),
      node("Slot", "s.feeds", "feeds", { valueType: "Instance", relType: "FEEDS", edgeProperties: [{ name: "when", valueType: "String" }] }),
      node("Slot", "s.fed-by", "fedBy", { valueType: "Instance" }),
      ...["a", "b", "c", "d"].map((x) => node("Instance", `i.${x}`, x.toUpperCase())),
    ] as never,
    [
      { from: "c.part", type: "HAS_SLOT", to: "s.feeds" }, { from: "c.part", type: "HAS_SLOT", to: "s.fed-by" },
      { from: "s.feeds", type: "RANGE", to: "c.part" }, { from: "s.feeds", type: "INVERSE_OF", to: "s.fed-by" },
      ...["a", "b", "c", "d"].map((x) => ({ from: `i.${x}`, type: "INSTANCE_OF", to: "c.part" })),
      { from: "i.a", type: "FEEDS", to: "i.b", when: "morning" }, { from: "i.b", type: "FEEDS", to: "i.c" },
      { from: "i.c", type: "FEEDS", to: "i.d" }, { from: "i.d", type: "FEEDS", to: "i.a" },
    ] as never,
  );
  const n = (q: Parameters<typeof queryTraverse>[1]) => queryTraverse(ont, q).map((h) => `${h.depth}:${h.name}`);

  it("traverse takes several starting points", () => {
    assert.deepEqual(n({ from: ["A", "C"], slot: "feeds" }), ["1:B", "1:D"]);
  });
  it("traverse takes a direction; an inverse slot already reads backwards", () => {
    assert.deepEqual(n({ from: "B", slot: "feeds", direction: "in" }), ["1:A"]);
    assert.deepEqual(n({ from: "B", slot: "fedBy" }), ["1:A"]);
    assert.deepEqual(n({ from: "B", slot: "fedBy", direction: "in" }), ["1:C"]);
  });
  it("traverse follows hops up to 3 and never revisits a node", () => {
    assert.deepEqual(n({ from: "A", slot: "feeds", depth: 3 }), ["1:B", "2:C", "3:D"]);
    assert.deepEqual(n({ from: "A", slot: "feeds", depth: 3, direction: "in" }), ["1:D", "2:C", "3:B"]);
    assert.throws(() => checkQuery({ traverse: { from: "A", slot: "feeds", depth: 4 } }), /1 to 3/);
    assert.throws(() => n({ from: "A", slot: "feeds", direction: "in", depth: 2 }) && queryTraverse(ont, { from: "A", slot: "price", depth: 2 }), OkbError);
  });
  it("traverse returns edge properties of a link", () => {
    assert.deepEqual(queryTraverse(ont, { from: "A", slot: "feeds" })[0].edge, { when: "morning" });
    assert.deepEqual(queryTraverse(ont, { from: "B", slot: "feeds", direction: "in" })[0].edge, { when: "morning" });
    assert.equal(queryTraverse(ont, { from: "B", slot: "feeds" })[0].edge, undefined);
  });
});

describe("query correctness on a small graph", () => {
  const node = (type: string, id: string, name: string, extra: object = {}) => ({ type, id, name, ...extra });
  const ont = Ontology.fromData(
    [
      node("Ontology", "ontology", "t"),
      node("Class", "c.part", "Part"), node("Class", "c.kit", "Kit"),
      node("Slot", "s.feeds", "feeds", { valueType: "Instance", relType: "FEEDS", edgeProperties: [{ name: "when", valueType: "String" }] }),
      node("Slot", "s.code", "code", { valueType: "String" }),
      node("Instance", "i.a", "A"), node("Instance", "i.b", "B"),
      // An instance whose value for the property slot is the id of another node.
      node("Instance", "i.coded", "Coded", { values: { "s.code": "i.a" } }),
      node("Instance", "i.m", "M"), node("Instance", "i.lone", "Lone"),
    ] as never,
    [
      { from: "c.part", type: "HAS_SLOT", to: "s.feeds" }, { from: "c.part", type: "HAS_SLOT", to: "s.code" }, { from: "s.feeds", type: "RANGE", to: "c.part" },
      { from: "i.a", type: "INSTANCE_OF", to: "c.part" }, { from: "i.b", type: "INSTANCE_OF", to: "c.part" }, { from: "i.coded", type: "INSTANCE_OF", to: "c.part" },
      { from: "i.m", type: "INSTANCE_OF", to: "c.kit" }, { from: "i.lone", type: "INSTANCE_OF", to: "c.kit" },
      { from: "c.kit", type: "IS_A", to: "c.part" },
      // Class-level value with an edge property, inherited by the Kit members; and an edge that ENTERS a class.
      { from: "c.kit", type: "FEEDS", to: "i.b", when: "always" },
      { from: "i.a", type: "FEEDS", to: "c.kit" },
    ] as never,
  );

  it("direction in doesn't inherit edges that enter a class", () => {
    assert.deepEqual(queryTraverse(ont, { from: "Lone", slot: "feeds", direction: "in" }).map((h) => h.name), [], "A feeds the Kit class, not Lone");
    assert.deepEqual(queryTraverse(ont, { from: "Kit", slot: "feeds", direction: "in", }).map((h) => h.name), ["A"], "the class itself still has it");
  });
  it("an inherited link keeps the edge properties of the class's edge", () => {
    const [h] = queryTraverse(ont, { from: "M", slot: "feeds" });
    assert.equal(h.name, "B");
    assert.equal(h.inheritedFrom, "c.kit");
    assert.deepEqual(h.edge, { when: "always" });
  });
  it("a property value that equals a node id is text, not a node", () => {
    const [h] = queryTraverse(ont, { from: "Coded", slot: "code" });
    assert.equal(h.name, "i.a");
    assert.equal(h.id, undefined);
    assert.equal(h.type, undefined);
    assert.deepEqual(queryFind(ont, { class: "Part", where: { code: "A" } }).map((x) => x.name), [], "matches the stored text, not the label of the node it names");
    assert.deepEqual(queryFind(ont, { class: "Part", where: { code: "i.a" } }).map((x) => x.name), ["Coded"]);
  });
  it("a start listed twice gives each hit once", () => {
    assert.deepEqual(queryTraverse(ont, { from: ["M", "M", "Lone"], slot: "feeds" }).map((h) => h.name), ["B", "B"], "M and Lone each inherit it once");
    assert.equal(queryTraverse(ont, { from: ["A", "A"], slot: "feeds" }).length, 1);
  });
});

describe("results sort the same in every locale", () => {
  const script = `
    import { Ontology, queryFind, resultNames, query } from ${JSON.stringify(pathToFileURL(join(PKG, "src", "index.ts")).href)};
    const node = (type, id, name) => ({ type, id, name });
    const o = Ontology.fromData(
      [node("Ontology", "ontology", "t"), node("Class", "c.x", "X"), node("Instance", "i.2", "Same"), node("Instance", "i.1", "Same"), node("Instance", "i.z", "zebra"), node("Instance", "i.a", "\u00c4pfel"), node("Instance", "i.y", "yak")],
      ["i.2", "i.1", "i.z", "i.a", "i.y"].map((i) => ({ from: i, type: "INSTANCE_OF", to: "c.x" })),
    );
    console.log(JSON.stringify([queryFind(o, { class: "X" }).map((h) => h.id), resultNames(query(o, { find: { class: "X" } }))]));`;
  const inLocale = (lang: string) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, LANG: lang, LC_ALL: lang, LANGUAGE: lang } }));
  it("orders by a fixed locale with the id breaking ties, whatever LANG is", () => {
    const en = inLocale("en_US.UTF-8");
    assert.deepEqual(en, [["i.a", "i.1", "i.2", "i.y", "i.z"], ["\u00c4pfel", "Same", "yak", "zebra"]]);
    assert.deepEqual(inLocale("sv_SE.UTF-8"), en);
  });
});

describe("what the layer leaves to the MCP package", () => {
  it("has no free-text search, ranking, limits or allows filter, so those keys are refused", () => {
    for (const key of ["query", "limit", "allows", "type"]) assert.throws(() => checkQuery({ find: { class: "Wine", [key]: "x" } }), /doesn't take/);
  });
});
