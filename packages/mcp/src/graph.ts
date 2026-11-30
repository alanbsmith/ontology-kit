// Reading the served ontology the way the tools need it: names, forgiving lookup, rules and their
// citations, relationships with their labels. Everything goes through the reader (`Ontology`, `ont.rel`,
// the query layer); nothing here knows how relationships are stored.
import {
  edgeProps, isStructuralEdgeType, queryGet, queryTraverse, querySlots,
  type GraphEdge, type OkbNode, type Ontology, type SlotNode,
} from "@ontology-kit/reader";
import { OkbMcpError } from "./errors.ts";

type Bag = Record<string, unknown>;
/** A node's fields by name, for the optional fields the typed union doesn't share. */
export const bag = (n: OkbNode): Bag => n as unknown as Bag;

/** What a node is called: its name, or for a source document its title. */
export function displayName(n: OkbNode): string {
  const b = bag(n);
  return String(b.name ?? b.title ?? n.id);
}

export function byName(a: OkbNode, b: OkbNode): number {
  return displayName(a).localeCompare(displayName(b));
}

/** "Segmented Control", "SegmentedControl" and "segmented-control" all squash to the same string. */
export function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function asStrings(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];
}

function nodes(ont: Ontology, ids: Iterable<string>): OkbNode[] {
  const out: OkbNode[] = [];
  for (const id of ids) {
    const n = ont.get(id);
    if (n) out.push(n);
  }
  return out;
}

// Classes ---------------------------------------------------------------

export const parents = (ont: Ontology, id: string): OkbNode[] => nodes(ont, ont.parents(id)).filter((n) => n.type === "Class");
export const children = (ont: Ontology, id: string): OkbNode[] => nodes(ont, ont.children(id)).filter((n) => n.type === "Class").sort(byName);
/** Nearest first. Excludes the class itself. */
export const ancestors = (ont: Ontology, id: string): OkbNode[] => nodes(ont, ont.ancestors(id));
export const descendants = (ont: Ontology, id: string): OkbNode[] => nodes(ont, ont.descendants(id));

/** Instances of a class and its subclasses (or of the class alone), by name. */
export function instancesOf(ont: Ontology, classId: string, { direct = false } = {}): OkbNode[] {
  const ids = direct ? [classId] : [classId, ...ont.descendants(classId)];
  const seen = new Set<string>();
  return ids
    .flatMap((id) => nodes(ont, ont.sources(id, "INSTANCE_OF")))
    .filter((n) => n.type === "Instance" && !seen.has(n.id) && seen.add(n.id))
    .sort(byName);
}

/** A node's own classes first, then their ancestors. */
export function classesOf(ont: Ontology, node: OkbNode): OkbNode[] {
  if (node.type === "Class") return [node, ...ancestors(ont, node.id)];
  const own = nodes(ont, ont.targets(node.id, "INSTANCE_OF")).filter((n) => n.type === "Class");
  const seen = new Set(own.map((c) => c.id));
  const out: OkbNode[] = [...own];
  for (const c of own) for (const a of ancestors(ont, c.id)) if (!seen.has(a.id)) (seen.add(a.id), out.push(a));
  return out;
}

// Lookup ----------------------------------------------------------------

const NAMED_TYPES = new Set(["Class", "Slot", "Instance", "Rule", "Source"]);

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

/**
 * Finds one node by id, `type:Name`, exact name, synonym, or (when it's unambiguous) a case-insensitive
 * substring of a name. More forgiving than the reader's `find`, which matches a whole name only. Throws
 * with the candidates when the reference is unknown or ambiguous.
 */
export function resolve(ont: Ontology, ref: string, types?: string[]): OkbNode {
  const allowed = (n: OkbNode) => !types || types.includes(n.type);
  const raw = ref.trim();
  const direct = ont.get(raw);
  if (direct && allowed(direct)) return direct;

  const prefixed = /^(class|slot|instance|rule|source):(.+)$/i.exec(raw);
  const wantType = prefixed ? capitalize(prefixed[1]!) : undefined;
  const text = (prefixed ? prefixed[2]! : raw).trim().toLowerCase();
  const pool = ont.nodes.filter((n) => NAMED_TYPES.has(n.type) && allowed(n) && (!wantType || n.type === wantType));

  const exact = pool.filter((n) => displayName(n).toLowerCase() === text || squash(displayName(n)) === squash(text));
  const synonym = pool.filter((n) => asStrings(bag(n).synonyms).some((s) => s.toLowerCase() === text));
  const partial = pool.filter((n) => displayName(n).toLowerCase().includes(text) || squash(displayName(n)).includes(squash(text)));
  for (const tier of [exact, synonym, partial]) {
    if (tier.length === 1) return tier[0]!;
    if (tier.length > 1) {
      // A class and a slot sharing a name is the usual ambiguity; the class is almost always meant.
      const classes = tier.filter((n) => n.type === "Class");
      if (classes.length === 1 && tier !== partial) return classes[0]!;
      throw new OkbMcpError(
        `"${ref}" is ambiguous. Did you mean: ${tier.slice(0, 8).map((n) => `${n.type.toLowerCase()}:${displayName(n)}`).join(", ")}?`,
      );
    }
  }
  const near = pool.filter((n) => text.split(/\s+/).some((w) => w.length > 2 && displayName(n).toLowerCase().includes(w))).slice(0, 5);
  throw new OkbMcpError(
    `Nothing named "${ref}"${types ? ` (looking for ${types.join(" or ").toLowerCase()})` : ""}.` +
      (near.length ? ` Similar: ${near.map((n) => displayName(n)).join(", ")}.` : " Try `find` to search."),
  );
}

// Slots and values ------------------------------------------------------

export interface PropertyValue {
  slot: OkbNode;
  value: unknown;
  /** The class whose fixed value this is, when the node states none of its own. */
  inheritedFrom: OkbNode | undefined;
}

/** Property slots (not relationships) and their values for a class or instance, with inheritance, by slot name. */
export function propertyValues(ont: Ontology, node: OkbNode): PropertyValue[] {
  if (node.type !== "Class" && node.type !== "Instance") return [];
  const out: PropertyValue[] = [];
  for (const slot of querySlots(ont, { of: node.id })) {
    if (slot.relationship) continue;
    const hits = queryTraverse(ont, { from: node.id, slot: slot.id });
    if (hits.length === 0) continue;
    const via = hits[0]!.inheritedFrom;
    out.push({
      slot: ont.require(slot.id),
      value: hits.length === 1 ? hits[0]!.value : hits.map((h) => h.value),
      inheritedFrom: via ? ont.get(via) : undefined,
    });
  }
  return out.sort((a, b) => String(bag(a.slot).name).localeCompare(String(bag(b.slot).name)));
}

/** Slots attached to the class or inherited from its ancestors. `from` is the class that declares each. */
export function slotsOf(ont: Ontology, classNode: OkbNode): { slot: OkbNode; from: OkbNode }[] {
  const out: { slot: OkbNode; from: OkbNode }[] = [];
  const seen = new Set<string>();
  for (const c of [classNode, ...ancestors(ont, classNode.id)]) {
    for (const s of nodes(ont, ont.ownSlots(c.id))) {
      if (s.type === "Slot" && !seen.has(s.id)) (seen.add(s.id), out.push({ slot: s, from: c }));
    }
  }
  return out;
}

// Relationships ---------------------------------------------------------

/** How each relationship edge type is named from either end, read once per call. */
export interface RelNames {
  /** The relationship's own (forward) name. */
  name(type: string): string;
  /** True when the relationship has a declared inverse name. */
  hasInverse(type: string): boolean;
  /** The name from the other end: the declared inverse, else "name (incoming)". */
  inverseLabel(type: string): string;
}

export function relNames(ont: Ontology): RelNames {
  const slots = new Map<string, OkbNode>();
  const inverse = new Map<string, string>();
  for (const [type, slotId] of ont.rel.edgeTypes()) {
    const slot = ont.get(slotId);
    if (!slot) continue;
    slots.set(type, slot);
    const other = ont.inverses(slotId).map((id) => ont.get(id)).find((s) => s?.type === "Slot");
    if (other) inverse.set(type, displayName(other));
  }
  const name = (type: string) => (slots.has(type) ? displayName(slots.get(type)!) : type);
  return {
    name,
    hasInverse: (type) => inverse.has(type),
    inverseLabel: (type) => inverse.get(type) ?? `${name(type)} (incoming)`,
  };
}

/** The slots that store a relationship, by name. An inverse is the same relationship, so it isn't listed. */
export function relationshipSlots(ont: Ontology): SlotNode[] {
  return ont.ofType("Slot").filter((s) => s.valueType === "Instance" && ont.rel.isPrimary(s.id)).sort(byName);
}

export interface RelationshipEnd {
  /** The relationship as the reader sees it from this node (the inverse name when incoming). */
  label: string;
  /** The relationship's own (forward) name, whichever end the node is on. */
  relName: string;
  /** True when `label` is a declared inverse name rather than a generated one. */
  hasInverse: boolean;
  direction: "out" | "in";
  other: OkbNode;
  props: Record<string, unknown>;
}

/**
 * Every relationship value on the node, both directions, from the edges `queryGet` returns. Class-level
 * edges to instances are facts about every member, so a node also gets those of its classes.
 */
export function relationshipsOf(ont: Ontology, node: OkbNode, { inherited = true } = {}): RelationshipEnd[] {
  const names = relNames(ont);
  const out: RelationshipEnd[] = [];
  const add = (e: GraphEdge, direction: "out" | "in", inheritedFrom?: OkbNode) => {
    const other = ont.get(direction === "out" ? e.to : e.from);
    if (!other || isStructuralEdgeType(e.type)) return;
    const props = edgeProps(e);
    out.push({
      label: direction === "out" ? names.name(e.type) : names.inverseLabel(e.type),
      relName: names.name(e.type),
      hasInverse: names.hasInverse(e.type),
      direction,
      other,
      props: inheritedFrom ? { ...props, inheritedFrom: displayName(inheritedFrom) } : props,
    });
  };
  const own = queryGet(ont, node.id);
  for (const e of own.out) add(e, "out");
  for (const e of own.in) add(e, "in");
  if (inherited) {
    const have = new Set(out.map((r) => `${r.label}|${r.direction}|${r.other.id}`));
    for (const c of classesOf(ont, node)) {
      if (c.id === node.id) continue;
      for (const e of queryGet(ont, c.id).out) {
        const target = ont.get(e.to);
        if (target?.type !== "Instance" || isStructuralEdgeType(e.type)) continue; // only values that are facts about the members
        const key = `${names.name(e.type)}|out|${target.id}`;
        if (have.has(key)) continue;
        have.add(key);
        add(e, "out", c);
      }
    }
  }
  return out.sort((a, b) => a.label.localeCompare(b.label) || displayName(a.other).localeCompare(displayName(b.other)));
}

/**
 * Resolves `preferredOver`, `PREFERRED_OVER` or `preferred over` to a relationship slot. `backwards` says
 * the slot named is the inverse of the one that stores the edges, so it reads them against their stored direction.
 */
export function resolveRelationship(ont: Ontology, ref: string): { slot: OkbNode; backwards: boolean } {
  const want = squash(ref);
  const slots = ont.ofType("Slot").filter((s) => ont.rel.spec(s.id) !== null);
  const hit = slots.find((s) => squash(String(s.relType ?? "")) === want || squash(s.name) === want);
  if (hit) return { slot: hit, backwards: ont.rel.spec(hit.id)!.reverse };
  const known = relationshipSlots(ont).map((s) => s.name).join(", ");
  throw new OkbMcpError(`No relationship called "${ref}". Relationships in this ontology: ${known || "none"}.`);
}

// Property values as text -----------------------------------------------

/** Text that `splitValues` or the `get` tool's own annotations (`(from X)`, `(inherited from X)`) would misread, so it is written as a JSON string. */
const NEEDS_QUOTES = /, |^"|[\r\n]| — | \(inherited from | \((?:from|inherited from) [^)]*\)$/;

/** One value of a property as the `get` tool prints it. Text that would read as a list, a quote, a second line or an annotation is written as a JSON string, so ordinary values keep their plain form. */
function valueText(v: unknown): string {
  if (typeof v === "string") return NEEDS_QUOTES.test(v) ? JSON.stringify(v) : v;
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** A property's value or values, comma-separated, for `get`. `splitValues` is its inverse. */
export function showValues(value: unknown): string {
  return (Array.isArray(value) ? value : [value]).map(valueText).join(", ");
}

/**
 * Reads the values `showValues` wrote from the start of `text`: split on ", " outside quoted strings. An unquoted value
 * also ends at any of `stops` (text that follows the values on the line, such as an annotation or a description), and
 * a quoted one may be followed by one. Returns the values and what is left after them.
 */
export function readValues(text: string, stops: readonly string[] = []): { values: string[]; rest: string } {
  const values: string[] = [];
  const after = [", ", ...stops].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const quotedAt = new RegExp(`^"(?:[^"\\\\]|\\\\.)*"(?=${after}|$)`);
  let i = 0;
  while (i <= text.length) {
    const quoted = quotedAt.exec(text.slice(i))?.[0];
    let token: string;
    if (quoted !== undefined) {
      token = JSON.parse(quoted) as string;
      i += quoted.length;
    } else {
      const ends = [", ", ...stops].map((x) => text.indexOf(x, i)).filter((x) => x !== -1);
      const end = ends.length ? Math.min(...ends) : text.length;
      token = text.slice(i, end);
      i = end;
    }
    values.push(token);
    if (!text.startsWith(", ", i)) break;
    i += 2; // the ", "
  }
  return { values, rest: text.slice(i) };
}

/** The values in `text` as `showValues` wrote them: split on ", " outside quoted strings. */
export function splitValues(text: string): string[] {
  return readValues(text).values;
}

// Rules and provenance --------------------------------------------------

export interface Citation {
  quote: string;
  source: string;
  locator: string;
  lines: string | undefined;
  link: string | undefined;
}

export interface Rule {
  id: string;
  modality: string;
  statement: string;
  /** SUPPORTED, or why a reader should be careful. */
  caveat: string | undefined;
  citations: Citation[];
}

/** Rules that govern the node itself. */
export const rulesGoverning = (ont: Ontology, nodeId: string): OkbNode[] => nodes(ont, ont.sources(nodeId, "GOVERNS")).filter((n) => n.type === "Rule");

export function describeRule(ont: Ontology, rule: OkbNode): Rule {
  const b = bag(rule);
  const status = (b.verification as { status?: string } | undefined)?.status;
  let caveat: string | undefined;
  if (b.extractionConfidence === "corrected") caveat = "corrected from the first draft";
  else if (status && status !== "SUPPORTED") caveat = `verification: ${status.toLowerCase()}`;
  else if (b.extracted && !b.verification) caveat = "not verified against its quote";
  return {
    id: rule.id,
    modality: String(b.modality ?? ""),
    statement: String(b.statement ?? b.name ?? rule.id),
    caveat,
    citations: citationsFor(ont, rule.id),
  };
}

/** The passages a node cites, each with its source document and place in it. */
export function citationsFor(ont: Ontology, nodeId: string): Citation[] {
  return nodes(ont, ont.targets(nodeId, "CITES"))
    .filter((n) => n.type === "SourceLocation")
    .map((loc) => {
      const l = bag(loc);
      const source = nodes(ont, ont.targets(loc.id, "PART_OF")).find((s) => s.type === "Source");
      return {
        quote: String(l.quote ?? ""),
        source: source ? displayName(source) : "unknown source",
        locator: String(l.locator ?? ""),
        lines: typeof l.lines === "string" || typeof l.lines === "number" ? String(l.lines) : undefined,
        link: typeof l.sourceLink === "string" ? l.sourceLink : typeof l.pageLink === "string" ? l.pageLink : undefined,
      };
    });
}
