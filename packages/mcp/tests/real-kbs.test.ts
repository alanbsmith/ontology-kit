// The server on KBs okb itself builds (the wine and espresso examples), not only the hand-converted fixture.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadForServing } from "../src/serving.ts";
import { EVIDENCE_MODES, describeOntology, find, get, listRules, traverse } from "../src/tools.ts";
import { ESPRESSO, WINE } from "./helpers.ts";

const wine = loadForServing(WINE).ontology;
const espresso = loadForServing(ESPRESSO).ontology;

test("wine: relationships read from both ends, through a declared inverse", () => {
  assert.match(describeOntology(wine), /maker: Wine → Winery; read backwards as produces/);
  assert.match(describeOntology(wine), /goesWellWith: Wine → Food; edge properties: strength/);
  assert.match(traverse(wine, { from: ["Chateau Morgon"], relationship: "produces" }), /Chateau Morgon —produces→ Chateau Morgon Beaujolais/);
  assert.match(traverse(wine, { from: ["Chateau Morgon Beaujolais"], relationship: "maker" }), /Chateau Morgon Beaujolais —maker→ Chateau Morgon/);
  // Asked for by the stored name but read backwards, it comes back phrased with the inverse.
  assert.match(traverse(wine, { from: ["Chateau Morgon"], relationship: "maker", direction: "in" }), /Chateau Morgon —produces→ Chateau Morgon Beaujolais/);
  assert.match(get(wine, "Chateau Morgon"), /Chateau Morgon produces Chateau Morgon Beaujolais/);
});

test("wine: edge properties and class-level links", () => {
  assert.match(traverse(wine, { from: ["RedWine"], relationship: "goesWellWith" }), /RedWine —goesWellWith→ RedMeat \{strength: classic\}/);
  // A member of RedWine inherits the class's links, and says so.
  assert.match(traverse(wine, { from: ["Chateau Morgon Beaujolais"], relationship: "goesWellWith" }), /→ RedMeat \{strength: classic\} \(inherited from RedWine\)/);
});

test("wine: find filters on relationships, values a class fixes and values an instance states", () => {
  assert.match(find(wine, { class: "Wine", where: { maker: "Chateau Morgon" } }), /^1 match:\n- instance Chateau Morgon Beaujolais/);
  assert.match(find(wine, { class: "Winery", where: { produces: "Chateau Morgon Beaujolais" } }), /^1 match:\n- instance Chateau Morgon\b/);
  // Colour is stated on the class RedWine, and an instance inherits it.
  assert.match(find(wine, { class: "Wine", where: { color: "red" }, type: "instance" }), /Chateau Morgon Beaujolais/);
  assert.match(find(wine, { allows: { color: "rose" }, type: "class" }), /class Wine: /);
});

test("espresso: authored rules, and rules inherited down the class tree", () => {
  assert.match(listRules(espresso, { about: "Breve" }), /2 rules:\n.*\n.*\n.*\n.*\n.*\n.*/s);
  assert.match(get(espresso, "Breve"), /Rules inherited from parent classes:\n {2}\(from MilkDrink\)/);
  assert.match(get(espresso, "rule.breve-uses-half-and-half"), /id: rule\.breve-uses-half-and-half/);
});

test("every tool runs in every mode on both KBs, and locator and none never show a quote", () => {
  for (const ont of [wine, espresso]) {
    const classes = ont.ofType("Class").map((c) => c.name);
    for (const mode of EVIDENCE_MODES) {
      const all = [describeOntology(ont, mode), listRules(ont, {}, mode), find(ont, { query: "milk wine" }, mode), ...classes.map((c) => get(ont, c, mode))].join("\n");
      assert.ok(all.length > 0);
      if (mode !== "full") {
        for (const loc of ont.ofType("SourceLocation")) assert.ok(!all.includes(loc.quote), `${mode} leaked "${loc.quote}"`);
        assert.doesNotMatch(all, /“/);
      }
    }
  }
});

test("a client lists the five tools over stdio and calls each on the wine KB", async () => {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(import.meta.dirname, "..", "src", "cli.ts"), WINE],
  }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["describe_ontology", "find", "get", "list_rules", "traverse"]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      assert.notEqual(res.isError, true, name);
      return (res.content as { text: string }[])[0]!.text;
    };
    assert.match(await call("describe_ontology", {}), /^Wine and Food/);
    assert.match(await call("find", { class: "Wine", where: { grape: "Gamay" } }), /Chateau Morgon Beaujolais/);
    assert.match(await call("get", { name: "Chateau Morgon Beaujolais" }), /Instance: Chateau Morgon Beaujolais/);
    assert.match(await call("traverse", { from: ["Chateau Morgon"], relationship: "produces" }), /produces→/);
    assert.equal(await call("list_rules", {}), "No rules match.");
  } finally {
    await client.close();
  }
});
