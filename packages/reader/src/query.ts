/**
 * The read-only query layer: pure functions above `Ontology` that return typed data, not text.
 *
 * A query is a JSON object with one key, the shapes `okb cq answer` stores (docs/FORMAT.md, "Expected
 * answers"): `find`, `traverse` and `slots`. `queryGet` is the fourth operation, the data `okb show --json`
 * prints. Everything reads through the `Ontology` primitives (`statedValues`, `inheritedFixed`,
 * `applicableSlots`, `rel`), so relationship storage stays in one place. Nothing here writes.
 *
 * Match rules, the choices behind them and what was left out are written down in decision 0034 and in
 * FORMAT.md. Results are sorted by name, and a thing appears once.
 */
import { OkbError } from "./errors.ts";
import { edgeProps } from "./relationships.ts";
import type { Ontology } from "./model.ts";
import type { GraphEdge, NodeType, OkbNode, StoredValue } from "./types.ts";

/** What one operation takes. Only the keys listed here are allowed. */
export interface FindQuery { class: string; where?: Record<string, QueryValue | QueryValue[]> }
export interface TraverseQuery { from: string | string[]; slot: string; direction?: "out" | "in"; depth?: number }
export interface SlotsQuery { of: string }
export type QueryValue = string | number | boolean;
/** A query: an object with exactly one of these keys. */
export type Query = { find: FindQuery } | { traverse: TraverseQuery } | { slots: SlotsQuery };

/** A node a query returns. */
export interface NodeHit { id: string; type: NodeType; name: string }
/** A slot a query returns. */
export interface SlotHit { id: string; name: string; valueType: string | undefined; relationship: boolean }
/**
 * One value a traversal reaches. `id` and `type` are set when the value is a node (a relationship
 * target); a property value has neither. `from` is the node it was read from and `depth` the hop (1 is
 * direct). `edge` holds the edge properties of a relationship link. `inheritedFrom` is the class whose
 * fixed value this is, when the node states none of its own.
 */
export interface TraverseHit {
  name: string;
  value: StoredValue;
  id?: string;
  type?: NodeType;
  from: string;
  depth: number;
  edge?: Record<string, unknown>;
  inheritedFrom?: string;
}
/** `queryGet`: a node and the edges on both sides of it, as `okb show --json` prints them. */
export interface GetResult { node: OkbNode; out: GraphEdge[]; in: GraphEdge[] }

export type QueryResult =
  | { kind: "find"; hits: NodeHit[] }
  | { kind: "traverse"; hits: TraverseHit[] }
  | { kind: "slots"; hits: SlotHit[] };

const SHAPES: ReadonlyMap<string, string[]> = new Map([
  ["find", ["class", "where"]],
  ["traverse", ["from", "slot", "direction", "depth"]],
  ["slots", ["of"]],
]);
/** The most hops a traversal takes. */
export const MAX_DEPTH = 3;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
// okb's cq compare (packages/okb/src/cqanswer.ts) normalizes names the same way; keep the two definitions equal.
const norm = (s: string) => s.trim().toLowerCase();
/** One collation for every result, so `--json` order and cq names don't change with the process's LANG. */
const collator = new Intl.Collator("en");
const byText = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
/** By name, then id (a property value has none, so it sorts as ""). */
const byName = (a: { name: string; id?: string }, b: { name: string; id?: string }) => byText(a.name, b.name) || byText(a.id ?? "", b.id ?? "");

/** Check a query's shape and return it typed, or throw an `OkbError` saying what is wrong. Names aren't looked up here. */
export function checkQuery(q: unknown): Query {
  const keys = isObj(q) ? Object.keys(q) : [];
  if (!isObj(q) || keys.length !== 1 || !SHAPES.has(keys[0])) throw new OkbError(`A query is an object with one key: ${[...SHAPES.keys()].join(", ")}. Example: {"traverse":{"from":"Chateau Morgon","slot":"produces"}}`);
  const kind = keys[0];
  const allowed = SHAPES.get(kind)!;
  const body = q[kind];
  if (!isObj(body)) throw new OkbError(`"${kind}" must be an object with ${allowed.join(", ")}.`);
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new OkbError(`"${kind}" doesn't take ${unknown.map((k) => `"${k}"`).join(", ")}. It takes ${allowed.join(", ")}.`);
  const name = (k: string) => {
    if (body[k] === undefined) throw new OkbError(`"${kind}" needs "${k}".`);
    if (typeof body[k] !== "string" || !body[k]) throw new OkbError(`"${kind}.${k}" must be a name (text).`);
  };
  if (kind === "find") {
    name("class");
    const w = body.where;
    if (w !== undefined) {
      if (!isObj(w)) throw new OkbError(`"find.where" must be an object of slot: value.`);
      for (const [slot, v] of Object.entries(w)) {
        const vals = Array.isArray(v) ? v : [v];
        if (!vals.length || !vals.every((x) => ["string", "number", "boolean"].includes(typeof x))) throw new OkbError(`"find.where.${slot}" must be a value or a list of values.`);
      }
    }
  } else if (kind === "traverse") {
    name("slot");
    const from = body.from;
    if (from === undefined) throw new OkbError(`"traverse" needs "from".`);
    if (!(typeof from === "string" && from) && !(Array.isArray(from) && from.length && from.every((x) => typeof x === "string" && x))) throw new OkbError(`"traverse.from" must be a name (text) or a list of names.`);
    if (body.direction !== undefined && body.direction !== "out" && body.direction !== "in") throw new OkbError(`"traverse.direction" must be "out" or "in".`);
    const d = body.depth;
    if (d !== undefined && (!Number.isInteger(d) || (d as number) < 1 || (d as number) > MAX_DEPTH)) throw new OkbError(`"traverse.depth" must be a whole number from 1 to ${MAX_DEPTH}.`);
  } else name("of");
  return q as Query;
}

/** Run a query. Throws an `OkbError` when its shape is wrong or a name in it doesn't exist. */
export function query(ont: Ontology, q: unknown): QueryResult {
  const checked = checkQuery(q);
  if ("find" in checked) return { kind: "find", hits: queryFind(ont, checked.find) };
  if ("traverse" in checked) return { kind: "traverse", hits: queryTraverse(ont, checked.traverse) };
  return { kind: "slots", hits: querySlots(ont, checked.slots) };
}

/** The distinct names in a result, sorted: the list `okb cq answer` compares with `expect`. */
export function resultNames(r: QueryResult): string[] {
  return [...new Set(r.hits.map((h) => h.name))].sort(byText);
}

const hit = (ont: Ontology, id: string): NodeHit => {
  const n = ont.require(id);
  return { id, type: n.type, name: ont.label(id) };
};

/**
 * A node's own values for a slot, else what a class fixes for it. Relationship values are node ids; the rest are literals.
 * Only edges leaving a class are inherited, so reading in reverse never falls back to the class.
 */
function read(ont: Ontology, id: string, slotId: string, reverse: boolean): { values: unknown[]; inheritedFrom?: string } {
  const stated = (n: string) => (reverse ? flipped(ont, n, slotId) : ont.statedValues(n, slotId));
  const own = stated(id);
  if (own.length || reverse) return { values: own };
  for (const c of ont.classContext(id)) {
    if (c === id) continue;
    const vals = stated(c);
    if (vals.length) return { values: vals, inheritedFrom: c };
  }
  return { values: [] };
}

/** Literal values plus the relationship read the other way round than the slot says. */
function flipped(ont: Ontology, id: string, slotId: string): unknown[] {
  const spec = ont.rel.spec(slotId);
  if (!spec) return ont.statedValues(id, slotId);
  return spec.reverse ? ont.targets(id, spec.type) : ont.sources(id, spec.type);
}

/** Instances of a class (and its subclasses) whose slot values match. Every `where` slot must match, and a list means all of its values. */
export function queryFind(ont: Ontology, q: FindQuery): NodeHit[] {
  const cls = ont.find(q.class, "Class");
  const where = Object.entries(q.where ?? {}).map(([slot, v]) => ({
    id: ont.find(slot, "Slot").id,
    relationship: ont.rel.spec(ont.find(slot, "Slot").id) !== null,
    want: (Array.isArray(v) ? v : [v]).map((x) => String(x)),
  }));
  const matches = (id: string, w: { id: string; relationship: boolean; want: string[] }) => {
    const have = read(ont, id, w.id, false).values.map((v) => norm(valueName(ont, v, w.relationship)));
    // "*" is "has any value".
    return w.want.every((x) => (x === "*" ? have.length > 0 : have.includes(norm(x))));
  };
  const out = ont.ofType("Instance")
    .filter((i) => ont.instanceClasses(i.id).has(cls.id))
    .filter((i) => where.every((w) => matches(i.id, w)))
    .map((i) => hit(ont, i.id));
  return out.sort(byName);
}

/** What a stored value is called: the label of the node it points at when the slot is a relationship, else its text. */
const valueName = (ont: Ontology, v: unknown, relationship: boolean): string => (relationship && typeof v === "string" && ont.get(v) ? ont.label(v) : String(v));

/**
 * What a slot gives from one or more classes or instances. A relationship slot follows its own direction
 * (an inverse slot reads the same edges backwards); `direction: "in"` reads it the other way. `depth` follows
 * the same slot again from each node it reaches, up to 3 hops, never revisiting a node.
 */
export function queryTraverse(ont: Ontology, q: TraverseQuery): TraverseHit[] {
  const found = (Array.isArray(q.from) ? q.from : [q.from]).map((f) => ont.find(f, ["Class", "Instance"]));
  const starts = found.filter((s, i) => found.findIndex((o) => o.id === s.id) === i);
  const slot = ont.find(q.slot, "Slot");
  const depth = q.depth ?? 1;
  const spec = ont.rel.spec(slot.id);
  const relationship = spec !== null;
  if ((depth > 1 || q.direction) && !relationship) throw new OkbError(`"${slot.name}" is a property, so it has no direction or hops. Only a relationship can be followed more than once.`);
  const reverse = q.direction === "in";
  const hits: TraverseHit[] = [];
  const seen = new Set(starts.map((s) => s.id));
  let frontier = starts.map((s) => s.id);
  for (let level = 1; level <= depth && frontier.length; level++) {
    const next: string[] = [];
    for (const id of frontier) {
      const { values, inheritedFrom } = read(ont, id, slot.id, reverse);
      for (const v of values) {
        const node = relationship && typeof v === "string" ? ont.get(v) : undefined;
        const h: TraverseHit = { name: valueName(ont, v, relationship), value: v as StoredValue, from: id, depth: level };
        if (node) {
          h.id = node.id; h.type = node.type;
          const e = spec && edgeBetween(ont, inheritedFrom ?? id, node.id, spec.type, spec.reverse !== reverse);
          if (e) { const p = edgeProps(e); if (Object.keys(p).length) h.edge = p; }
          if (!seen.has(node.id)) { seen.add(node.id); next.push(node.id); }
        }
        if (inheritedFrom) h.inheritedFrom = inheritedFrom;
        hits.push(h);
      }
    }
    frontier = next;
  }
  return hits.sort((a, b) => a.depth - b.depth || byName(a, b));
}

function edgeBetween(ont: Ontology, id: string, other: string, type: string, reverse: boolean): GraphEdge | undefined {
  const [from, to] = reverse ? [other, id] : [id, other];
  return ont.outEdges(from, type).find((e) => e.to === to);
}

/** The slots a class (own and inherited) or an instance has. */
export function querySlots(ont: Ontology, q: SlotsQuery): SlotHit[] {
  const of = ont.find(q.of, ["Class", "Instance"]);
  return ont.applicableSlots(of.id)
    .map((id) => ont.require(id, "Slot"))
    .map((s) => ({ id: s.id, name: ont.label(s.id), valueType: s.valueType, relationship: ont.rel.spec(s.id) !== null }))
    .sort(byName);
}

/** One node (by id, name or `class:Foo`) with the edges leaving and entering it: the data `okb show --json` prints. */
export function queryGet(ont: Ontology, ref: string): GetResult {
  const node = ont.find(ref);
  return { node, out: ont.edges.filter((e) => e.from === node.id), in: ont.edges.filter((e) => e.to === node.id) };
}
