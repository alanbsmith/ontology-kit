/**
 * Expected answers for competency questions (`okb cq answer`, `okb cq check`).
 *
 * A question stores a declarative query and the names it should return. The query is one of three
 * shapes, each a JSON object with one key, modeled on the read tools an agent uses:
 *
 *   {"find": {"class": "Wine", "where": {"color": "red"}}}     instances of a class (and its subclasses) whose slot values match
 *   {"traverse": {"from": "Chateau Morgon", "slot": "produces"}}   what a slot gives for one class or instance
 *   {"slots": {"of": "RedWine"}}                                   the slots a class or instance has
 *
 * Evaluation uses only the reader library: stated values, relationship values and the fixed values a
 * class passes down. It reads the ontology and never writes it.
 */
import { OkbError, type CompetencyQuestionNode, type Ontology } from "@ontology-kit/reader";

export type MatchMode = "exact" | "includes";
export type AnswerQuery = Record<string, unknown>;

export interface Answer {
  query: AnswerQuery;
  expect: string[];
  match?: MatchMode;
}

export type CqStatus = "pass" | "fail" | "none";

export interface CqResult {
  number: number;
  id: string;
  text: string;
  status: CqStatus;
  /** Expected names the query didn't return. */
  missing: string[];
  /** Names the query returned that weren't expected (a failure only for `exact`). */
  extra: string[];
  /** What the query returned. */
  actual: string[];
  /** Why the query couldn't run, for example a name that no longer exists. */
  error?: string;
  match?: MatchMode;
}

const SHAPES: Record<string, string[]> = { find: ["class", "where"], traverse: ["from", "slot"], slots: ["of"] };

const norm = (s: string) => s.trim().toLowerCase();

/** Check a query's shape and return it, or throw an `OkbError` saying what is wrong. Names aren't resolved here. */
export function parseQuery(text: string): AnswerQuery {
  let q: unknown;
  try { q = JSON.parse(text); } catch { throw new OkbError(`--query isn't valid JSON. Example: --query '{"find":{"class":"Wine","where":{"color":"red"}}}'`); }
  return checkShape(q);
}

function checkShape(q: unknown): AnswerQuery {
  const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
  const keys = isObj(q) ? Object.keys(q) : [];
  if (!isObj(q) || keys.length !== 1 || !SHAPES[keys[0]]) throw new OkbError(`A query is an object with one key: ${Object.keys(SHAPES).join(", ")}. Example: {"traverse":{"from":"Chateau Morgon","slot":"produces"}}`);
  const kind = keys[0];
  const body = q[kind];
  if (!isObj(body)) throw new OkbError(`"${kind}" must be an object with ${SHAPES[kind].join(", ")}.`);
  const unknown = Object.keys(body).filter((k) => !SHAPES[kind].includes(k));
  if (unknown.length) throw new OkbError(`"${kind}" doesn't take ${unknown.map((k) => `"${k}"`).join(", ")}. It takes ${SHAPES[kind].join(", ")}.`);
  const str = (k: string, required = true) => {
    if (body[k] === undefined) { if (required) throw new OkbError(`"${kind}" needs "${k}".`); return; }
    if (typeof body[k] !== "string" || !body[k]) throw new OkbError(`"${kind}.${k}" must be a name (text).`);
  };
  if (kind === "find") {
    str("class");
    const w = body.where;
    if (w !== undefined) {
      if (!isObj(w)) throw new OkbError(`"find.where" must be an object of slot: value.`);
      for (const [slot, v] of Object.entries(w)) {
        const vals = Array.isArray(v) ? v : [v];
        if (!vals.length || !vals.every((x) => ["string", "number", "boolean"].includes(typeof x))) throw new OkbError(`"find.where.${slot}" must be a value or a list of values.`);
      }
    }
  } else if (kind === "traverse") { str("from"); str("slot"); } else str("of");
  return q;
}

/** A node's values for a slot: its own, or else what a class fixes for it. Relationship values become names. */
function valuesOf(ont: Ontology, id: string, slotId: string): string[] {
  let vals = ont.statedValues(id, slotId);
  if (!vals.length) vals = ont.inheritedFixed(slotId, ont.classContext(id), id)?.values ?? [];
  return vals.map((v) => (typeof v === "string" && ont.get(v) ? ont.label(v) : String(v)));
}

/** Run a query. Throws an `OkbError` when a name in it doesn't exist. Names come back sorted. */
export function evaluate(ont: Ontology, query: AnswerQuery): string[] {
  const [kind] = Object.keys(checkShape(query));
  const body = query[kind] as Record<string, unknown>;
  let names: string[];
  if (kind === "find") {
    const cls = ont.find(body.class as string, "Class");
    const where = Object.entries((body.where ?? {}) as Record<string, unknown>).map(([slot, v]) => ({
      id: ont.find(slot, "Slot").id,
      want: (Array.isArray(v) ? v : [v]).map((x) => norm(String(x))),
    }));
    names = ont.ofType("Instance")
      .filter((i) => ont.instanceClasses(i.id).has(cls.id))
      .filter((i) => where.every((w) => { const have = valuesOf(ont, i.id, w.id).map(norm); return w.want.every((x) => have.includes(x)); }))
      .map((i) => i.name);
  } else if (kind === "traverse") {
    const from = ont.find(body.from as string, ["Class", "Instance"]);
    names = valuesOf(ont, from.id, ont.find(body.slot as string, "Slot").id);
  } else {
    const of = ont.find(body.of as string, ["Class", "Instance"]);
    names = ont.applicableSlots(of.id).map((s) => ont.label(s));
  }
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** Compare what a query returned with what was expected, ignoring case. */
export function compare(actual: string[], answer: Answer): Pick<CqResult, "status" | "missing" | "extra" | "actual" | "match"> {
  const match = answer.match ?? "exact";
  const have = new Set(actual.map(norm));
  const want = new Set(answer.expect.map(norm));
  const missing = answer.expect.filter((n) => !have.has(norm(n)));
  const extra = actual.filter((n) => !want.has(norm(n)));
  const ok = !missing.length && (match === "includes" || !extra.length);
  return { status: ok ? "pass" : "fail", missing, extra, actual, match };
}

/** Evaluate one question's stored answer. */
export function checkQuestion(ont: Ontology, q: CompetencyQuestionNode): CqResult {
  const base = { number: ont.displayNumber(q), id: q.id, text: q.text, missing: [], extra: [], actual: [] };
  if (!q.answer) return { ...base, status: "none" };
  try {
    return { ...base, ...compare(evaluate(ont, q.answer.query), q.answer) };
  } catch (e) {
    if (!(e instanceof OkbError)) throw e;
    return { ...base, status: "fail", missing: q.answer.expect, match: q.answer.match ?? "exact", error: e.message };
  }
}

/** Evaluate every question, in number order. */
export function checkQuestions(ont: Ontology): CqResult[] {
  return (ont.numbered("CompetencyQuestion") as CompetencyQuestionNode[]).map((q) => checkQuestion(ont, q));
}

/** One line per result, for the terminal and for `okb check`'s problem list. */
export function describeResult(r: CqResult): string {
  const head = `${r.number}. ${r.text}`;
  if (r.status === "none") return `${head}: no answer stored (okb cq answer ${r.number} --query '...' --expect ...)`;
  if (r.status === "pass") return `${head}: pass (${r.actual.length ? r.actual.join(", ") : "no names"})`;
  if (r.error) return `${head}: can't run the query: ${r.error}`;
  const parts = [r.missing.length ? `missing ${r.missing.join(", ")}` : "", r.extra.length && r.match !== "includes" ? `extra ${r.extra.join(", ")}` : ""].filter(Boolean);
  return `${head}: fail, ${parts.join("; ")}`;
}
