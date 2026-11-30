// Loading a KB to serve it: the reader's `Ontology`, with everything that isn't verified held back.
import path from "node:path";
import { Ontology, edgeProps, findRoot, OkbError, type GraphEdge, type OkbNode } from "@ontology-kit/reader";
import { OkbMcpError } from "./errors.ts";

/** What was left out of the served ontology because it isn't verified. */
export interface HeldBack {
  rules: number;
  /** Relationship links justified only by a held-back rule. */
  links: number;
}

export interface ServingOptions {
  /**
   * Serve rules that haven't been verified against their quote. By default they're held back, as
   * `okb export` does: a rule nobody has checked shouldn't reach an agent as if it were fact.
   */
  includeUnverified?: boolean;
}

/** The test `okb export` uses: only a rule whose verification is SUPPORTED counts (an approved correction is recorded as SUPPORTED too). */
export function isVerified(rule: OkbNode): boolean {
  return rule.type === "Rule" && rule.verification?.status === "SUPPORTED";
}

/**
 * Removes every trace of the rules that aren't verified: the rule and its edges (GOVERNS, CITES,
 * REFINES, FULFILLS), relationship links whose `rule` edge property points at it, and quotes that only
 * held-back rules cite (otherwise a source listing would still show the text).
 *
 * A relationship is stored as one edge per link, an inverse pair included, so dropping the edge drops
 * the link from both ends.
 */
export function holdBack(
  nodes: readonly OkbNode[],
  edges: readonly GraphEdge[],
): { nodes: OkbNode[]; edges: GraphEdge[]; held: HeldBack } {
  const hidden = new Set(nodes.filter((n) => n.type === "Rule" && !isVerified(n)).map((n) => n.id));
  if (hidden.size === 0) return { nodes: [...nodes], edges: [...edges], held: { rules: 0, links: 0 } };

  const citers = new Map<string, string[]>();
  for (const e of edges) if (e.type === "CITES") (citers.get(e.to) ?? citers.set(e.to, []).get(e.to)!).push(e.from);
  const orphanQuotes = new Set(
    nodes
      .filter((n) => n.type === "SourceLocation" && (citers.get(n.id) ?? []).length > 0 && citers.get(n.id)!.every((c) => hidden.has(c)))
      .map((n) => n.id),
  );
  const gone = (id: string) => hidden.has(id) || orphanQuotes.has(id);

  let links = 0;
  const kept = edges.filter((e) => {
    if (gone(e.from) || gone(e.to)) return false;
    const rule = edgeProps(e).rule;
    if (typeof rule === "string" && hidden.has(rule)) {
      links++;
      return false;
    }
    return true;
  });
  return { nodes: nodes.filter((n) => !gone(n.id)), edges: kept, held: { rules: hidden.size, links } };
}

/**
 * Loads an ontology folder for serving. Unless `includeUnverified` is set, the returned ontology is a
 * view of the folder without the rules that aren't verified (see `holdBack`), so the tools never need to
 * filter and nothing can leak. `held` says how much was left out. `root` is the folder that holds `okb.json` (the reader looks in the parents of the path given), which
 * `createServer` needs to read the documents that sources point to. Any okb format version the reader
 * loads works, including folders still on `nodes.json` and `edges.json`.
 */
export function loadForServing(folder: string, { includeUnverified = false }: ServingOptions = {}): { ontology: Ontology; held: HeldBack; root: string } {
  let full: Ontology;
  try {
    full = Ontology.load(folder);
  } catch (err) {
    if (err instanceof OkbError) throw new OkbMcpError(err.message);
    throw err;
  }
  // `Ontology.load` walks up to the folder that holds okb.json, so the documents and skills are read from there too.
  const root = findRoot(folder) ?? path.resolve(folder);
  if (includeUnverified) return { ontology: full, held: { rules: 0, links: 0 }, root };
  const { nodes, edges, held } = holdBack(full.nodes, full.edges);
  if (held.rules === 0) return { ontology: full, held, root };
  return { ontology: Ontology.fromData(nodes, edges, full.manifest), held, root };
}
