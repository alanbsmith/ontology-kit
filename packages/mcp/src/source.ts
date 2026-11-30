// read_source: the text of a cited source document, by heading or by line range.
// The ontology cites where things came from (document, heading, line); this lets an agent
// open that place without the ontology holding the text itself.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { Ontology } from "@ontology-kit/reader";
import { OkbMcpError } from "./errors.ts";
import { bag, displayName, resolve } from "./graph.ts";

export interface ReadSourceArgs {
  /** Name or id of a source document, such as "Button" or "src.button". */
  source: string;
  /** A heading to read, or a path of headings ("Examples › Grow Prop"). Reads to the next heading of the same or a higher level. */
  heading?: string | undefined;
  /** A line range such as "40-72", or one line. 1-based, inclusive. */
  lines?: string | undefined;
}

/** Most characters one call returns, so a huge example can't flood the agent's context. */
export const DEFAULT_MAX_CHARS = 12_000;

interface Heading {
  level: number;
  text: string;
  /** Ancestor headings from the top, ending with this one. */
  path: string[];
  /** 1-based line of the heading. */
  line: number;
}

const norm = (s: string) => s.replace(/[`*_]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

function headingsOf(lines: string[]): Heading[] {
  const out: Heading[] = [];
  const stack: { level: number; text: string }[] = [];
  // The fence that is open: its character and length. Only a fence of the same character, at least as long and
  // followed by nothing but spaces, closes it, so a three-backtick example inside a four-backtick block stays inside.
  let fence: { char: string; length: number } | null = null;
  lines.forEach((raw, i) => {
    if (fence === null) {
      const open = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
      if (open) fence = { char: open[0]!, length: open.length };
      if (open) return;
    } else {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(raw)?.[1];
      if (close && close[0] === fence.char && close.length >= fence.length) fence = null;
      return;
    }
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (!m) return;
    const level = m[1]!.length;
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    stack.push({ level, text: m[2]! });
    out.push({ level, text: m[2]!, path: stack.map((s) => s.text), line: i + 1 });
  });
  return out;
}

function parseLines(spec: string, total: number): [number, number] {
  const m = /^\s*(\d+)\s*(?:[-–—:]\s*(\d+))?\s*$/.exec(spec);
  if (!m) throw new OkbMcpError(`lines must look like "40-72" or "40", not "${spec}".`);
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : start;
  if (start < 1 || end < start) throw new OkbMcpError(`lines "${spec}" is not a valid range.`);
  if (start > total) throw new OkbMcpError(`The document has ${total} lines; ${start} is past the end.`);
  return [start, Math.min(end, total)];
}

/** The KB's data files. Compared case-insensitively, as a case-insensitive file system would resolve them. */
const OWN_FILES = ["okb.json", "nodes.jsonl", "edges.jsonl", "nodes.json", "edges.json"];

/**
 * Whether a path inside the folder is not one of the KB's documents: a name starting with `.` in any segment (`.env`, `.okb.lock`, `.git/`),
 * a name ending in `.tmp` (the save leftovers `nodes.jsonl.tmp`, `edges.jsonl.tmp` and `okb.json.tmp` hold the whole KB, unverified rules included),
 * or one of the data files by name. A hard link to a data file has another name, so `isDataFile` compares identity instead.
 */
function isOwnFile(relative: string): boolean {
  const parts = relative.split(/[\\/]+/).map((p) => p.toLowerCase());
  const name = parts[parts.length - 1] ?? "";
  return parts.some((p) => p.startsWith(".")) || name.endsWith(".tmp") || (parts.length === 1 && OWN_FILES.includes(name));
}

/** Whether `file` is the same file (device and inode) as one of the KB's data files in `realRoot`, under whatever name. */
function isDataFile(realRoot: string, file: string): boolean {
  const here = statSync(file, { bigint: true });
  return OWN_FILES.some((name) => {
    try {
      const own = statSync(path.join(realRoot, name), { bigint: true });
      return own.dev === here.dev && own.ino === here.ino;
    } catch {
      return false;
    }
  });
}

/** `root` is the ontology folder: a source's `localPath` is relative to it. */
/** The most headings an "ambiguous heading" error lists, so a document with many repeats can't flood the reply. */
const MAX_LISTED_HEADINGS = 20;

export function readSource(ont: Ontology, root: string, args: ReadSourceArgs, maxChars = DEFAULT_MAX_CHARS): string {
  const src = resolve(ont, args.source, ["Source"]);
  const title = displayName(src);
  const localPath = typeof bag(src).localPath === "string" ? String(bag(src).localPath) : "";
  if (!localPath) throw new OkbMcpError(`${title} has no local file to read.`);
  // A source's path is relative to the ontology folder and stays inside it, symbolic links included.
  const unavailable = new OkbMcpError(`The file for ${title} isn't available (${localPath}).`);
  const file = path.resolve(root, localPath);
  if (!existsSync(file)) throw unavailable;
  const realRoot = realpathSync(root);
  const realFile = realpathSync(file);
  const inside = path.relative(realRoot, realFile);
  if (isOwnFile(inside) || isOwnFile(path.relative(realRoot, path.resolve(realRoot, localPath)))) throw unavailable;
  if (inside === "" || inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) throw unavailable;
  if (isDataFile(realRoot, realFile)) throw unavailable;
  let all: string[];
  try {
    if (!statSync(realFile).isFile()) throw unavailable;
    all = readFileSync(realFile, "utf8").split("\n");
  } catch (err) {
    if (err instanceof OkbMcpError) throw err;
    throw unavailable; // a system error would carry the absolute path
  }
  const total = all.length;

  const heads = headingsOf(all);
  // An outline stays within the same character budget as a passage, so a document with thousands of headings can't flood the reply.
  const outline = () => {
    const rows = heads.map((h) => `${"  ".repeat(Math.max(0, h.level - 1))}${h.text} (line ${h.line})`);
    let used = 0;
    let keep = 0;
    for (const row of rows) {
      if (used + row.length + 1 > maxChars && keep > 0) break;
      used += row.length + 1;
      keep++;
    }
    const cut = rows.slice(0, keep).map((r) => (r.length > maxChars ? `${r.slice(0, maxChars)}…` : r));
    return [...cut, ...(keep < rows.length ? [`… ${rows.length - keep} more headings; read by lines to see the rest.`] : [])].join("\n");
  };

  let start: number;
  let end: number;
  if (args.lines) {
    [start, end] = parseLines(args.lines, total);
  } else if (args.heading) {
    const want = args.heading.split(/\s*[›>]\s*/).map(norm).filter(Boolean);
    const hits = heads.filter((h) => {
      const p = h.path.map(norm);
      return want.every((w, i) => p[p.length - want.length + i] === w);
    });
    if (hits.length === 0) {
      throw new OkbMcpError(`No heading "${args.heading}" in ${title}. Headings:\n${outline()}`);
    }
    if (hits.length > 1) {
      // At most MAX_LISTED_HEADINGS entries and maxChars characters in all, each entry clipped, so long headings can't flood the reply either.
      const rows = hits.slice(0, MAX_LISTED_HEADINGS).map((h) => {
        const row = `  ${h.path.join(" › ")} (line ${h.line})`;
        return row.length > 300 ? `${row.slice(0, 300)}… (line ${h.line})` : row;
      });
      let used = 0;
      let keep = 0;
      for (const row of rows) {
        if (used + row.length + 1 > maxChars && keep > 0) break;
        used += row.length + 1;
        keep++;
      }
      const list = [...rows.slice(0, keep), ...(hits.length > keep ? [`  … ${hits.length - keep} more`] : [])].join("\n");
      throw new OkbMcpError(`"${args.heading}" matches ${hits.length} headings in ${title}; give a longer path or use lines:\n${list}`);
    }
    const h = hits[0]!;
    const next = heads.find((x) => x.line > h.line && x.level <= h.level);
    start = h.line;
    end = next ? next.line - 1 : total;
  } else {
    return `${title}: ${total} lines. Headings:\n${outline()}\n\nCall again with heading or lines to read part of it.`;
  }

  let body = all.slice(start - 1, end);
  while (body.length && body[body.length - 1]!.trim() === "") body.pop();
  let shownEnd = start + body.length - 1;
  let text = body.join("\n");
  let note = "";
  if (body.length > 0 && body[0]!.length > maxChars) {
    // The first line alone is over the budget: show a fragment of it, and continue after it (the rest of the line can't be reached).
    const first = start;
    body = [body[0]!.slice(0, maxChars)];
    text = body[0]!;
    shownEnd = first;
    note = `\n\n[Line ${first} has ${all[first - 1]!.length} characters; showed the first ${maxChars}.${end > first ? ` Call again with lines="${first + 1}-${end}" to continue after it.` : ""}]`;
  } else if (text.length > maxChars) {
    let used = 0;
    let keep = 0;
    for (const line of body) {
      if (used + line.length + 1 > maxChars && keep > 0) break;
      used += line.length + 1;
      keep++;
    }
    body = body.slice(0, keep);
    text = body.join("\n");
    shownEnd = start + keep - 1;
    note = `\n\n[Stopped at line ${shownEnd} of ${end}. Call again with lines="${shownEnd + 1}-${end}" to continue.]`;
  }
  return `${title}, lines ${start}-${shownEnd}${args.heading && !args.lines ? ` (${args.heading})` : ""}:\n\n${text}${note}`;
}
