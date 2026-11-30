// `okb-mcp check <folder>`: the competency questions' stored queries, asked through the server's tools.
//
// `okb cq check` evaluates each question's stored query against the files. This asks the same
// questions the way an agent would: it starts the server in-process, connects the SDK client over an
// in-memory transport, turns each stored query into the tool call that asks it, reads the names out of
// the tool's text, and compares them with the expected answer. A filter the tools can't express, a name
// the server can't resolve or an inverse read the wrong way shows up here and not in `okb cq check`.
//
// The three stored shapes (the reader's `checkQuery`) map to tools like this:
//   find       -> `find` with class, where and type "instance"
//   traverse   -> `traverse` for a relationship; `get` for a property, which the traverse tool doesn't follow
//   slots      -> `find` with type "slot": each slot lists the classes it's on
// Anything else is reported as "can't be asked through the tools", with the reason, and counts as a failure.
//
// The comparison (names trimmed and lowercased, `exact` or `includes`) is the one `okb cq check` uses
// (packages/okb/src/cqanswer.ts); this package doesn't depend on okb, so the few lines are repeated here.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { checkQuery, OkbError, type CompetencyQuestionNode, type Ontology } from "@ontology-kit/reader";
import { OkbMcpError } from "./errors.ts";
import { classesOf, displayName, relNames, resolve, readValues, splitValues, resolveRelationship, squash } from "./graph.ts";
import { createServer } from "./server.ts";

export type MatchMode = "exact" | "includes";
export type CheckStatus = "pass" | "fail" | "unsupported" | "none";

export interface CheckResult {
  number: number;
  id: string;
  text: string;
  /** `unsupported`: the tools can't ask this query. It counts as a failure. */
  status: CheckStatus;
  /** The tool the query was asked through. */
  tool?: string;
  /** Expected names the tools didn't list. */
  missing: string[];
  /** Names the tools listed that weren't expected (a failure only for `exact`). */
  extra: string[];
  /** The names the tools listed. */
  actual: string[];
  /** Why the tool call failed, for example a name the server can't resolve. */
  error?: string;
  /** Why the tools can't ask the query (status `unsupported`). */
  unsupported?: string;
  /** Set when the query has a `*` in `where`, which means "has any value". */
  note?: string;
  match?: MatchMode;
}

const STAR_NOTE = `"*" in where means "has any value", not the text "*". If this question meant the literal text, it no longer matches it.`;
const norm = (s: string) => s.trim().toLowerCase();
/** The most results `find` returns in one call. */
const FIND_LIMIT = 200;

/** The query can't be asked through the tools. Never a crash and never a pass. */
class Unsupported extends Error {}
/** The tool answered, but not with names this check can read. Also reported as unsupported. */
const unreadable = (tool: string, line: string) => new Unsupported(`the ${tool} tool's result has a line this check can't read: "${line}"`);

/** What a tool call gave back. */
interface ToolReply {
  text: string;
  isError: boolean;
}
type CallTool = (name: string, args: Record<string, unknown>) => Promise<ToolReply>;

/** The tool returned an error message (an unknown name, say). A failure with the message, not unsupported. */
class ToolFailed extends Error {}

function compare(actual: string[], expect: string[], match: MatchMode) {
  const have = new Set(actual.map(norm));
  const want = new Set(expect.map(norm));
  const missing = expect.filter((n) => !have.has(norm(n)));
  const extra = actual.filter((n) => !want.has(norm(n)));
  const ok = !missing.length && (match === "includes" || !extra.length);
  return { status: (ok ? "pass" : "fail") as CheckStatus, missing, extra, actual, match };
}

/** Longest known name that `text` starts with, where the name ends the text or is followed by one of `stops`. */
function leadingName(text: string, known: readonly string[], stops: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const k of known) {
    if (!text.startsWith(k) || (best !== undefined && k.length <= best.length)) continue;
    const rest = text.slice(k.length);
    if (rest === "" || stops.some((s) => rest.startsWith(s))) best = k;
  }
  return best;
}

async function ask(call: CallTool, name: string, args: Record<string, unknown>): Promise<string> {
  let reply: ToolReply;
  try {
    reply = await call(name, args);
  } catch (err) {
    // The server refused the arguments before running the tool (its input schema): the tools can't take this.
    throw new Unsupported(`the ${name} tool refused the arguments ${JSON.stringify(args)}: ${(err as Error).message}`);
  }
  if (reply.isError) throw new ToolFailed(reply.text);
  return reply.text;
}

/** A relationship slot? The `traverse` tool follows these; properties are read with `get`. */
function slotKind(ont: Ontology, name: string): "relationship" | "property" | undefined {
  const slot = ont.ofType("Slot").find((s) => squash(s.name) === squash(name) || squash(String(s.relType ?? "")) === squash(name));
  if (!slot) return undefined;
  return ont.rel.spec(slot.id) !== null ? "relationship" : "property";
}

// find -----------------------------------------------------------------

async function viaFind(ont: Ontology, call: CallTool, q: { class: string; where?: Record<string, unknown> }): Promise<{ tool: string; names: string[] }> {
  const where: Record<string, string | number | boolean> = {};
  for (const [slot, v] of Object.entries(q.where ?? {})) {
    if (Array.isArray(v)) {
      if (v.length !== 1) throw new Unsupported(`"where.${slot}" lists several values, which means "all of them", and the find tool filters on one value per property.`);
      where[slot] = v[0] as string | number | boolean;
    } else where[slot] = v as string | number | boolean;
  }
  const text = await ask(call, "find", { class: q.class, type: "instance", limit: FIND_LIMIT, ...(Object.keys(where).length ? { where } : {}) });
  const lines = text.split("\n");
  if (lines[0]?.startsWith("No matches")) return { tool: "find", names: [] };
  const more = lines.find((l) => l.startsWith("… "));
  if (more) throw new Unsupported(`the find tool lists at most ${FIND_LIMIT} results and this query has more (${lines[0]}).`);
  const known = ont.ofType("Instance").map(displayName);
  const names: string[] = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const rest = /^- instance (.*)$/.exec(line)?.[1];
    const name = rest === undefined ? undefined : leadingName(rest, known, [" (", ": "]);
    if (name === undefined) throw unreadable("find", line);
    names.push(name);
  }
  return { tool: "find", names };
}

// traverse -------------------------------------------------------------

const TRAVERSE_LINE = /^( *)(.+?) —(.+?)→ (.+)$/;

async function viaTraverse(
  ont: Ontology,
  call: CallTool,
  q: { from: string | string[]; slot: string; direction?: "out" | "in"; depth?: number },
): Promise<{ tool: string; names: string[] }> {
  const from = Array.isArray(q.from) ? q.from : [q.from];
  // A stored `direction` is relative to the slot named, as in the reader's query layer; the tool's is relative to how the
  // edges are stored. They differ for the inverse half of a pair, so an explicit direction is flipped there.
  const named = resolveRelationship(ont, q.slot);
  const direction = q.direction && named.backwards ? (q.direction === "out" ? "in" : "out") : q.direction;
  const text = await ask(call, "traverse", {
    from,
    relationship: q.slot,
    ...(direction ? { direction } : {}),
    ...(q.depth ? { depth: q.depth } : {}),
  });
  const lines = text.split("\n");
  const header = /^\d+ .* links? \((following|reading backwards)\):$/.exec(lines[0] ?? "");
  if (!header) {
    if (/^No ".*" relationships /.test(lines[0] ?? "")) return { tool: "traverse", names: [] };
    throw unreadable("traverse", lines[0] ?? "");
  }
  const known = [...ont.ofType("Class"), ...ont.ofType("Instance")].map(displayName);
  // The tool writes the start on the left and the far end on the right, except when it reads backwards without a
  // declared inverse: then it writes the statement as stored, "far —verb→ start". The direction says which, however many ends are starts.
  const inverse = relNames(ont).hasInverse(ont.rel.spec(named.slot.id)!.type);
  const farIsRight = header[1] === "following" || inverse;
  const names: string[] = [];
  for (const line of lines.slice(1)) {
    const m = TRAVERSE_LINE.exec(line);
    if (!m) throw unreadable("traverse", line);
    const left = m[2];
    const right = leadingName(m[4], known, [" {", " [rule:", " (inherited from"]);
    if (right === undefined) throw unreadable("traverse", line);
    names.push(farIsRight ? right : left);
  }
  return { tool: "traverse", names };
}

// get (a property's values) ---------------------------------------------

/** The values the `get` tool shows for a property: an instance's `slot: value`, or a class's `always value`. */
async function viaGetProperty(ont: Ontology, call: CallTool, q: { from: string | string[]; slot: string; direction?: "out" | "in"; depth?: number }): Promise<{ tool: string; names: string[] }> {
  if (q.direction === "in") throw new Unsupported(`"${q.slot}" is a property, and the tools read a property's values from the thing that has it, not backwards.`);
  if (q.depth !== undefined && q.depth > 1) throw new Unsupported(`"${q.slot}" is a property, so there is nothing to follow past depth 1.`);
  const slot = ont.ofType("Slot").find((s) => squash(s.name) === squash(q.slot) || squash(String(s.relType ?? "")) === squash(q.slot))!;
  const names: string[] = [];
  for (const from of Array.isArray(q.from) ? q.from : [q.from]) {
    const lines = (await ask(call, "get", { name: from })).split("\n");
    const isClass = lines[0]?.startsWith("Class: ");
    if (!isClass && !lines[0]?.startsWith("Instance: ")) throw new Unsupported(`"${from}" isn't a class or an instance, and the tools show property values only for those.`);
    const start = lines.indexOf("Properties:");
    const section: string[] = [];
    for (let i = start + 1; start >= 0 && i < lines.length && lines[i]; i++) section.push(lines[i]!.trim());
    const line = section.find((l) => l === slot.name || l.startsWith(`${slot.name}:`) || l.startsWith(`${slot.name} (`) || l.startsWith(`${slot.name},`));
    if (line === undefined) continue;
    let value: string | undefined;
    if (isClass) {
      // After ", always" come the values, then an optional "(inherited from X)" and a " — description", neither inside a quoted value.
      const at = line.indexOf(", always ");
      if (at !== -1) names.push(...readValues(line.slice(at + ", always ".length), [" (inherited from ", " — "]).values);
    } else {
      value = /^[^:]*: (.*?)(?: \(from [^)]*\))?$/.exec(line)?.[1];
    }
    if (value !== undefined) names.push(...splitValues(value));
  }
  return { tool: "get", names: [...new Set(names)] };
}

// slots ----------------------------------------------------------------

/** The slots a class or instance has: the `find` tool lists every slot with the classes it's on. */
async function viaSlots(ont: Ontology, call: CallTool, q: { of: string }): Promise<{ tool: string; names: string[] }> {
  const node = resolve(ont, q.of, ["Class", "Instance"]);
  const context = new Set(classesOf(ont, node).map(displayName));
  const text = await ask(call, "find", { type: "slot", limit: FIND_LIMIT });
  const lines = text.split("\n");
  if (lines[0]?.startsWith("No matches")) return { tool: "find", names: [] };
  if (lines.some((l) => l.startsWith("… "))) throw new Unsupported(`the find tool lists at most ${FIND_LIMIT} slots and this ontology has more (${lines[0]}).`);
  const known = ont.ofType("Slot").map((s) => s.name);
  const names: string[] = [];
  for (const line of lines.slice(1)) {
    const rest = /^- (?:property|relationship) (.*)$/.exec(line)?.[1];
    const name = rest === undefined ? undefined : leadingName(rest, known, [" on ", ": "]);
    if (name === undefined) throw unreadable("find", line);
    const on = /^ on (.*?): (?:property|relationship)/.exec(rest!.slice(name.length))?.[1];
    if (on?.split(", ").some((c) => context.has(c))) names.push(name);
  }
  return { tool: "find", names: [...new Set(names)] };
}

// The check --------------------------------------------------------------

function withNumbers(ont: Ontology): { q: CompetencyQuestionNode; number: number }[] {
  const natural = new Intl.Collator("en", { numeric: true });
  const all = ont.ofType("CompetencyQuestion") as CompetencyQuestionNode[];
  // The order `okb` numbers them in: oldest first, ties by id (numbers compared as numbers).
  return [...all]
    .sort((a, b) => {
      const ca = a.createdAt ?? "";
      const cb = b.createdAt ?? "";
      return (ca < cb ? -1 : ca > cb ? 1 : 0) || natural.compare(a.id, b.id);
    })
    .map((q, i) => ({ q, number: i + 1 }));
}

async function checkOne(ont: Ontology, call: CallTool, q: CompetencyQuestionNode, number: number): Promise<CheckResult> {
  const base = { number, id: q.id, text: q.text, missing: [] as string[], extra: [] as string[], actual: [] as string[] };
  if (!q.answer) return { ...base, status: "none" };
  const match = q.answer.match ?? "exact";
  const stored = q.answer.query;
  let parsed;
  try {
    parsed = checkQuery(stored);
  } catch (err) {
    if (!(err instanceof OkbError)) throw err;
    return { ...base, status: "unsupported", missing: q.answer.expect, match, unsupported: `the stored query isn't one the tools understand: ${err.message}` };
  }
  try {
    let got: { tool: string; names: string[] };
    if ("find" in parsed) got = await viaFind(ont, call, parsed.find);
    else if ("slots" in parsed) got = await viaSlots(ont, call, parsed.slots);
    else got = slotKind(ont, parsed.traverse.slot) === "property" ? await viaGetProperty(ont, call, parsed.traverse) : await viaTraverse(ont, call, parsed.traverse);
    const result: CheckResult = { ...base, ...compare([...new Set(got.names)], q.answer.expect, match), tool: got.tool };
    const where = "find" in parsed ? parsed.find.where : undefined;
    const star = Object.values(where ?? {}).some((v) => (Array.isArray(v) ? v : [v]).some((x) => x === "*"));
    return star ? { ...result, note: STAR_NOTE } : result;
  } catch (err) {
    if (err instanceof Unsupported) return { ...base, status: "unsupported", missing: q.answer.expect, match, unsupported: err.message };
    if (err instanceof ToolFailed) return { ...base, status: "fail", missing: q.answer.expect, match, error: err.message };
    if (err instanceof OkbMcpError) return { ...base, status: "fail", missing: q.answer.expect, match, error: err.message };
    throw err;
  }
}

/** Asks every question that has a stored answer through the server's tools, in number order. */
export async function checkQuestionsThroughServer(ont: Ontology, options: { call?: CallTool } = {}): Promise<CheckResult[]> {
  const questions = withNumbers(ont);
  if (options.call) return Promise.all(questions.map(({ q, number }) => checkOne(ont, options.call!, q, number)));

  const server = createServer(ont);
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "okb-mcp-check", version: "0" });
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
  const call: CallTool = async (name, args) => {
    const res = (await client.callTool({ name, arguments: args })) as { content?: { type: string; text?: string }[]; isError?: boolean };
    return { text: (res.content ?? []).map((c) => c.text ?? "").join("\n"), isError: res.isError === true };
  };
  try {
    const results: CheckResult[] = [];
    for (const { q, number } of questions) results.push(await checkOne(ont, call, q, number));
    return results;
  } finally {
    await client.close();
    await server.close();
  }
}

/** One line per result, worded like `okb cq check`. */
export function describeResult(r: CheckResult): string {
  const head = `${r.number}. ${r.text}`;
  if (r.status === "none") return `${head}: no answer stored (okb cq answer ${r.number} --query '...' --expect ...)`;
  const note = r.note ? ` Note: ${r.note}` : "";
  if (r.status === "pass") return `${head}: pass (${r.actual.length ? r.actual.join(", ") : "no names"})${note}`;
  if (r.status === "unsupported") return `${head}: can't be asked through the tools: ${r.unsupported}`;
  if (r.error) return `${head}: can't run the query: ${r.error}`;
  const parts = [r.missing.length ? `missing ${r.missing.join(", ")}` : "", r.extra.length && r.match !== "includes" ? `extra ${r.extra.join(", ")}` : ""].filter(Boolean);
  return `${head}: fail, ${parts.join("; ")}${note}`;
}
