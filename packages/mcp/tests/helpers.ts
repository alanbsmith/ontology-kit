import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { GraphEdge, OkbNode, Ontology } from "@ontology-kit/reader";
import { loadForServing, type ServingOptions } from "../src/serving.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..", "..");

/** The fictional fixture: a UI kit, with rules from three documents, all verified. */
export const LUMEN = path.join(HERE, "fixtures", "lumen");
/** KBs the okb package builds, so the server is exercised on data okb really writes. */
export const WINE = path.join(REPO, "packages", "okb", "examples", "wine");
export const ESPRESSO = path.join(REPO, "packages", "okb", "examples", "espresso");
const OKB = path.join(REPO, "packages", "okb", "src", "cli.ts");

const temps: string[] = [];
process.on("exit", () => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
/** A fresh folder that is removed when the test process exits. */
export function tempDir(prefix = "okb-mcp-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

export function lumen(options: ServingOptions = {}): Ontology {
  return loadForServing(LUMEN, options).ontology;
}

/** Runs the real okb CLI in a folder and returns what it printed. Throws if it fails. */
export function okb(folder: string, ...args: string[]): string {
  const r = spawnSync(process.execPath, [OKB, "-C", folder, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`okb ${args.join(" ")} failed: ${r.stdout}${r.stderr}`);
  return r.stdout;
}

/**
 * A tiny hand-built ontology for cases the Lumen fixture lacks: a declared inverse, a corrected rule,
 * and rules that aren't verified (never checked, OVERREACH, UNSUPPORTED), one of which is the only
 * justification for a link and each of which is the only citer of its quote.
 */
export function syntheticData(): { nodes: OkbNode[]; edges: GraphEdge[] } {
  const nodes = [
    { type: "Ontology", id: "ontology", name: "Synthetic", domain: "tests" },
    { type: "Class", id: "c.author", name: "Author" },
    { type: "Class", id: "c.book", name: "Book", synonyms: ["volume"] },
    { type: "Class", id: "c.genre", name: "Genre" },
    { type: "Slot", id: "s.genre", name: "genre", valueType: "String", cardinality: "single" },
    { type: "Slot", id: "s.wrote", name: "wrote", valueType: "Instance", relType: "WROTE", cardinality: "multiple" },
    { type: "Slot", id: "s.written-by", name: "writtenBy", valueType: "Instance", relType: "WRITTEN_BY", cardinality: "single" },
    { type: "Instance", id: "i.ann", name: "Ann", values: {} },
    { type: "Instance", id: "i.tides", name: "Tides", values: { "s.genre": "poetry" } },
    { type: "Instance", id: "i.echoes", name: "Echoes", values: {} },
    { type: "Source", id: "src.guide", title: "Guide", localPath: "guide.md" },
    { type: "SourceLocation", id: "loc.guide.1", quote: "Books must have an author.", locator: "Guide > Books", lines: "4" },
    { type: "Rule", id: "rule.corrected", name: "Corrected", modality: "SHOULD", statement: "Books should have an author.", extracted: true, extractionConfidence: "corrected", verification: { status: "SUPPORTED" } },
    { type: "Rule", id: "rule.unverified", name: "Unverified", modality: "MAY", statement: "Books may have a genre.", extracted: true },
    { type: "SourceLocation", id: "loc.guide.2", quote: "Every book has a genre, usually.", locator: "Guide > Genres", lines: "9" },
    { type: "SourceLocation", id: "loc.guide.3", quote: "Poems are never prose.", locator: "Guide > Genres", lines: "11" },
    { type: "Rule", id: "rule.overreach", name: "Overreach", modality: "MUST", statement: "Books must always have a genre.", extracted: true, verification: { status: "OVERREACH" } },
    { type: "Rule", id: "rule.unsupported", name: "Unsupported", modality: "MUST_NOT", statement: "Poems are never prose.", extracted: true, verification: { status: "UNSUPPORTED" } },
  ] as unknown as OkbNode[];
  const edges: GraphEdge[] = [
    { from: "c.author", type: "HAS_SLOT", to: "s.wrote" },
    { from: "s.wrote", type: "RANGE", to: "c.book" },
    { from: "s.wrote", type: "INVERSE_OF", to: "s.written-by" },
    { from: "i.ann", type: "INSTANCE_OF", to: "c.author" },
    { from: "i.tides", type: "INSTANCE_OF", to: "c.book" },
    { from: "i.ann", type: "WROTE", to: "i.tides" },
    { from: "rule.corrected", type: "GOVERNS", to: "c.book" },
    { from: "rule.corrected", type: "CITES", to: "loc.guide.1" },
    { from: "loc.guide.1", type: "PART_OF", to: "src.guide" },
    { from: "rule.unverified", type: "GOVERNS", to: "c.book" },
    { from: "rule.overreach", type: "GOVERNS", to: "c.book" },
    { from: "rule.overreach", type: "CITES", to: "loc.guide.2" },
    { from: "loc.guide.2", type: "PART_OF", to: "src.guide" },
    { from: "rule.unsupported", type: "GOVERNS", to: "c.book" },
    { from: "rule.unsupported", type: "CITES", to: "loc.guide.3" },
    { from: "loc.guide.3", type: "PART_OF", to: "src.guide" },
    // A link whose only justification is a rule that isn't verified.
    { from: "i.ann", type: "WROTE", to: "i.echoes", rule: "rule.overreach" },
  ];
  return { nodes, edges };
}

/** Writes nodes and edges to a new ontology folder, in the current file format. */
export function writeFolder(nodes: readonly OkbNode[], edges: readonly GraphEdge[]): string {
  const dir = tempDir();
  const lines = (xs: readonly unknown[]) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
  writeFileSync(path.join(dir, "okb.json"), JSON.stringify({ format: "okb-lpg/3", name: "Synthetic", currentStep: 8 }));
  writeFileSync(path.join(dir, "nodes.jsonl"), lines(nodes));
  writeFileSync(path.join(dir, "edges.jsonl"), lines(edges));
  return dir;
}

/** An ontology folder on disk with rules in every verification state. */
export function syntheticFolder(): string {
  const { nodes, edges } = syntheticData();
  return writeFolder(nodes, edges);
}

export function synthetic(options: ServingOptions = {}): Ontology {
  return loadForServing(syntheticFolder(), options).ontology;
}

/**
 * A folder built by the real okb CLI from a copy of the Lumen fixture, with one rule nobody has
 * verified, the quote only that rule cites, and a relationship link that rule justifies.
 */
export function okbBuiltWithUnverifiedRule(): { dir: string; ruleId: string; quoteId: string; quote: string } {
  const dir = tempDir("okb-mcp-built-");
  cpSync(LUMEN, dir, { recursive: true });
  const quote = "Return focus to the element that opened the Modal when it closes.";
  const quoteId = /Added (\S+) at/.exec(okb(dir, "quote", "add", "Modal", quote))![1]!;
  const ruleId = /Added rule (\S+) \(/.exec(
    okb(dir, "rule", "add", "--statement", "A Modal must return focus to what opened it.", "--modality", "MUST", "--governs", "Modal", "--cites", quoteId),
  )![1]!;
  okb(dir, "link", "Modal", "shippedIn", "lumen-ios", "--rule", ruleId);
  return { dir, ruleId, quoteId, quote };
}
