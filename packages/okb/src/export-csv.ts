/**
 * Bulk-loader CSV exports: files for `neo4j-admin database import` and for Amazon
 * Neptune's openCypher bulk loader. okb writes files; the team runs the loader.
 *
 * Both writers take the same ExportGraph as the Cypher export, so labels, ids and
 * property names agree across formats: every node has the `OkbNode` label plus its class
 * labels and an `okbId` property, and relationships are matched on `okbId`.
 *
 * Properties differ from node to node, so each file's header is the union of the
 * properties its rows use. A row that lacks a property leaves the field empty, which
 * both loaders read as "no value". An empty string and an empty list are therefore the
 * same as a missing value in CSV (the Cypher export has the same effect for empty lists).
 */
import { OkbError } from "@ontology-kit/reader";
import { CYPHER_NODE_LABEL, type ExportGraph } from "./export.ts";

export type CsvFormat = "neo4j-csv" | "neptune-csv";
export const CSV_FORMATS: readonly CsvFormat[] = ["neo4j-csv", "neptune-csv"];

/** A file name (relative to `--out`) and its text. */
export type CsvFiles = Record<string, string>;

type Kind = "string" | "long" | "double" | "boolean";
type Row = Record<string, unknown>;

/** One CSV field: quoted when it holds a comma, quote, CR or LF (RFC 4180, which both loaders read). */
export function csvField(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvLine = (fields: string[]) => fields.map(csvField).join(",") + "\n";

function kindOf(v: unknown): Kind {
  if (typeof v === "boolean") return "boolean";
  // A whole number past 2^53 has already lost digits in JSON, and one past 2^63 would overflow a long: write it as a double.
  if (typeof v === "number") return Number.isSafeInteger(v) ? "long" : "double";
  return "string";
}

/** The narrowest kind that holds every value: long and double widen to double, anything else mixed falls back to string. */
function widen(kinds: Iterable<Kind>): Kind {
  const set = new Set(kinds);
  if (set.size === 1) return [...set][0];
  if (set.size === 2 && set.has("long") && set.has("double")) return "double";
  return "string";
}

interface Column {
  name: string;
  kind: Kind;
  /** Some row holds a list. */
  list: boolean;
}

/** The union of properties across rows, in first-seen order, with one inferred type each. */
function columns(rows: Row[]): Column[] {
  const seen = new Map<string, { kinds: Kind[]; list: boolean }>();
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      if (v === undefined || v === null) continue;
      const entry = seen.get(k) ?? { kinds: [], list: false };
      for (const x of Array.isArray(v) ? v : [v]) entry.kinds.push(kindOf(x));
      if (Array.isArray(v)) entry.list = true;
      seen.set(k, entry);
    }
  }
  return [...seen].filter(([, e]) => e.kinds.length).map(([name, e]) => ({ name, kind: widen(e.kinds), list: e.list }));
}

/** A value as text in its column's kind. Objects (which okb doesn't store today) become JSON. */
function scalarText(v: unknown, kind: Kind): string {
  if (kind === "string") return typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  return String(v);
}

const withoutId = ({ okbId: _id, ...rest }: Row): Row => rest;

function guardNames(cols: Column[], where: string): void {
  const bad = cols.find((c) => /[:,\r\n\s]/.test(c.name));
  if (bad) throw new OkbError(`Property name ${JSON.stringify(bad.name)} on ${where} has a colon, comma, space or newline in it, which the CSV headers can't carry. Rename the slot.`);
}

// Neo4j

const NEO4J_DELIMITERS = [";", "|", "\u001f"];

/** Neo4j's array delimiter is one character shared by `:LABEL` and every `[]` column, so pick one no label or list item contains. */
function arrayDelimiter(g: ExportGraph): string {
  const texts: string[] = [];
  for (const n of g.nodes) {
    texts.push(...n.labels);
    for (const v of Object.values(n.properties)) if (Array.isArray(v)) texts.push(...v.map((x) => scalarText(x, "string")));
  }
  for (const r of g.relationships) for (const v of Object.values(r.properties)) if (Array.isArray(v)) texts.push(...v.map((x) => scalarText(x, "string")));
  const d = NEO4J_DELIMITERS.find((c) => !texts.some((t) => t.includes(c)));
  if (!d) throw new OkbError("Every array delimiter okb can use appears in a label or a list value, so the files can't be split safely. Change the values.");
  return d;
}

function neo4jHeader(c: Column): string {
  return `${c.name}:${c.kind}${c.list ? "[]" : ""}`;
}

function neo4jCell(v: unknown, c: Column, delimiter: string): string {
  if (v === undefined || v === null) return "";
  if (!c.list) return scalarText(v, c.kind);
  return (Array.isArray(v) ? v : [v]).map((x) => scalarText(x, c.kind)).join(delimiter);
}

export interface Neo4jCsv {
  files: CsvFiles;
  /** The `neo4j-admin database import full` command, with the file names this export wrote. */
  command: string;
}

export function toNeo4jCsv(g: ExportGraph): Neo4jCsv {
  const delimiter = arrayDelimiter(g);
  const nodeCols = columns(g.nodes.map((n) => withoutId(n.properties)));
  guardNames(nodeCols, "a node");
  const nodes = [csvLine(["okbId:ID", ":LABEL", ...nodeCols.map(neo4jHeader)])];
  g.nodes.forEach((n) => {
    nodes.push(csvLine([n.id, [CYPHER_NODE_LABEL, ...n.labels].join(delimiter), ...nodeCols.map((c) => neo4jCell(n.properties[c.name], c, delimiter))]));
  });

  const rels = uniqueRels(g);
  const relCols = columns(rels.map((r) => r.properties));
  guardNames(relCols, "a relationship");
  const relLines = [csvLine([":START_ID", ":END_ID", ":TYPE", ...relCols.map(neo4jHeader)])];
  for (const r of rels) relLines.push(csvLine([r.from, r.to, r.type, ...relCols.map((c) => neo4jCell(r.properties[c.name], c, delimiter))]));

  const files: CsvFiles = { "nodes.csv": nodes.join("") };
  if (rels.length) files["relationships.csv"] = relLines.join("");
  const quotedDelim = delimiter === ";" ? "';'" : delimiter === "|" ? "'|'" : "$'\\x1f'";
  const command = [
    "neo4j-admin database import full okb",
    '  --nodes="$PWD/nodes.csv"',
    ...(rels.length ? ['  --relationships="$PWD/relationships.csv"'] : []),
    `  --array-delimiter=${quotedDelim}`,
    "  --multiline-fields=true",
  ].join(" \\\n");
  files["import.sh"] = `#!/bin/sh\n# Written by okb. Run it from this folder (neo4j-admin wants absolute paths, so the command uses $PWD). It loads into a new database named "okb" and refuses to overwrite one (add --overwrite-destination to replace it).\n${command}\n`;
  return { files, command };
}

// Neptune

const NEPTUNE_TYPES: Record<Kind, string> = { string: "String", long: "Long", double: "Double", boolean: "Bool" };

/** Neptune's openCypher format has no list columns, so a column that holds any list becomes a String column of JSON arrays. */
function neptuneColumn(c: Column): Column {
  return c.list ? { ...c, kind: "string" } : c;
}

function neptuneCell(v: unknown, c: Column): string {
  if (v === undefined || v === null) return "";
  if (c.list) return JSON.stringify(v);
  return scalarText(v, c.kind);
}

export function toNeptuneCsv(g: ExportGraph): { files: CsvFiles; notes: string[] } {
  const notes: string[] = [];
  const header = (c: Column) => `${c.name}:${NEPTUNE_TYPES[c.kind]}`;
  const listCols = new Set<string>();

  const nodeCols = columns(g.nodes.map((n) => withoutId(n.properties))).map((c) => {
    if (c.list) listCols.add(c.name);
    return neptuneColumn(c);
  });
  guardNames(nodeCols, "a node");
  // `okbId` is the node's :ID and also a String property, so queries match on it the same way in every format.
  const nodes = [csvLine([":ID", ":LABEL", "okbId:String", ...nodeCols.map(header)])];
  const badLabel = g.nodes.flatMap((n) => n.labels).find((l) => l.includes(";"));
  if (badLabel !== undefined) throw new OkbError(`Class name ${JSON.stringify(badLabel)} has a semicolon in it, which separates the labels of a node in Neptune's CSV format. Rename the class.`);
  g.nodes.forEach((n) => {
    nodes.push(csvLine([n.id, [CYPHER_NODE_LABEL, ...n.labels].join(";"), n.id, ...nodeCols.map((c) => neptuneCell(n.properties[c.name], { ...c, list: listCols.has(c.name) }))]));
  });

  const rels = uniqueRels(g);
  const relCols = columns(rels.map((r) => r.properties)).map((c) => {
    if (c.list) listCols.add(c.name);
    return neptuneColumn(c);
  });
  guardNames(relCols, "a relationship");
  const relLines = [csvLine([":ID", ":START_ID", ":END_ID", ":TYPE", ...relCols.map(header)])];
  for (const r of rels) {
    relLines.push(csvLine([relId(r), r.from, r.to, r.type, ...relCols.map((c) => neptuneCell(r.properties[c.name], { ...c, list: false }))]));
  }
  if (listCols.size) notes.push(`Neptune's CSV format has no list columns, so list values in ${[...listCols].join(", ")} are written as JSON text (a String).`);

  const files: CsvFiles = { "nodes.csv": nodes.join("") };
  if (rels.length) files["relationships.csv"] = relLines.join("");
  return { files, notes };
}

// Shared

/**
 * Neptune needs an edge id, and the Cypher export merges on (from, type, to), so that triple is the id and a repeat collapses.
 * The parts are joined with `:`, and a `:` or `\` inside a part is escaped with `\`, so two different triples never share an
 * id. An id without either character comes out as `type:from:to`.
 */
const relId = (r: { type: string; from: string; to: string }) => [r.type, r.from, r.to].map((p) => p.replace(/[\\:]/g, "\\$&")).join(":");

/** One row per (type, from, to), last one wins, which is what MERGE in the Cypher export leaves. */
function uniqueRels(g: ExportGraph) {
  const m = new Map<string, ExportGraph["relationships"][number]>();
  for (const r of g.relationships) m.set(relId(r), r);
  return [...m.values()];
}

export function toCsvFiles(g: ExportGraph, format: CsvFormat): { files: CsvFiles; notes: string[] } {
  if (format === "neo4j-csv") return { files: toNeo4jCsv(g).files, notes: [] };
  return toNeptuneCsv(g);
}
