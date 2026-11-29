// okb export --format neo4j-csv / neptune-csv (issue #112): headers, types, quoting and list values.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { OkbError } from "@ontology-kit/reader";
import { csvField, toNeo4jCsv, toNeptuneCsv } from "../src/export-csv.ts";
import type { ExportGraph } from "../src/export.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(PKG, "src", "cli.ts");
const WINE = join(PKG, "examples", "wine");

const graph = (over: Partial<ExportGraph> = {}): ExportGraph => ({
  format: "okb-export/2", ontology: "T", metaKbVersion: "x", notes: [],
  nodes: [
    { id: "a", labels: ["Thing"], properties: { okbId: "a", name: 'He said "hi", then\nleft', tags: ["x,y", 'q"uote', "semi;colon"], n: 3, ratio: 1.5, mixed: 2, ok: true, empty: [], blank: "" } },
    { id: "b", labels: ["Thing", "Sub"], properties: { okbId: "b", name: "b", mixed: 2.5, ok: false, tags: ["one"] } },
  ],
  relationships: [
    { type: "KNOWS", from: "a", to: "b", properties: { since: 2020 } },
    { type: "KNOWS", from: "a", to: "b", properties: { since: 2021 } },
    { type: "LIKES", from: "b", to: "a", properties: {} },
  ],
  ...over,
});

/** A minimal RFC 4180 reader, so the tests check what a loader would see rather than the raw text. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  return rows;
}

describe("csvField", () => {
  it("quotes only what needs it and doubles quotes", () => {
    assert.equal(csvField("plain"), "plain");
    assert.equal(csvField("a,b"), '"a,b"');
    assert.equal(csvField('say "x"'), '"say ""x"""');
    assert.equal(csvField("two\nlines"), '"two\nlines"');
    assert.equal(csvField(""), "");
  });
});

describe("neo4j-csv", () => {
  const { files, command } = toNeo4jCsv(graph());
  const nodes = parseCsv(files["nodes.csv"]);
  const col = (h: string) => nodes[0].indexOf(h);

  it("writes the admin-import headers with typed properties and arrays", () => {
    assert.deepEqual(nodes[0], ["okbId:ID", ":LABEL", "name:string", "tags:string[]", "n:long", "ratio:double", "mixed:double", "ok:boolean", "blank:string"]);
    assert.deepEqual(parseCsv(files["relationships.csv"])[0], [":START_ID", ":END_ID", ":TYPE", "since:long"]);
  });
  it("gives every node the OkbNode label and its class labels, and survives commas, quotes and newlines", () => {
    assert.equal(nodes[1][1], "OkbNode|Thing", "the delimiter avoids the ';' that the tags contain");
    assert.equal(nodes[2][1], "OkbNode|Thing|Sub");
    assert.equal(nodes[1][col("name:string")], 'He said "hi", then\nleft');
    assert.equal(nodes[1][col("tags:string[]")], 'x,y|q"uote|semi;colon');
  });
  it("leaves an absent, empty-list or empty-string value empty, and widens a mixed whole/decimal column to double", () => {
    assert.equal(nodes[2][col("n:long")], "");
    assert.equal(nodes[1][col("blank:string")], "");
    assert.ok(!nodes[0].some((h) => h.startsWith("empty")), "an empty list has no column");
    assert.equal(nodes[1][col("mixed:double")], "2");
  });
  it("merges repeated relationships like the Cypher export (last one wins)", () => {
    const rels = parseCsv(files["relationships.csv"]);
    assert.equal(rels.length, 3, "header plus two relationships");
    assert.deepEqual(rels[1], ["a", "b", "KNOWS", "2021"]);
    assert.deepEqual(rels[2], ["b", "a", "LIKES", ""]);
  });
  it("writes an import command that points at the files and the delimiter", () => {
    assert.match(command, /--nodes="\$PWD\/nodes\.csv"/);
    assert.match(command, /--array-delimiter='\|'/);
    assert.match(command, /--multiline-fields=true/);
    assert.match(files["import.sh"], /^#!\/bin\/sh/);
  });
  it("omits the relationships file when there are none", () => {
    const { files: f, command: c } = toNeo4jCsv(graph({ relationships: [] }));
    assert.deepEqual(Object.keys(f), ["nodes.csv", "import.sh"]);
    assert.ok(!c.includes("--relationships"));
  });
  it("refuses a property name the header can't carry", () => {
    const g = graph();
    g.nodes[0].properties["a:b"] = "x";
    assert.throws(() => toNeo4jCsv(g), /Rename the slot/);
  });
});

describe("neptune-csv", () => {
  const { files, notes } = toNeptuneCsv(graph());
  const nodes = parseCsv(files["nodes.csv"]);

  it("writes :ID and :LABEL plus Neptune's type names, with okbId also a property", () => {
    assert.deepEqual(nodes[0], [":ID", ":LABEL", "okbId:String", "name:String", "tags:String", "n:Long", "ratio:Double", "mixed:Double", "ok:Bool", "blank:String"]);
    assert.deepEqual(nodes[2].slice(0, 3), ["b", "OkbNode;Thing;Sub", "b"]);
  });
  it("writes list values as JSON text and says so, since the format has no list columns", () => {
    assert.deepEqual(JSON.parse(nodes[1][nodes[0].indexOf("tags:String")]), ["x,y", 'q"uote', "semi;colon"]);
    assert.match(notes.join(" "), /no list columns.*tags/);
    assert.equal(nodes[1][nodes[0].indexOf("name:String")], 'He said "hi", then\nleft');
  });
  it("gives each relationship an :ID built from its type and ends", () => {
    const rels = parseCsv(files["relationships.csv"]);
    assert.deepEqual(rels[0], [":ID", ":START_ID", ":END_ID", ":TYPE", "since:Long"]);
    assert.deepEqual(rels[1], ["KNOWS:a:b", "a", "b", "KNOWS", "2021"]);
  });
});

describe("user data the files can't carry is an OkbError, and ambiguous ids are escaped", () => {
  it("rejects a property name, a delimiter clash and a semicolon in a Neptune label as OkbError", () => {
    const g = graph();
    g.nodes[0].properties["a:b"] = "x";
    assert.throws(() => toNeo4jCsv(g), OkbError);
    assert.throws(() => toNeptuneCsv(g), OkbError);
    const clash = graph({ nodes: [{ id: "a", labels: ["T"], properties: { okbId: "a", t: [";", "|", "\u001f"] } }], relationships: [] });
    assert.throws(() => toNeo4jCsv(clash), (e: unknown) => e instanceof OkbError && /array delimiter/.test(e.message));
    const semi = graph({ nodes: [{ id: "a", labels: ["A;B"], properties: { okbId: "a" } }], relationships: [] });
    assert.throws(() => toNeptuneCsv(semi), (e: unknown) => e instanceof OkbError && /semicolon/.test(e.message));
    assert.doesNotThrow(() => toNeo4jCsv(semi), "Neo4j picks another delimiter, so a semicolon is fine there");
  });
  it("gives two different links different Neptune ids when an id holds a colon", () => {
    const g = graph({
      nodes: [], relationships: [
        { type: "T", from: "a:b", to: "c", properties: { n: 1 } },
        { type: "T", from: "a", to: "b:c", properties: { n: 2 } },
      ],
    });
    const rels = parseCsv(toNeptuneCsv(g).files["relationships.csv"]);
    assert.equal(rels.length, 3, "both links kept");
    assert.notEqual(rels[1][0], rels[2][0]);
  });
  it("writes a whole number past 2^53 as a double, not a long", () => {
    const g = graph({ nodes: [{ id: "a", labels: [], properties: { okbId: "a", big: 2 ** 60, small: 5 } }], relationships: [] });
    const [head] = parseCsv(toNeo4jCsv(g).files["nodes.csv"]);
    assert.ok(head.includes("big:double") && head.includes("small:long"), head.join());
  });
});

describe("okb export with a CSV format", () => {
  const run = (cwd: string, ...args: string[]) => spawnSync("node", [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });

  it("writes the files into --out and needs --out", () => {
    const dir = mkdtempSync(join(tmpdir(), "okb-csv-"));
    try {
      const r = run(WINE, "export", "--format", "neo4j-csv", "--out", join(dir, "n", "deep"));
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(readdirSync(join(dir, "n", "deep")).sort(), ["import.sh", "nodes.csv", "relationships.csv"]);
      assert.equal(parseCsv(readFileSync(join(dir, "n", "deep", "nodes.csv"), "utf8")).length, 10, "header plus the wine example's 9 nodes");
      const np = run(WINE, "export", "--format", "neptune-csv", "--out", join(dir, "p"));
      assert.equal(np.status, 0, np.stderr);
      assert.deepEqual(readdirSync(join(dir, "p")).sort(), ["nodes.csv", "relationships.csv"]);
      const missing = run(WINE, "export", "--format", "neo4j-csv");
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /give a folder with --out/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
