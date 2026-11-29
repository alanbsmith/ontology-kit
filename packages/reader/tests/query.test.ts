// The read-only query layer (issue #182, decision 0034): the stored cq shapes, the kept MCP behaviors, and get.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

describe("what the layer leaves to the MCP package", () => {
  it("has no free-text search, ranking, limits or allows filter, so those keys are refused", () => {
    for (const key of ["query", "limit", "allows", "type"]) assert.throws(() => checkQuery({ find: { class: "Wine", [key]: "x" } }), /doesn't take/);
  });
});
