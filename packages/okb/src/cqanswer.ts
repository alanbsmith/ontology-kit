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
 * Evaluation is the reader's query layer (`query` and `resultNames`, see docs/FORMAT.md); this file only
 * stores answers and compares names. It reads the ontology and never writes it.
 */
import { OkbError, checkQuery, query, resultNames, type CompetencyQuestionNode, type Ontology } from "@ontology-kit/reader";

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
  /** Set when the query has a `*` in `where`, which the reader reads as "has any value". */
  note?: string;
  match?: MatchMode;
}

const STAR_NOTE = `"*" in where means "has any value", not the text "*". If this question meant the literal text, it no longer matches it.`;
const norm = (s: string) => s.trim().toLowerCase();

/** Parse a stored query's JSON and check its shape with the reader, or throw an `OkbError` saying what is wrong. Names aren't resolved here. */
export function parseQuery(text: string): AnswerQuery {
  let q: unknown;
  try { q = JSON.parse(text); } catch { throw new OkbError(`--query isn't valid JSON. Example: --query '{"find":{"class":"Wine","where":{"color":"red"}}}'`); }
  return checkQuery(q) as AnswerQuery;
}

/** Run a query through the reader. Throws an `OkbError` when a name in it doesn't exist. Names come back sorted. */
export const evaluate = (ont: Ontology, q: AnswerQuery): string[] => resultNames(query(ont, q));

/** A `find.where` value of `*` means "has any value" in the reader; older files may have meant the literal text. */
function usesStar(q: AnswerQuery): boolean {
  const where = (q.find as { where?: Record<string, unknown> } | undefined)?.where ?? {};
  return Object.values(where).some((v) => (Array.isArray(v) ? v : [v]).some((x) => x === "*"));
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
    const r = { ...base, ...compare(evaluate(ont, q.answer.query), q.answer) };
    return usesStar(q.answer.query) ? { ...r, note: STAR_NOTE } : r;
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
  const note = r.note ? ` Note: ${r.note}` : "";
  if (r.status === "pass") return `${head}: pass (${r.actual.length ? r.actual.join(", ") : "no names"})${note}`;
  if (r.error) return `${head}: can't run the query: ${r.error}`;
  const parts = [r.missing.length ? `missing ${r.missing.join(", ")}` : "", r.extra.length && r.match !== "includes" ? `extra ${r.extra.join(", ")}` : ""].filter(Boolean);
  return `${head}: fail, ${parts.join("; ")}${note}`;
}
