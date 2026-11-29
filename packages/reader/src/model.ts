/** Loading, saving and navigating an ontology folder (okb.json + nodes.jsonl + edges.jsonl; see layout.ts). Part of @ontology-kit/reader. */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { OkbError } from "./errors.ts";
import { compareNatural, finishSave, readGraph, saveInterrupted, writeGraph } from "./layout.ts";
import { acquireLock, isLocked, waitUnlocked } from "./lock.ts";
import { FORMAT_VERSION } from "./registry.ts";
import * as naming from "./naming.ts";
import { Relationships, edgeProps, isRelationship } from "./relationships.ts";
import {
  DISPOSITIONS, VALUE_TYPES,
  type ClassNode, type Conventions, type Facets, type GraphEdge, type InstanceNode, type Manifest, type NodeOf, type NodeType,
  type OkbNode, type OntologyNode, type RuleNode, type SlotNode, type StoredValue,
} from "./types.ts";

export { DISPOSITIONS, VALUE_TYPES };
export const FORMAT: string = FORMAT_VERSION;
export const MANIFEST = "okb.json";
const ID_PREFIX: Partial<Record<NodeType, string>> = {
  CompetencyQuestion: "cq", DesignDecision: "d", Class: "c", Slot: "s", Instance: "i", Term: "t", ReusedOntology: "r", Source: "src", SourceLocation: "loc", Rule: "rule",
};
/** Nodes whose ids always carry a tag: different people can add different ones with the same name (or none). */
const TAGGED_TYPES = new Set<NodeType>(["CompetencyQuestion", "DesignDecision", "Instance", "SourceLocation"]);
const TAG_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"; // Crockford base32: lowercase, no i l o u

/**
 * Six characters (30 bits) that two branches won't pick twice. Random, except when
 * SOURCE_DATE_EPOCH is set (a reproducible build): then a hash of the epoch, the type,
 * the name and the attempt number, so generated output like examples/wine is identical
 * on every run.
 */
function idTag(type: NodeType, name: string | undefined, attempt: number): string {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  const bytes = epoch
    ? createHash("sha256").update(`${epoch}\0${type}\0${name ?? ""}\0${attempt}`).digest()
    : randomBytes(6);
  let tag = "";
  for (let i = 0; i < 6; i++) tag += TAG_ALPHABET[bytes[i] % 32];
  return tag;
}

/** Now as `2026-11-21T14:03:22Z`. SOURCE_DATE_EPOCH pins it, like the id tags, so generated output is the same on every run. */
function timestamp(): string {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch !== undefined && epoch !== "" && !/^\d+$/.test(epoch)) throw new OkbError(`SOURCE_DATE_EPOCH must be whole seconds since 1970; got '${epoch}'.`);
  const ms = epoch ? Number(epoch) * 1000 : Date.now();
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** `okb show class:Genre` etc.: prefixes that say which kind of node a name refers to. */
const REF_PREFIX: Record<string, NodeType> = {
  class: "Class", slot: "Slot", instance: "Instance", term: "Term", cq: "CompetencyQuestion", question: "CompetencyQuestion", decision: "DesignDecision",
};

export { OkbError };

/** What a node is called: its name, or a question's/term's text, or a decision's title. */
export function nodeLabel(n: OkbNode): string {
  if ("name" in n) return n.name;
  if ("text" in n) return n.text;
  if ("title" in n) return n.title;
  return n.id;
}

/** Every name-like field a node can be looked up by (a quote's text counts: its id has a random tag). */
function lookupNames(n: OkbNode): string[] {
  // A hand-edited file can hold a number or object here; those can't be looked up by name, and must not reach key().
  // Positions are fixed (name, text, title, quote): callers slice the first two, so a missing field stays as "".
  return ["name", "text", "title", "quote"].map((f) => {
    const v = (n as unknown as Record<string, unknown>)[f];
    return typeof v === "string" ? v : "";
  });
}

export { isRelationship };

export function findRoot(start: string): string | null {
  let d = resolve(start);
  for (;;) {
    if (existsSync(join(d, MANIFEST))) return d;
    const parent = dirname(d);
    if (parent === d) return null;
    d = parent;
  }
}

function readJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
}

export class Ontology {
  /** @internal */
  readonly root: string;
  manifest: Manifest;
  // Changed only through addNode/addEdge/remove*, which keep the indexes current.
  private _nodes: OkbNode[];
  private _edges: GraphEdge[];
  private byId = new Map<string, OkbNode>();
  /** Relationship values and the edges that store them (see relationships.ts). */
  readonly rel = new Relationships(this);
  private outIdx = new Map<string, GraphEdge[]>();
  private incIdx = new Map<string, GraphEdge[]>();
  /**
   * Name index: `naming.key()` of each name-like field (see lookupNames) -> the nodes with that key, in node order.
   * `find()` reads it instead of scanning every node. Kept current by reindex (load, removal), addNode and touch
   * (every op that changes a node's name calls touch, see `rename`).
   */
  private nameIdx = new Map<string, OkbNode[]>();
  /** The keys each node is indexed under, and its position in node order (buckets are kept sorted by it). */
  private nameKeys = new Map<OkbNode, { keys: string[]; seq: number }>();
  private nextSeq = 0;

  constructor(root: string, manifest: Manifest, nodes: readonly OkbNode[], edges: readonly GraphEdge[]) {
    this.root = root;
    this.manifest = manifest;
    this._nodes = [...nodes];
    this._edges = [...edges];
    this.reindex();
  }

  get nodes(): readonly OkbNode[] {
    return this._nodes;
  }

  get edges(): readonly GraphEdge[] {
    return this._edges;
  }

  static load(start: string): Ontology {
    const root = Ontology.rootOf(start);
    // A command that is saving writes several files: don't read in the middle. If one took the lock while
    // this was reading, the files may be a mix of old and new, so read again.
    for (let attempt = 0; ; attempt++) {
      waitUnlocked(root);
      // A marker means a save started and may not have finished. Taking the lock waits out a save still running (it
      // removes the marker before it lets go) and, if the saver is gone, finishes the save under the lock.
      if (saveInterrupted(root)) {
        Ontology.recover(root);
        continue;
      }
      const ont = Ontology.read(root);
      if (saveInterrupted(root)) continue; // a save began while we read
      if (attempt >= 3 || !isLocked(root)) return ont;
    }
  }

  private static recover(root: string): void {
    let release: () => void;
    try {
      release = acquireLock(root);
    } catch (e) {
      if (e instanceof OkbError) throw e;
      throw new OkbError(`The last save of ${root} was interrupted and okb can't finish it: ${(e as Error).message}. Run any okb command that changes this folder where you can write to it.`);
    }
    try {
      finishSave(root);
    } finally {
      release();
    }
  }

  /**
   * Load, change and save one folder with its lock held, so a second command running at the same time
   * waits instead of overwriting this one's work. `fn` may be async; it should call `save()` itself.
   * @internal
   */
  static edit<T>(start: string, fn: (ont: Ontology) => T): T {
    const root = Ontology.rootOf(start);
    const release = acquireLock(root);
    let result: T;
    try {
      finishSave(root); // the lock is ours, so a marker is a save that was interrupted
      result = fn(Ontology.read(root));
    } catch (e) {
      release();
      throw e;
    }
    if (result instanceof Promise) return result.finally(release) as T;
    release();
    return result;
  }

  private static rootOf(start: string): string {
    const root = findRoot(start);
    if (!root) {
      throw new OkbError(
        `No ontology found in ${resolve(start)} or its parents. Create one with: okb init <folder> --name "My Ontology"`,
      );
    }
    return root;
  }

  private static read(root: string): Ontology {
    // Trusted as typed; struct-well-formed reports what a hand edit got wrong.
    const { nodes, edges } = readGraph(root);
    const ont = new Ontology(root, readJson<Manifest>(join(root, MANIFEST), { format: FORMAT, currentStep: 1 }), nodes, edges);
    if (ont.manifest.format === "okb-lpg/1") ont.migrateFromV1();
    // okb-lpg/2 -> /3 changes how new ids are made, not any existing id, so only the version moves.
    if (ont.manifest.format === "okb-lpg/2") ont.manifest.format = FORMAT;
    return ont;
  }

  /** okb-lpg/1 stored relationship values as HAS_VALUE edges with a `slot` property. */
  /** @internal */
  migrateFromV1(): void {
    for (const s of this.ofType("Slot")) {
      if (s.valueType === "Instance" && !s.relType) s.relType = naming.relType(s.name);
    }
    this.reindex();
    const old = this.edges.filter((e) => e.type === "HAS_VALUE");
    this._edges = this._edges.filter((e) => e.type !== "HAS_VALUE");
    this.reindex();
    for (const e of old) if (typeof e.slot === "string") this.rel.link(e.from, e.slot, e.to);
    this.manifest.format = FORMAT;
  }

  static fromData(nodes: readonly OkbNode[], edges: readonly GraphEdge[], manifest?: Partial<Manifest>): Ontology {
    return new Ontology(".", { format: FORMAT, currentStep: 8, ...manifest }, nodes, edges);
  }

  /** @internal */
  save(): void {
    writeGraph(this.root, this.manifest, this.nodes, this.edges);
  }

  // addNode/addEdge update the indexes in place; everything else that changes
  // nodes or edges (load, removal, retyping edges) calls reindex().

  /** Rebuild every index from scratch. The first node with a given id wins. */
  /** @internal */
  reindex(): void {
    this.byId = new Map();
    for (const n of this.nodes) if (!this.byId.has(n.id)) this.byId.set(n.id, n);
    this.outIdx = new Map();
    this.incIdx = new Map();
    for (const e of this.edges) this.indexEdge(e);
    this.nameIdx = new Map();
    this.nameKeys = new Map();
    this.nextSeq = 0;
    for (const n of this.nodes) this.indexName(n);
  }

  /** Index a node under the keys of its current names, as the last in node order. */
  private indexName(n: OkbNode): void {
    const keys = [...new Set(lookupNames(n).map(naming.key).filter(Boolean))];
    this.nameKeys.set(n, { keys, seq: this.nextSeq++ });
    for (const k of keys) {
      const bucket = this.nameIdx.get(k);
      if (bucket) bucket.push(n);
      else this.nameIdx.set(k, [n]);
    }
  }

  /** A node's name changed in place: move it to the keys of its new names, keeping buckets in node order. */
  private reindexName(n: OkbNode): void {
    const entry = this.nameKeys.get(n);
    if (!entry) return; // not (or no longer) one of this ontology's nodes
    const keys = [...new Set(lookupNames(n).map(naming.key).filter(Boolean))];
    for (const k of entry.keys) {
      if (keys.includes(k)) continue;
      const bucket = this.nameIdx.get(k);
      const at = bucket?.indexOf(n) ?? -1;
      if (bucket && at >= 0) bucket.splice(at, 1);
      if (bucket && !bucket.length) this.nameIdx.delete(k);
    }
    for (const k of keys) {
      if (entry.keys.includes(k)) continue;
      const bucket = this.nameIdx.get(k);
      if (!bucket) this.nameIdx.set(k, [n]);
      else {
        bucket.push(n);
        bucket.sort((a, b) => (this.nameKeys.get(a)?.seq ?? 0) - (this.nameKeys.get(b)?.seq ?? 0));
      }
    }
    entry.keys = keys;
  }

  /** The nodes (in node order) any of whose names has this key. */
  private byKey(k: string): readonly OkbNode[] {
    return k ? this.nameIdx.get(k) ?? [] : [];
  }

  private indexEdge(e: GraphEdge): void {
    const ko = `${e.from}\u0000${e.type}`;
    const ki = `${e.to}\u0000${e.type}`;
    let out = this.outIdx.get(ko);
    if (!out) this.outIdx.set(ko, (out = []));
    out.push(e);
    let inc = this.incIdx.get(ki);
    if (!inc) this.incIdx.set(ki, (inc = []));
    inc.push(e);
  }

  /** The Ontology node (scope, conventions). A stand-in if the file lacks one; struct-well-formed reports that. */
  get meta(): OntologyNode {
    const n = this.byId.get("ontology");
    return n?.type === "Ontology"
      ? n
      : { type: "Ontology", id: "ontology", name: "", domain: "", purpose: "", users: [], maintainers: [], outOfScope: [], kind: "application", reuseReviewed: false };
  }

  /** @internal */
  get conventions(): Conventions | undefined {
    return this.meta.conventions;
  }

  /** @internal */
  get step(): number {
    return Number(this.manifest.currentStep ?? 1);
  }

  get(id: string): OkbNode | undefined {
    return this.byId.get(id);
  }

  /**
   * The node with this id, which the caller knows exists (an edge end, a stored
   * slot id). Throws a readable OkbError rather than crashing on a hand-edited
   * file where it doesn't.
   */
  require(id: string): OkbNode;
  require<T extends NodeType>(id: string, type: T): NodeOf<T>;
  require(id: string, type?: NodeType): OkbNode {
    const n = this.byId.get(id);
    if (!n) throw new OkbError(`'${id}' is referenced but doesn't exist. Was a file edited by hand? okb validate shows what's broken.`);
    if (type && n.type !== type) throw new OkbError(`'${id}' is ${n.type === "Instance" ? "an" : "a"} ${n.type}, not a ${type}.`);
    return n;
  }

  ofType<T extends NodeType>(type: T): NodeOf<T>[] {
    return this.nodes.filter((n): n is NodeOf<T> => n.type === type);
  }

  outEdges(id: string, type: string): GraphEdge[] {
    return this.outIdx.get(`${id}\u0000${type}`) ?? [];
  }

  inEdges(id: string, type: string): GraphEdge[] {
    return this.incIdx.get(`${id}\u0000${type}`) ?? [];
  }

  targets(id: string, type: string): string[] {
    return this.outEdges(id, type).map((e) => e.to);
  }

  sources(id: string, type: string): string[] {
    return this.inEdges(id, type).map((e) => e.from);
  }

  edgesOf(type: string): GraphEdge[] {
    return this.edges.filter((e) => e.type === type);
  }

  label(id: string): string {
    const n = this.byId.get(id);
    return n ? nodeLabel(n) : id;
  }

  /** Find a node by id, or by name/text (case- and delimiter-insensitive) among `types`. */
  find<T extends NodeType>(ref: string, types: T | readonly T[]): NodeOf<T>;
  find(ref: string, types?: NodeType | readonly NodeType[]): OkbNode;
  find<T extends NodeType>(ref: string, types: T | readonly T[] | undefined, required: false): NodeOf<T> | undefined;
  find(ref: string, types?: NodeType | readonly NodeType[], required = true): OkbNode | undefined {
    let ts: readonly NodeType[] | undefined = typeof types === "string" ? [types] : types;
    const prefixed = ref.match(/^(class|slot|instance|term|cq|question|decision):(.+)$/i);
    if (prefixed) {
      ts = [REF_PREFIX[prefixed[1].toLowerCase()]];
      ref = prefixed[2].trim();
    }
    const ok = (n: OkbNode) => !ts || ts.includes(n.type);
    const direct = this.byId.get(ref);
    if (direct && ok(direct)) return direct;
    const k = naming.key(ref);
    let hits = this.byKey(k).filter(ok);
    if (hits.length === 0 && /^\d+$/.test(ref) && ts) {
      // A bare number is a position in `okb cq list` / `okb decision list` (display order; ids carry no number),
      // or, for ids made before okb-lpg/3, the number inside `cq.3` / `d.3`.
      for (const [t, p] of [["CompetencyQuestion", "cq"], ["DesignDecision", "d"]] as const) {
        if (!ts.includes(t)) continue;
        const legacy = this.byId.get(`${p}.${ref}`);
        const nth = this.numbered(t)[Number(ref) - 1];
        hits = hits.concat(legacy?.type === t ? [legacy] : nth ? [nth] : []);
      }
    }
    if (hits.length > 1 && !ts) {
      // Untyped lookups prefer the modeling elements over brainstorm terms, questions, etc.
      for (const pref of ["Class", "Slot", "Instance"]) {
        const h = hits.filter((n) => n.type === pref);
        if (h.length === 1) return h[0];
        if (h.length > 1) break;
      }
    }
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      const hint = hits.map((h) => `${h.type.toLowerCase()}:${nameOrText(h) ?? h.id}`).join("  or  ");
      throw new OkbError(`'${ref}' matches more than one thing (${hits.map((h) => `${h.type} ${nameOrText(h)}`).join(", ")}). Say which one: ${hint}`);
    }
    if (!required) return undefined;
    const what = ts ? ts.join(" or ") : "node";
    if (ts) {
      const wanted = ts;
      const other = this.byKey(k).find((n) => !wanted.includes(n.type) && lookupNames(n).slice(0, 2).some((x) => naming.key(x) === k));
      if (other) {
        const extra = other.type === "Instance" && ts.includes("Class")
          ? " Instances can't have subclasses or be used as a class (rule inst-are-leaves); if you need that, make it a class."
          : "";
        throw new OkbError(`'${ref}' is ${naming.an(other.type)}, not ${naming.an(what)}.${extra}`);
      }
    }
    const sugg = this.suggest(ref, ts);
    throw new OkbError(`No ${what} named '${ref}'.${sugg.length ? ` Did you mean: ${sugg.join(", ")}?` : ""}`);
  }

  /** @internal */
  suggest(ref: string, types?: readonly NodeType[], limit = 3): string[] {
    const k = naming.key(ref);
    const scored = this.nodes
      .flatMap((n) => ("name" in n && n.name && (!types || types.includes(n.type)) ? [n.name] : []))
      .map((name) => ({ name, d: editDistance(k, naming.key(name)) }))
      .filter((x) => x.d <= Math.max(2, Math.floor(k.length / 3)))
      .sort((a, b) => a.d - b.d);
    return scored.slice(0, limit).map((x) => x.name);
  }

  /** @internal */
  newId(type: NodeType, name?: string): string {
    const prefix = ID_PREFIX[type] ?? type.toLowerCase();
    const slug = naming.slug(name ?? type);
    // Where two branches could each create a different node with the same id, the id carries a
    // tag. Elsewhere a slug id is the first free one, and a clash with an existing id gets a tag too.
    const base = type === "CompetencyQuestion" || type === "DesignDecision" ? prefix : `${prefix}.${slug}`;
    const plain = TAGGED_TYPES.has(type) ? undefined : base;
    if (plain && !this.byId.has(plain)) return plain;
    for (let attempt = 0; ; attempt++) {
      const tag = idTag(type, name, attempt);
      const id = type === "CompetencyQuestion" || type === "DesignDecision" ? `${base}.${tag}` : `${base}-${tag}`;
      if (!this.byId.has(id)) return id;
    }
  }

  /**
   * Competency questions or design decisions in display order, the order their numbers follow:
   * oldest first by `createdAt`, nodes with no `createdAt` (made before timestamps) before those that
   * have one, in id order with numbers compared as numbers (`cq.2` before `cq.10`), and ties by id.
   * File order is sorted by id and says nothing about age.
   * @internal
   */
  numbered(type: NodeType): OkbNode[] {
    return this.nodes.filter((n) => n.type === type).sort((a, b) => {
      const ca = a.createdAt ?? "";
      const cb = b.createdAt ?? "";
      return (ca < cb ? -1 : ca > cb ? 1 : 0) || compareNatural(a.id, b.id);
    });
  }

  /**
   * The number a person types for a competency question or design decision (`okb cq link 2 ...`):
   * its position in display order (see `numbered`), counting from 1. Ids carry no number.
   * @internal
   */
  displayNumber(n: OkbNode): number {
    return this.numbered(n.type).indexOf(n) + 1;
  }

  private opTime: string | null = null;

  /**
   * Run one command with a single clock read: every stamp it writes (createdAt, updatedAt) is
   * the same value, so a command that creates a node and edits it afterwards leaves the two
   * equal. The CLI wraps each command in this; nesting reuses the outer read. A library caller
   * that calls ops directly without it still gets a fresh read per addNode/touch, which is fine.
   * An async `fn` keeps the read until its promise settles.
   * @internal
   */
  tick<T>(fn: () => T): T {
    if (this.opTime !== null) return fn();
    this.opTime = timestamp();
    let result: T;
    try {
      result = fn();
    } catch (e) {
      this.opTime = null;
      throw e;
    }
    if (result instanceof Promise) return result.finally(() => (this.opTime = null)) as T;
    this.opTime = null;
    return result;
  }

  /**
   * Record that something stored ON the node changed (its own fields, property values or
   * facets). Every op that changes a node's content calls this; ops that only add or remove
   * edges don't.
   * @internal
   */
  touch(node: OkbNode): void {
    // Never before createdAt: a question or decision added in the same second as another was stamped a second later.
    const now = this.opTime ?? timestamp();
    node.updatedAt = node.createdAt && node.createdAt > now ? node.createdAt : now;
    this.reindexName(node);
  }

  /** @internal */
  addNode<T extends OkbNode>(node: T): T {
    if (this.byId.has(node.id)) throw new OkbError(`A node with id ${node.id} already exists.`);
    let now = this.opTime ?? timestamp();
    if (node.type === "CompetencyQuestion" || node.type === "DesignDecision") {
      // These are numbered by age (see `numbered`), and stamps have one-second resolution: a new one
      // always sorts after the existing ones, even when two are added in the same second.
      const newest = this.nodes.reduce((m, n) => (n.type === node.type && n.createdAt && n.createdAt > m ? n.createdAt : m), "");
      if (newest >= now) now = new Date(Date.parse(newest) + 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    }
    node.createdAt = now;
    node.updatedAt = now;
    this._nodes.push(node);
    this.byId.set(node.id, node);
    this.indexName(node);
    return node;
  }

  /** @internal */
  addEdge(from: string, type: string, to: string, props: Record<string, unknown> = {}): GraphEdge {
    const existing = this.outEdges(from, type).find(
      (e) => e.to === to && Object.entries(props).every(([k, v]) => e[k] === v),
    );
    if (existing) return existing;
    const e: GraphEdge = { from, type, to, ...props };
    this._edges.push(e);
    this.indexEdge(e);
    return e;
  }

  /** @internal */
  removeEdges(pred: (e: GraphEdge) => boolean): number {
    const before = this.edges.length;
    this._edges = this._edges.filter((e) => !pred(e));
    this.reindex();
    return before - this.edges.length;
  }

  /** Change every edge of one type to another (a relationship's edge type was renamed). */
  /** @internal */
  retypeEdges(from: string, to: string): void {
    for (const e of this._edges) if (e.type === from) e.type = to;
    this.reindex();
  }

  /** Remove a node, every edge touching it, and every value stored under its id. For a relationship slot, call rel.drop() first. */
  /** @internal */
  removeNode(id: string): void {
    this._nodes = this._nodes.filter((x) => x.id !== id);
    this._edges = this._edges.filter((e) => e.from !== id && e.to !== id);
    // Values and facets stored under the removed id are content of the nodes that hold them.
    const drop = (x: OkbNode, map: Record<string, unknown> | undefined): void => {
      if (map && id in map) {
        delete map[id];
        this.touch(x);
      }
    };
    for (const x of this.nodes) {
      if (x.type === "Instance" || x.type === "Rule") drop(x, x.values);
      else if (x.type === "Class") {
        drop(x, x.fixedValues);
        drop(x, x.defaults);
        drop(x, x.facetOverrides);
      }
    }
    this.reindex();
  }

  parents(id: string): string[] {
    return this.targets(id, "IS_A");
  }

  children(id: string): string[] {
    return this.sources(id, "IS_A");
  }

  /** All classes above id (not including id). Cycle-safe. */
  ancestors(id: string): Set<string> {
    return this.walk(id, (x) => this.parents(x));
  }

  descendants(id: string): Set<string> {
    return this.walk(id, (x) => this.children(x));
  }

  /**
   * Everything reachable with `next`, breadth-first, so nearer classes come before farther ones. Each
   * class's own parents (or children) are visited in id order. The order is deterministic, so it is the same
   * in memory and after a save and reload, but it is not sorted by id across all the classes at one distance:
   * for a class whose parents are `b` and `c`, where `b` has the parent `z` and `c` has the parent `a`,
   * the walk gives `b, c, z, a`. Cycle-safe.
   */
  private walk(id: string, next: (x: string) => string[]): Set<string> {
    const seen = new Set<string>();
    const queue = [id];
    for (let i = 0; i < queue.length; i++) {
      for (const c of [...next(queue[i])].sort(compareNatural)) {
        if (seen.has(c) || c === id) continue;
        seen.add(c);
        queue.push(c);
      }
    }
    return seen;
  }

  /**
   * id plus all its ancestors.
   * @internal
   */
  up(id: string): Set<string> {
    return new Set([id, ...this.ancestors(id)]);
  }

  /**
   * a is b, or a (transitively) IS_A b.
   * @internal
   */
  isSub(a: string, b: string): boolean {
    return a === b || this.ancestors(a).has(b);
  }

  /**
   * a and b can never share members: a declared DISJOINT_WITH pair covers them (directly or via ancestors).
   * @internal
   */
  disjointImplied(a: string, b: string): boolean {
    const ua = this.up(a);
    const ub = this.up(b);
    return this.edgesOf("DISJOINT_WITH").some((e) => (ua.has(e.from) && ub.has(e.to)) || (ua.has(e.to) && ub.has(e.from)));
  }

  roots(): string[] {
    return this.ofType("Class").filter((c) => this.parents(c.id).length === 0).map((c) => c.id);
  }

  /** Every class an instance belongs to, including inherited ones. */
  instanceClasses(id: string): Set<string> {
    const out = new Set<string>();
    for (const c of this.targets(id, "INSTANCE_OF")) for (const x of this.up(c)) out.add(x);
    return out;
  }

  /**
   * Classes a node belongs to for slot purposes: an instance's classes, or a class and its ancestors.
   * @internal
   */
  classContext(id: string): string[] {
    const n = this.byId.get(id);
    if (n?.type === "Rule") return [];
    return [...(n?.type === "Instance" ? this.instanceClasses(id) : this.up(id))];
  }

  /**
   * Whether following `type` edges from `from` ever reaches `to`.
   * @internal
   */
  reaches(from: string, to: string, type: string): boolean {
    const seen = new Set<string>();
    const stack = [from];
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...this.targets(id, type));
    }
    return false;
  }

  ownSlots(id: string): string[] {
    return this.targets(id, "HAS_SLOT");
  }

  /** @internal */
  slotsOfClasses(classes: Iterable<string>): string[] {
    const out: string[] = [];
    for (const c of classes) for (const s of this.ownSlots(c)) if (!out.includes(s)) out.push(s);
    return out;
  }

  /** Own + inherited slots of a class, all slots of an instance, or the slots declared to apply to Rules. */
  applicableSlots(id: string): string[] {
    const n = this.byId.get(id);
    if (n?.type === "Instance") return this.slotsOfClasses(this.instanceClasses(id));
    if (n?.type === "Rule") return this.ofType("Slot").filter((s) => s.appliesToRules).map((s) => s.id);
    return this.slotsOfClasses([id, ...this.ancestors(id)]);
  }

  domain(slotId: string): string[] {
    return this.sources(slotId, "HAS_SLOT");
  }

  /**
   * Whether a slot belongs to anything: a class, or every Rule.
   * @internal
   */
  isAttached(slotId: string): boolean {
    const s = this.byId.get(slotId);
    return this.domain(slotId).length > 0 || (s?.type === "Slot" && s.appliesToRules === true);
  }

  range(slotId: string): string[] {
    return this.targets(slotId, "RANGE");
  }

  inverses(slotId: string): string[] {
    return [...this.targets(slotId, "INVERSE_OF"), ...this.sources(slotId, "INVERSE_OF")];
  }

  /** Slot facets with overrides from any of `classes` applied (most restrictive wins). */
  effectiveFacets(slotId: string, classes: Iterable<string>): Facets {
    // A HAS_SLOT edge to something that isn't a slot (a hand edit) gets no facets; struct-well-formed reports it.
    const n = this.byId.get(slotId);
    const s: Partial<SlotNode> = n?.type === "Slot" ? n : {};
    const single = s.cardinality === "single";
    let max: number | null = s.maxCardinality ?? (single ? 1 : null);
    if (single && max !== null) max = Math.min(max, 1);
    const f: Facets = {
      valueType: s.valueType,
      allowedValues: Array.isArray(s.allowedValues) ? [...s.allowedValues] : null,
      min: s.minCardinality ?? 0,
      max,
      range: this.range(slotId),
      overriddenBy: [],
    };
    for (const c of classes) {
      const cn = this.byId.get(c);
      const ov = cn?.type === "Class" ? cn.facetOverrides?.[slotId] : undefined;
      if (!ov) continue;
      f.overriddenBy.push(c);
      const allowed = ov.allowedValues;
      if (Array.isArray(allowed)) {
        const base = f.allowedValues ?? allowed;
        f.allowedValues = base.filter((v) => allowed.includes(v));
      }
      if (typeof ov.minCardinality === "number") f.min = Math.max(f.min, ov.minCardinality);
      if (typeof ov.maxCardinality === "number") f.max = f.max === null ? ov.maxCardinality : Math.min(f.max, ov.maxCardinality);
      if (Array.isArray(ov.range) && ov.range.length) f.range = [...ov.range];
    }
    return f;
  }

  /** Values a node states for a slot: literals (values / fixedValues) plus relationship targets. */
  statedValues(id: string, slotId: string): unknown[] {
    const n = this.byId.get(id);
    if (!n) return [];
    const out: unknown[] = [];
    const lit = literalValue(n, slotId);
    if (lit !== undefined) out.push(...(Array.isArray(lit) ? lit : [lit]));
    out.push(...this.rel.values(id, slotId));
    return out;
  }

  /**
   * The fixed (class-level) values for a slot inherited from any of `classes`, with the class that set them.
   * @internal
   */
  inheritedFixed(slotId: string, classes: Iterable<string>, exclude?: string): { cls: string; values: unknown[] } | null {
    for (const c of classes) {
      if (c === exclude) continue;
      const vals = this.statedValues(c, slotId);
      if (vals.length) return { cls: c, values: vals };
    }
    return null;
  }
}

/** A node's own literal value for a slot: an instance's value, or a class's fixed value. */
export function literalValue(n: OkbNode, slotId: string): StoredValue | undefined {
  if (n.type === "Instance" || n.type === "Rule") return n.values?.[slotId];
  if (n.type === "Class") return n.fixedValues?.[slotId];
  return undefined;
}

/** Where a node keeps its own literal values: instances and rules in `values`, classes in `fixedValues`. */
export function literalValues(n: InstanceNode | ClassNode | RuleNode): Record<string, StoredValue> {
  return n.type === "Class" ? (n.fixedValues ??= {}) : (n.values ??= {});
}

/** A node's name, or a question's/term's text (undefined for anything else). */
export function nameOrText(n: OkbNode): string | undefined {
  return "name" in n ? n.name : "text" in n ? n.text : undefined;
}

export { edgeProps };

export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}
