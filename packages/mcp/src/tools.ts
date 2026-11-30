import {
  queryFind, queryTraverse,
  type Ontology, type OkbNode,
} from "@ontology-kit/reader";
import { OkbMcpError } from "./errors.ts";
import { isVerified } from "./serving.ts";
import {
  ancestors, asStrings, bag, byName, children, citationsFor, classesOf, descendants, describeRule, displayName, instancesOf,
  parents, propertyValues, relationshipSlots, showValues, relationshipsOf, relNames, resolve, resolveRelationship, rulesGoverning, slotsOf, squash,
  type Citation, type RelationshipEnd,
} from "./graph.ts";

/**
 * The tools, as plain functions from (ontology, arguments) to text. Output is written for a model
 * reader: names rather than ids, one fact per line, and every rule followed by the evidence behind it.
 *
 * `find`, `get` and `traverse` read through the reader's query layer (`queryFind`, `queryGet`,
 * `queryTraverse`, `querySlots`) and format what it returns. What stays here is the part the layer
 * leaves out on purpose: forgiving name lookup, free-text search and ranking, the `allows` filter,
 * evidence modes and the text itself.
 *
 * `Evidence` controls what the reader sees of the evidence behind a rule. The ontology always stores
 * the quote and its location; this only decides what's shown:
 *   full     the verbatim quote and where it came from
 *   locator  where it came from (document, heading, line, link), without the text
 *   none     neither
 * In the quote-free modes quote text is also left out of search, so a query can't find a rule through
 * a sentence the reader never sees.
 */
export type Evidence = "full" | "locator" | "none";
export const EVIDENCE_MODES: readonly Evidence[] = ["full", "locator", "none"];

const DEFAULT_LIMIT = 25;
const STOPWORDS = new Set([
  "the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are", "be", "should", "can", "do", "does",
  "how", "what", "when", "which", "with", "use", "used", "i", "my", "it", "that", "this", "as", "at", "by", "from",
]);

// Shared rendering ------------------------------------------------------

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function show(value: unknown): string {
  if (Array.isArray(value)) return value.map(show).join(", ");
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** "Button › Accessibility, line 16, https://…": a place in a source document. */
function whereIs(c: Citation): string {
  const place = [c.source, c.locator.replace(/^.*?\s>\s/, "") || undefined].filter(Boolean).join(" › ");
  return `${place}${c.lines ? `, line ${c.lines}` : ""}${c.link ? `, ${c.link}` : ""}`;
}

/** The place without its link, for lists where a URL on every line would dwarf the content. */
function whereCompact(c: Citation): string {
  const place = [c.source, c.locator.replace(/^.*?\s>\s/, "") || undefined].filter(Boolean).join(" › ");
  return `${place}${c.lines ? `, line ${c.lines}` : ""}`;
}

/** Lowercase words with a trailing plural s folded away, so "Action Bars" and "Action Bar" match. */
function wordSet(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return new Set(words.map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)));
}

/** True when the quote says (almost) nothing the rule's statement doesn't already say. */
function addsNothing(statement: string, quote: string): boolean {
  const a = wordSet(statement);
  const b = wordSet(quote);
  if (a.size === 0 || b.size === 0) return false;
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared / (a.size + b.size - shared) >= 0.8;
}

interface EvidenceOptions {
  /** Leave out links, and the quote when it adds nothing to the rule's statement. */
  compact?: boolean;
  statement?: string;
}

/** One citation as the reader should see it, or undefined when this mode shows none. */
function evidenceLine(c: Citation, evidence: Evidence, { compact = false, statement }: EvidenceOptions = {}): string | undefined {
  if (evidence === "none") return undefined;
  const place = compact ? whereCompact(c) : whereIs(c);
  const quoteHelps = evidence === "full" && !(compact && statement !== undefined && addsNothing(statement, c.quote));
  return quoteHelps ? `“${c.quote}” (${place})` : `source: ${place}`;
}

function ruleLines(
  ont: Ontology,
  rule: OkbNode,
  evidence: Evidence,
  indent = "",
  { governs = false, compact = false }: { governs?: boolean; compact?: boolean } = {},
): string[] {
  const r = describeRule(ont, rule);
  const head = `${indent}[${r.modality}] ${r.statement}${r.caveat ? ` (${r.caveat})` : ""}`;
  const lines = [head];
  if (governs) {
    const names = ont.targets(rule.id, "GOVERNS").map((id) => ont.get(id)).flatMap((n) => (n && bag(n).name ? [String(bag(n).name)] : []));
    if (names.length) lines.push(`${indent}  governs: ${names.join(", ")}`);
  }
  for (const c of r.citations) {
    const line = evidenceLine(c, evidence, { compact, statement: r.statement });
    if (line) lines.push(`${indent}  ${line}`);
  }
  // A rule's id is only for looking it up; the compact form is for lists, where it would be noise.
  if (!compact) lines.push(`${indent}  id: ${r.id}`);
  return lines;
}

/** A relationship as a short statement: "RadioGroup preferredOver SegmentedControl {condition: ...}". */
function relationshipLine(self: OkbNode, r: RelationshipEnd): string {
  const props = Object.entries(r.props).filter(([k]) => k !== "rule" && k !== "inheritedFrom");
  const rule = typeof r.props.rule === "string" ? r.props.rule : undefined;
  const extra = props.length ? ` {${props.map(([k, v]) => `${k}: ${show(v)}`).join("; ")}}` : "";
  const tail = `${extra}${rule ? ` [rule: ${rule}]` : ""}${r.props.inheritedFrom ? ` (inherited from ${r.props.inheritedFrom})` : ""}`;
  const me = displayName(self);
  const other = displayName(r.other);
  if (r.direction === "out") return `${me} ${r.relName} ${other}${tail}`;
  if (r.hasInverse) return `${me} ${r.label} ${other}${tail}`;
  return `${other} ${r.relName} ${me}${tail}`;
}

function kindOf(n: OkbNode): string {
  return n.type === "SourceLocation" ? "passage" : n.type.toLowerCase();
}

const names = (nodes: OkbNode[]) => nodes.map(displayName);
const sourcesOfSlot = (ont: Ontology, slotId: string) => ont.domain(slotId).flatMap((id) => (ont.get(id) ? [displayName(ont.get(id)!)] : []));
const rangeOfSlot = (ont: Ontology, slotId: string) => ont.range(slotId).flatMap((id) => (ont.get(id) ? [displayName(ont.get(id)!)] : []));

// describe_ontology ------------------------------------------------------

export function describeOntology(ont: Ontology, evidence: Evidence = "full", maxLines = 150): string {
  const meta = ont.meta;
  const classes = ont.ofType("Class");
  const rules = ont.ofType("Rule");
  const out: string[] = [];
  out.push(`${meta.name || "Ontology"}${meta.domain ? ` — ${meta.domain}` : ""}`);
  if (meta.purpose) out.push(`Purpose: ${meta.purpose}`);
  const outOfScope = asStrings(meta.outOfScope);
  if (outOfScope.length) out.push(`Out of scope: ${outOfScope.join("; ")}`);
  out.push(
    `${classes.length} classes, ${ont.ofType("Instance").length} instances, ${rules.length} rules, ${ont.ofType("Source").length} source documents.`,
    "",
  );

  const roots = classes.filter((c) => ont.parents(c.id).length === 0).sort(byName);
  const tree: string[] = [];
  const walk = (c: OkbNode, depth: number, seen: Set<string>) => {
    const direct = instancesOf(ont, c.id, { direct: true }).length;
    const b = bag(c);
    const tags = [b.abstract ? "abstract" : "", direct ? `${direct} instance${direct === 1 ? "" : "s"}` : ""].filter(Boolean);
    tree.push(`${"  ".repeat(depth)}${b.name}${tags.length ? ` (${tags.join(", ")})` : ""}${b.description ? ` — ${clip(String(b.description), 80)}` : ""}`);
    if (seen.has(c.id)) return;
    seen.add(c.id);
    for (const child of children(ont, c.id)) walk(child, depth + 1, seen);
  };
  for (const r of roots) walk(r, 0, new Set());
  out.push("Classes:");
  out.push(...(tree.length > maxLines ? [...tree.slice(0, maxLines), `… ${tree.length - maxLines} more; use find to explore.`] : tree), "");

  const slots = ont.ofType("Slot").sort(byName);
  const props = slots.filter((s) => s.valueType !== "Instance");
  if (props.length) {
    out.push("Properties:");
    for (const s of props) {
      const on = sourcesOfSlot(ont, s.id).join(", ");
      const values = asStrings(s.allowedValues);
      out.push(`  ${s.name}${values.length ? ` (${values.join(" | ")})` : s.valueType ? ` (${s.valueType})` : ""}${on ? ` on ${on}` : ""}`);
    }
    out.push("");
  }
  const rels = relationshipSlots(ont);
  if (rels.length) {
    const rn = relNames(ont);
    out.push("Relationships:");
    for (const s of rels) {
      const from = sourcesOfSlot(ont, s.id).join(", ");
      const to = rangeOfSlot(ont, s.id).join(", ");
      const edgeProps = ont.rel.edgeProperties(s.id).map((p) => p.name).filter(Boolean);
      const inverse = rn.inverseLabel(String(s.relType));
      out.push(
        `  ${s.name}: ${from || "?"} → ${to || "?"}` +
          `${edgeProps.length ? `; edge properties: ${edgeProps.join(", ")}` : ""}` +
          `${inverse.endsWith("(incoming)") ? "" : `; read backwards as ${inverse}`}`,
      );
    }
    out.push("");
  }
  const byModality = new Map<string, number>();
  for (const r of rules) byModality.set(String(r.modality), (byModality.get(String(r.modality)) ?? 0) + 1);
  // What the rules served are, not what a default would make them: with --include-unverified some haven't been verified.
  const verified = rules.filter(isVerified).length;
  const provenance = {
    full: "Each cites a verbatim quote from a source document.",
    locator: "Each cites its location in a source document.",
    none: verified === rules.length
      ? "Each was verified against its source document."
      : `${verified} of ${rules.length} rules were verified against their source document; the other ${rules.length - verified} haven't been.`,
  }[evidence];
  if (byModality.size) out.push(`Rules: ${[...byModality].map(([m, n]) => `${m} ${n}`).join(", ")}. ${provenance}`);
  out.push("Tools: find (search/filter), get (everything about one thing), traverse (follow relationships), list_rules.");
  return out.join("\n");
}

// find ------------------------------------------------------------------

export interface FindArgs {
  query?: string | undefined;
  type?: "class" | "instance" | "slot" | "rule" | "source" | undefined;
  class?: string | undefined;
  where?: Record<string, string | number | boolean> | undefined;
  allows?: Record<string, string | number | boolean> | undefined;
  limit?: number | undefined;
}

function tokens(query: string): string[] {
  return query.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

function searchText(ont: Ontology, n: OkbNode, evidence: Evidence, showPaths: boolean): { name: string; own: string; cited: string } {
  const b = bag(n);
  // A rule's name is a clipped sentence, so it counts as its own text, not as a name worth ranking on.
  const name = n.type === "Rule" ? "" : [displayName(n), ...asStrings(b.synonyms)].filter(Boolean).join(" ").toLowerCase();
  const own = [String(b.description ?? ""), String(b.statement ?? ""), n.type === "Rule" ? String(b.name ?? "") : "", showPaths && n.type === "Source" ? String(b.localPath ?? "") : ""]
    .join(" ").toLowerCase();
  // Quote text is only searchable when the reader can see quotes.
  const cited = evidence === "full" ? citationsFor(ont, n.id).map((c) => c.quote).join(" ").toLowerCase() : "";
  return { name, own, cited };
}

type Wanted = string | number | boolean;

/** The slot a filter key names, matched like a name on the command line but also ignoring punctuation. */
function slotFor(ont: Ontology, key: string): OkbNode | undefined {
  return ont.ofType("Slot").find((s) => squash(s.name) === squash(key));
}

/**
 * Does the node have `key` = `wanted`? The values come from the query layer: the node's own, what a class
 * fixes for it, or a relationship's targets. `"*"` means "has any value". The comparison ignores case and
 * punctuation, which the layer's exact matching doesn't.
 */
function hasValue(ont: Ontology, node: OkbNode, slot: OkbNode, wanted: Wanted): boolean {
  const have = queryTraverse(ont, { from: node.id, slot: slot.id });
  if (wanted === "*") return have.length > 0;
  return have.some((h) => sameValue(slot, bag(slot).valueType === "Instance" ? h.name : h.value, wanted));
}

const NUMERIC_TYPES = new Set(["Integer", "Float", "Number"]);

/** Equal values: numbers by value for a numeric slot (so -1 isn't 1 and 1.5 isn't 15), anything else ignoring case and punctuation. */
function sameValue(slot: OkbNode, have: unknown, wanted: Wanted): boolean {
  if (NUMERIC_TYPES.has(String(bag(slot).valueType)) && String(have).trim() !== "" && String(wanted).trim() !== "") {
    const a = Number(have);
    const b = Number(wanted);
    if (Number.isFinite(a) && Number.isFinite(b)) return a === b;
  }
  return squash(String(have)) === squash(String(wanted));
}

/** The values a slot allows on this class: the slot's own, narrowed by the class's and its ancestors' `facetOverrides`. */
function allowedFor(ont: Ontology, classNode: OkbNode, slotId: string): string[] {
  return (ont.effectiveFacets(slotId, [classNode.id, ...ont.ancestors(classNode.id)]).allowedValues ?? []).map(String);
}

/** Does the class permit `key` = `wanted`: one of the slot's allowed values, or (with "*") simply have the slot? Only classes have slots. */
function permits(ont: Ontology, node: OkbNode, slot: OkbNode, wanted: Wanted): boolean {
  if (node.type !== "Class") return false;
  if (!ont.applicableSlots(node.id).includes(slot.id)) return false;
  if (wanted === "*") return true;
  return allowedFor(ont, node, slot.id).some((v) => sameValue(slot, v, wanted));
}

/**
 * `showPaths` says whether a source's `localPath` appears in results, and in what a search matches. It is on
 * only when `read_source` is served; otherwise the agent has no use for a file path.
 */
export function find(ont: Ontology, args: FindArgs, evidence: Evidence = "full", showPaths = false): string {
  const limit = Math.max(1, Math.min(args.limit ?? DEFAULT_LIMIT, 200));
  const typeNames = args.type ? [args.type.charAt(0).toUpperCase() + args.type.slice(1)] : ["Class", "Instance", "Slot", "Rule"];
  let pool = ont.nodes.filter((n) => typeNames.includes(n.type));

  if (args.class) {
    const cls = resolve(ont, args.class, ["Class"]);
    const family = new Set([cls.id, ...ont.descendants(cls.id)]);
    // The members are what the query layer says they are: instances of the class and its subclasses.
    const members = new Set(queryFind(ont, { class: cls.id }).map((h) => h.id));
    pool = pool.filter((n) => {
      if (n.type === "Class") return family.has(n.id) && n.id !== cls.id;
      if (n.type === "Instance") return members.has(n.id);
      if (n.type === "Rule") return ont.targets(n.id, "GOVERNS").some((g) => family.has(g));
      return false;
    });
  }

  const filters: [Record<string, Wanted> | undefined, (n: OkbNode, s: OkbNode, w: Wanted) => boolean][] = [
    [args.where, (n, s, w) => hasValue(ont, n, s, w)],
    [args.allows, (n, s, w) => permits(ont, n, s, w)],
  ];
  let filtered = false;
  for (const [filter, test] of filters) {
    if (!filter || Object.keys(filter).length === 0) continue;
    filtered = true;
    const checks = Object.entries(filter).map(([key, wanted]) => {
      const slot = slotFor(ont, key);
      if (!slot) {
        throw new OkbMcpError(`"${key}" isn't a property or relationship here. Known: ${ont.ofType("Slot").sort(byName).map((s) => s.name).join(", ")}.`);
      }
      return { slot, wanted };
    });
    pool = pool.filter((n) => (n.type === "Class" || n.type === "Instance") && checks.every((c) => test(n, c.slot, c.wanted)));
  }
  // An abstract class is a category (Button, as opposed to PrimaryButton). It can carry values its
  // members inherit, but "which components are X" is asking for the members, not the category.
  if (filtered) pool = pool.filter((n) => !(n.type === "Class" && bag(n).abstract === true));

  let ranked: OkbNode[];
  const words = args.query ? tokens(args.query) : [];
  if (words.length) {
    const wholeQuery = squash(args.query ?? "");
    const typeOrder = ["Class", "Instance", "Slot", "Rule", "Source"];
    const scored = pool
      .map((n) => {
        const t = searchText(ont, n, evidence, showPaths);
        // A word in the name counts most, then the node's own text; a quote it merely cites counts least.
        let score = words.reduce(
          (s, w) => s + (t.name.includes(w) ? 3 : 0) + (t.own.includes(w) ? 2 : 0) + (!t.own.includes(w) && t.cited.includes(w) ? 1 : 0),
          0,
        );
        // The thing the query names outranks things that merely mention it.
        if (wholeQuery && [displayName(n), ...asStrings(bag(n).synonyms)].some((x) => x && squash(String(x)) === wholeQuery)) score += 20;
        return { n, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || typeOrder.indexOf(a.n.type) - typeOrder.indexOf(b.n.type) || byName(a.n, b.n));
    ranked = scored.map((x) => x.n);
  } else {
    ranked = [...pool].sort((a, b) => a.type.localeCompare(b.type) || byName(a, b));
  }

  if (ranked.length === 0) {
    return `No matches${args.query ? ` for "${args.query}"` : ""}. Try fewer words, or describe_ontology to see what exists.`;
  }
  const lines = ranked.slice(0, limit).map((n) => findLine(ont, n, showPaths));
  const more = ranked.length > limit ? [`… ${ranked.length - limit} more (raise limit, or narrow with type/class/where).`] : [];
  return [`${ranked.length} match${ranked.length === 1 ? "" : "es"}:`, ...lines, ...more].join("\n");
}

function findLine(ont: Ontology, n: OkbNode, showPaths: boolean): string {
  const b = bag(n);
  switch (n.type) {
    case "Class": {
      const parentNames = names(parents(ont, n.id)).join(", ");
      const tag = [b.abstract === true ? "abstract category" : "", parentNames ? `kind of ${parentNames}` : ""].filter(Boolean).join("; ");
      return `- class ${b.name}${tag ? ` (${tag})` : ""}${b.description ? `: ${clip(String(b.description), 110)}` : ""}`;
    }
    case "Instance": {
      const of = ont.targets(n.id, "INSTANCE_OF").flatMap((id) => (ont.get(id) ? [displayName(ont.get(id)!)] : [])).join(", ");
      // A few properties, each clipped: long descriptions on hundreds of instances would swamp a list.
      const vals = propertyValues(ont, n).slice(0, 3).map((p) => `${bag(p.slot).name}=${clip(show(p.value), 70)}`).join(", ");
      return `- instance ${b.name}${of ? ` (${of})` : ""}${vals ? `: ${vals}` : ""}`;
    }
    case "Slot": {
      const on = sourcesOfSlot(ont, n.id).join(", ");
      const relationship = b.valueType === "Instance";
      const allowed = asStrings(b.allowedValues);
      const kind = relationship ? `relationship → ${rangeOfSlot(ont, n.id).join(", ")}` : `property${allowed.length ? ` (${allowed.join(" | ")})` : ""}`;
      return `- ${relationship ? "relationship" : "property"} ${b.name}${on ? ` on ${on}` : ""}: ${kind}`;
    }
    case "Rule": {
      const governs = ont.targets(n.id, "GOVERNS").flatMap((id) => (ont.get(id) ? [displayName(ont.get(id)!)] : [])).join(", ");
      return `- rule [${b.modality}] ${clip(String(b.statement ?? b.name), 140)}${governs ? ` (governs ${governs})` : ""} (${n.id})`;
    }
    default:
      return `- ${kindOf(n)} ${displayName(n)}${showPaths && b.localPath ? ` (${b.localPath})` : ""}`;
  }
}

// get -------------------------------------------------------------------

export function get(ont: Ontology, ref: string, evidence: Evidence = "full", showPaths = false): string {
  const node = resolve(ont, ref);
  switch (node.type) {
    case "Class": return getClass(ont, node, evidence);
    case "Instance": return getInstance(ont, node, evidence);
    case "Slot": return getSlot(ont, node);
    case "Rule": return ruleLines(ont, node, evidence, "", { governs: true }).join("\n");
    default: return getSource(ont, node, evidence, showPaths);
  }
}

/** Passages the node cites that aren't already shown under one of its rules. */
function sourcePassages(ont: Ontology, node: OkbNode, shown: Set<string>, evidence: Evidence): string[] {
  if (evidence === "none") return [];
  const cites = citationsFor(ont, node.id).filter((c) => !shown.has(c.quote));
  if (cites.length === 0) return [];
  return [evidence === "full" ? "Source passages:" : "Also cited from:", ...cites.map((c) => `  ${evidenceLine(c, evidence, { compact: true })}`)];
}

function quotesOf(ont: Ontology, rules: OkbNode[]): Set<string> {
  return new Set(rules.flatMap((r) => citationsFor(ont, r.id).map((c) => c.quote)));
}

function getClass(ont: Ontology, c: OkbNode, evidence: Evidence): string {
  const b = bag(c);
  const out: string[] = [];
  const up = ancestors(ont, c.id);
  out.push(`Class: ${b.name}${b.abstract ? " (abstract)" : ""}${up.length ? ` — kind of ${names(up).join(" > ")}` : ""}`);
  if (b.description) out.push(String(b.description));
  const syn = asStrings(b.synonyms);
  if (syn.length) out.push(`Also called: ${syn.join(", ")}`);

  const props = propertyValues(ont, c);
  const own = slotsOf(ont, c).filter((s) => bag(s.slot).valueType !== "Instance");
  if (own.length) {
    out.push("", "Properties:");
    for (const { slot, from } of own) {
      const s = bag(slot);
      const values = allowedFor(ont, c, slot.id);
      const fixed = props.find((p) => p.slot.id === slot.id);
      out.push(
        `  ${s.name}${values.length ? `: ${values.join(" | ")}` : s.valueType ? ` (${s.valueType})` : ""}` +
          `${s.default !== undefined ? `, default ${show(s.default)}` : ""}` +
          `${fixed ? `, always ${showValues(fixed.value)}` : ""}` +
          `${from.id !== c.id ? ` (inherited from ${displayName(from)})` : ""}` +
          `${s.description ? ` — ${clip(String(s.description), 90)}` : ""}`,
      );
    }
  }
  const rels = relationshipsOf(ont, c);
  if (rels.length) {
    out.push("", "Relationships:");
    for (const r of rels) out.push(`  ${relationshipLine(c, r)}`);
  }
  const kids = children(ont, c.id);
  if (kids.length) out.push("", `Subclasses: ${names(kids).join(", ")}`);
  const instances = instancesOf(ont, c.id, { direct: true });
  if (instances.length) out.push("", `Instances: ${names(instances).join(", ")}`);

  const ownRules = rulesGoverning(ont, c.id);
  if (ownRules.length) {
    out.push("", "Rules:");
    for (const r of ownRules) out.push(...ruleLines(ont, r, evidence, "  ", { compact: true }));
  }
  const inherited = up.flatMap((a) => rulesGoverning(ont, a.id).map((r) => ({ r, a })));
  if (inherited.length) {
    out.push("", "Rules inherited from parent classes:");
    for (const { r, a } of inherited) out.push(`  (from ${displayName(a)})`, ...ruleLines(ont, r, evidence, "  ", { compact: true }));
  }
  const passages = sourcePassages(ont, c, quotesOf(ont, [...ownRules, ...inherited.map((i) => i.r)]), evidence);
  if (passages.length) out.push("", ...passages);
  return out.join("\n");
}

function getInstance(ont: Ontology, n: OkbNode, evidence: Evidence): string {
  const b = bag(n);
  const out: string[] = [];
  const classes = classesOf(ont, n);
  out.push(`Instance: ${b.name}${classes.length ? ` — a ${names(classes).join(" > ")}` : ""}`);
  if (b.description) out.push(String(b.description));
  const props = propertyValues(ont, n);
  if (props.length) {
    out.push("", "Properties:");
    for (const p of props) out.push(`  ${bag(p.slot).name}: ${showValues(p.value)}${p.inheritedFrom ? ` (from ${displayName(p.inheritedFrom)})` : ""}`);
  }
  const rels = relationshipsOf(ont, n);
  if (rels.length) {
    out.push("", "Relationships:");
    for (const r of rels) out.push(`  ${relationshipLine(n, r)}`);
  }
  const rules = [n, ...classes].flatMap((x) => rulesGoverning(ont, x.id).map((r) => ({ r, x })));
  if (rules.length) {
    out.push("", "Rules:");
    for (const { r, x } of rules) out.push(...ruleLines(ont, r, evidence, "  ", { compact: true }).map((l, i) => (i === 0 && x.id !== n.id ? `${l} (via ${displayName(x)})` : l)));
  }
  const passages = sourcePassages(ont, n, quotesOf(ont, rules.map((x) => x.r)), evidence);
  if (passages.length) out.push("", ...passages);
  return out.join("\n");
}

function getSlot(ont: Ontology, slot: OkbNode): string {
  const s = bag(slot);
  const out: string[] = [];
  const rel = s.valueType === "Instance";
  out.push(`${rel ? "Relationship" : "Property"}: ${s.name}`);
  if (s.description) out.push(String(s.description));
  const on = sourcesOfSlot(ont, slot.id).join(", ");
  if (on) out.push(`On: ${on}`);
  if (rel) {
    out.push(`Points to: ${rangeOfSlot(ont, slot.id).join(", ") || "any"}`);
    const props = ont.rel.edgeProperties(slot.id);
    if (props.length) out.push(`Edge properties: ${props.map((p) => `${p.name} (${p.valueType})`).join(", ")}`);
    if (!ont.rel.isPrimary(slot.id)) {
      out.push(`The same relationship as ${displayName(ont.require(ont.rel.primary(slot.id)))}, read from the other end.`);
    } else {
      const inv = relNames(ont).inverseLabel(String(s.relType));
      if (!inv.endsWith("(incoming)")) out.push(`Read from the other end as: ${inv}`);
    }
  } else {
    out.push(`Value type: ${s.valueType}`);
    const values = asStrings(s.allowedValues);
    if (values.length) out.push(`Allowed values: ${values.join(" | ")}`);
    if (s.default !== undefined) out.push(`Default: ${show(s.default)}`);
  }
  return out.join("\n");
}

function getSource(ont: Ontology, src: OkbNode, evidence: Evidence, showPaths: boolean): string {
  const s = bag(src);
  const out = [`Source: ${s.title ?? s.name ?? src.id}${showPaths && s.localPath ? ` (${s.localPath})` : ""}`];
  const url = s.url ?? s.repoUrl;
  if (typeof url === "string") out.push(url);
  if (evidence === "none") return out.join("\n");
  const passages = ont.sources(src.id, "PART_OF").map((id) => ont.get(id)).filter((n): n is OkbNode => n?.type === "SourceLocation");
  if (passages.length) {
    const place = (p: OkbNode) => `${String(bag(p).locator ?? "").replace(/^.*?\s>\s/, "")}${bag(p).lines ? `, line ${bag(p).lines}` : ""}`;
    out.push("", `${passages.length} ${evidence === "full" ? "quoted passage" : "cited location"}${passages.length === 1 ? "" : "s"}:`);
    for (const p of passages.slice(0, 40)) out.push(evidence === "full" ? `  “${bag(p).quote}” (${place(p)})` : `  ${place(p)}`);
  }
  return out.join("\n");
}

// traverse --------------------------------------------------------------

export interface TraverseArgs {
  from: string[];
  relationship: string;
  direction?: "out" | "in" | undefined;
  depth?: number | undefined;
}

const MAX_TRAVERSE_LINES = 100;

/**
 * Follows one relationship. `direction` is relative to how the relationship is stored, so naming an
 * inverse (`produces`) reads the stored edges backwards by default, and an explicit direction means
 * what it says whichever name is used. The query layer reads a slot in its own direction, so the
 * direction is translated before the call.
 */
export function traverse(ont: Ontology, args: TraverseArgs): string {
  const { slot, backwards } = resolveRelationship(ont, args.relationship);
  const direction = args.direction ?? (backwards ? "in" : "out");
  const depth = Math.max(1, Math.min(args.depth ?? 1, 3));
  const starts = args.from.map((ref) => resolve(ont, ref, ["Class", "Instance"]));
  const type = ont.rel.spec(slot.id)!.type;
  const rn = relNames(ont);

  // The slot as named reads one way; asking for the other way is the layer's `direction: "in"`.
  const hits = queryTraverse(ont, {
    from: starts.map((s) => s.id),
    slot: slot.id,
    depth,
    ...(direction === (backwards ? "in" : "out") ? {} : { direction: "in" as const }),
  });
  if (hits.length === 0) {
    return `No "${rn.name(type)}" relationships ${direction === "out" ? "from" : "into"} ${starts.map(displayName).join(", ")}.`;
  }
  const inverse = direction === "in" && rn.hasInverse(type);
  const lines = hits.slice(0, MAX_TRAVERSE_LINES).map((h) => {
    const node = ont.require(h.from);
    const other = h.id ? ont.get(h.id) : undefined;
    const otherName = other ? displayName(other) : h.name;
    // Reading backwards through a declared inverse says it that way: "Winery produces Wine".
    const [a, verb, b] = inverse
      ? [displayName(node), rn.inverseLabel(type), otherName]
      : direction === "out" ? [displayName(node), rn.name(type), otherName] : [otherName, rn.name(type), displayName(node)];
    const edge = h.edge ?? {};
    const shown = Object.entries(edge).filter(([k]) => k !== "rule").map(([k, v]) => `${k}: ${show(v)}`).join("; ");
    return (
      `${"  ".repeat(h.depth - 1)}${a} —${verb}→ ${b}${shown ? ` {${shown}}` : ""}` +
      `${typeof edge.rule === "string" ? ` [rule: ${edge.rule}]` : ""}${h.inheritedFrom ? ` (inherited from ${displayName(ont.require(h.inheritedFrom))})` : ""}`
    );
  });
  const verbName = inverse ? rn.inverseLabel(type) : rn.name(type);
  return [`${lines.length} ${verbName} link${lines.length === 1 ? "" : "s"} (${direction === "out" ? "following" : "reading backwards"}):`, ...lines].join("\n");
}

// list_rules ------------------------------------------------------------

export interface ListRulesArgs {
  about?: string | undefined;
  modality?: string | undefined;
  query?: string | undefined;
  limit?: number | undefined;
}

export function listRules(ont: Ontology, args: ListRulesArgs, evidence: Evidence = "full"): string {
  const limit = Math.max(1, Math.min(args.limit ?? DEFAULT_LIMIT, 100));
  let rules: OkbNode[] = ont.ofType("Rule");
  const notes: string[] = [];

  if (args.about) {
    const subject = resolve(ont, args.about, ["Class", "Instance", "Slot"]);
    const family = new Map<string, string | undefined>([[subject.id, undefined]]);
    if (subject.type === "Class") {
      for (const d of descendants(ont, subject.id)) family.set(d.id, undefined);
      for (const a of ancestors(ont, subject.id)) family.set(a.id, displayName(a));
    } else if (subject.type === "Instance") {
      for (const c of classesOf(ont, subject)) family.set(c.id, displayName(c));
    }
    rules = rules.filter((r) => ont.targets(r.id, "GOVERNS").some((g) => family.has(g)));
    const inheritedOnly = rules.filter((r) => !ont.targets(r.id, "GOVERNS").some((g) => family.has(g) && family.get(g) === undefined));
    if (inheritedOnly.length) notes.push(`${inheritedOnly.length} of these come from parent classes and apply to ${displayName(subject)} too.`);
  }
  if (args.modality) {
    const want = args.modality.toUpperCase().replace(/[\s-]+/g, "_");
    rules = rules.filter((r) => String(bag(r).modality).toUpperCase() === want);
  }
  const words = args.query ? tokens(args.query) : [];
  if (words.length) {
    rules = rules.filter((r) => {
      const quotes = evidence === "full" ? citationsFor(ont, r.id).map((c) => c.quote).join(" ") : "";
      const text = `${bag(r).statement} ${quotes}`.toLowerCase();
      return words.some((w) => text.includes(w));
    });
  }
  if (rules.length === 0) return "No rules match.";
  const order = ["MUST", "MUST_NOT", "SHOULD", "SHOULD_NOT", "MAY"];
  rules = [...rules].sort((a, b) => order.indexOf(String(bag(a).modality)) - order.indexOf(String(bag(b).modality)) || byName(a, b));
  const out = [`${rules.length} rule${rules.length === 1 ? "" : "s"}:`, ...notes];
  for (const r of rules.slice(0, limit)) out.push(...ruleLines(ont, r, evidence, "", { governs: true, compact: true }));
  if (rules.length > limit) out.push(`… ${rules.length - limit} more (raise limit, or narrow with about/modality/query).`);
  return out.join("\n");
}
