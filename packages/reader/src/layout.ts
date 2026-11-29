/**
 * The on-disk layout of an ontology folder (okb-lpg/3): `okb.json` plus `nodes.jsonl` and `edges.jsonl`,
 * one node or edge per line, sorted, with a fixed key order, so two branches that edit different nodes
 * touch different lines and `git merge` has nothing to conflict on. Older folders (`nodes.json` and
 * `edges.json`, each one JSON array) still load. Part of @ontology-kit/reader.
 */
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OkbError } from "./errors.ts";
import type { GraphEdge, OkbNode } from "./types.ts";

export const NODES_FILE = "nodes.jsonl";
export const EDGES_FILE = "edges.jsonl";
const LEGACY_NODES = "nodes.json";
const LEGACY_EDGES = "edges.json";
const MANIFEST_FILE = "okb.json";
/**
 * The marker of a save in progress (decision 0033). It is written once all three temp files are complete and removed once
 * the last rename is done, so a marker on disk means "finish this save": `finishSave` renames what is left.
 * `*.tmp` is git-ignored by `okb init`, so the marker is too.
 */
export const SAVING_MARKER = ".okb.saving.tmp";
/** The rename order. `okb.json` is last: a crash then leaves an old `format` over new data, which loads fine. */
const SAVE_ORDER = [NODES_FILE, EDGES_FILE, MANIFEST_FILE] as const;

/**
 * Test seam (internal: not exported from the package index). `at` is called after each step of a save or a roll-forward
 * (`temps`, `marker`, `renamed:<file>`, `legacy`, `unmarked`); a test throws from it to stop where a crash would.
 */
export const saveSeam = { at: (_step: string): void => {} };

/** Compare ids so `cq.2` sorts before `cq.10` and the order is the same on every machine. */
export function compareNatural(a: string, b: string): number {
  const pa = a.split(/(\d+)/);
  const pb = b.split(/(\d+)/);
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    if (pa[i] === pb[i]) continue;
    if (i % 2 === 1) {
      const d = Number(pa[i]) - Number(pb[i]);
      if (d !== 0) return d;
    }
    return pa[i] < pb[i] ? -1 : 1;
  }
  return pa.length - pb.length;
}

/** JSON with every object's keys in a fixed order: `first` (those present), then the rest alphabetically. Arrays keep their order. */
function canonical(value: unknown, first: readonly string[] = []): unknown {
  if (Array.isArray(value)) return value.map((v) => canonical(v));
  if (value === null || typeof value !== "object") return value;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).filter((k) => rec[k] !== undefined);
  const head = first.filter((k) => keys.includes(k));
  const tail = keys.filter((k) => !head.includes(k)).sort();
  return Object.fromEntries([...head, ...tail].map((k) => [k, canonical(rec[k])]));
}

export function nodeLine(n: OkbNode): string {
  return JSON.stringify(canonical(n, ["id", "type"]));
}

export function edgeLine(e: GraphEdge): string {
  return JSON.stringify(canonical(e, ["from", "type", "to"]));
}

/** The lines of nodes.jsonl: by id (a duplicated id keeps both, so validate can report it). */
export function nodeLines(nodes: readonly OkbNode[]): string[] {
  return nodes.map((n) => [n.id ?? "", nodeLine(n)] as const)
    .sort((a, b) => compareNatural(a[0], b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map((x) => x[1]);
}

/** The lines of edges.jsonl: by from, type, to, then the rest of the line. */
export function edgeLines(edges: readonly GraphEdge[]): string[] {
  return edges.map((e) => [e, edgeLine(e)] as const).sort((a, b) =>
    compareNatural(a[0].from, b[0].from) || compareNatural(a[0].type, b[0].type) || compareNatural(a[0].to, b[0].to) ||
    (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map((x) => x[1]);
}

function parseLines<T>(text: string, file: string): T[] {
  const out: T[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    if (/^(<{7}|={7}|>{7})( |$)/.test(line)) {
      throw new OkbError(`${file} line ${i + 1} is a git merge conflict marker. Resolve the conflict (keep the lines you want from both sides, delete the markers), then run okb validate.`);
    }
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      throw new OkbError(`${file} line ${i + 1} isn't valid JSON (each line holds one ${file.startsWith("nodes") ? "node" : "edge"}). If a merge left it like this, fix the line by hand.`);
    }
  });
  return out;
}

function readArray<T>(path: string, name: string): T[] {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T[];
  } catch (e) {
    if (e instanceof SyntaxError) throw new OkbError(`${name} isn't valid JSON: ${e.message}`);
    throw e;
  }
}

/** Read nodes and edges from either layout. Throws if a folder has both (a half-finished merge or migration). */
export function readGraph(root: string): { nodes: OkbNode[]; edges: GraphEdge[] } {
  const side = <T>(jsonl: string, legacy: string): T[] => {
    const a = join(root, jsonl);
    const b = join(root, legacy);
    if (existsSync(a) && existsSync(b)) {
      throw new OkbError(
        `Both ${jsonl} and ${legacy} exist. ${jsonl} is the current layout, but don't just delete ${legacy}: an interrupted save or migration ` +
        `(by an okb older than 0.3.0) can leave some files new and some old, and deleting the old file then keeps new nodes with old edges. ` +
        `Restore the folder from git or a backup, or, if nodes.jsonl.tmp, edges.jsonl.tmp or okb.json.tmp are there, rename each over ` +
        `the file it names (drop the .tmp) and then delete ${LEGACY_NODES} and ${LEGACY_EDGES}. If ${legacy} is only left over from a merge, check it has nothing you need, then delete it.`,
      );
    }
    if (existsSync(a)) return parseLines<T>(readFileSync(a, "utf8"), jsonl);
    if (existsSync(b)) return readArray<T>(b, legacy);
    return [];
  };
  return { nodes: side<OkbNode>(NODES_FILE, LEGACY_NODES), edges: side<GraphEdge>(EDGES_FILE, LEGACY_EDGES) };
}

/** Flush a file's data to disk. A directory can't be opened for this on Windows; there the call does nothing. */
function flush(path: string): void {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (e) {
    if (process.platform === "win32") return;
    throw e;
  }
  try {
    fsyncSync(fd);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "EPERM" && code !== "ENOTSUP") throw e; // a file system without fsync
  } finally {
    closeSync(fd);
  }
}

const has = (root: string, name: string) => existsSync(join(root, name));

/**
 * Write the three files so that a crash at any point leaves either the old files or a save the next load finishes:
 * all temp files first (flushed), then the marker, then the renames with `okb.json` last, then the old-layout files
 * and the marker are removed. The caller holds the folder's lock (a new folder has no other writer).
 */
export function writeGraph(root: string, manifest: unknown, nodes: readonly OkbNode[], edges: readonly GraphEdge[]): void {
  const lines = (ls: string[]) => (ls.length ? ls.join("\n") + "\n" : "");
  const text: Record<(typeof SAVE_ORDER)[number], string> = {
    [MANIFEST_FILE]: JSON.stringify(manifest, null, 2) + "\n",
    [NODES_FILE]: lines(nodeLines(nodes)),
    [EDGES_FILE]: lines(edgeLines(edges)),
  };
  // A marker left by an interrupted save of an older okb, or one nobody finished, would make the roll-forward below
  // rename these new temp files over a save it doesn't know about. Finish that one first.
  finishSave(root);
  for (const name of SAVE_ORDER) {
    const tmp = join(root, name + ".tmp");
    writeFileSync(tmp, text[name], "utf8");
    flush(tmp);
  }
  saveSeam.at("temps");
  writeFileSync(join(root, SAVING_MARKER), SAVE_ORDER.join("\n") + "\n", "utf8");
  flush(join(root, SAVING_MARKER));
  flush(root);
  saveSeam.at("marker");
  completeSave(root);
}

/** Rename the temp files that are left (in order), drop the old-layout files, then remove the marker. Resumable at every step. */
function completeSave(root: string): void {
  for (const name of SAVE_ORDER) {
    if (!has(root, name + ".tmp")) continue;
    renameSync(join(root, name + ".tmp"), join(root, name));
    saveSeam.at(`renamed:${name}`);
  }
  flush(root);
  for (const old of [LEGACY_NODES, LEGACY_EDGES]) if (has(root, old)) unlinkSync(join(root, old));
  saveSeam.at("legacy");
  unlinkSync(join(root, SAVING_MARKER));
  saveSeam.at("unmarked");
}

/** Whether a save was interrupted after its marker was written (a save in flight looks the same; check the lock). */
export function saveInterrupted(root: string): boolean {
  return has(root, SAVING_MARKER);
}

/**
 * Finish an interrupted save: a marker means all three temp files were complete, so renaming the ones that are left gives
 * exactly the folder the save would have made. Safe to run again after a crash of its own. The caller holds the lock.
 * The renames go in a fixed order, so the temp files that remain must be a tail of it; anything else (a temp file
 * deleted by hand, say) is not a state a crash makes, and it stops with an error instead of guessing.
 */
export function finishSave(root: string): void {
  if (!has(root, SAVING_MARKER)) return;
  const left = SAVE_ORDER.map((name) => has(root, name + ".tmp"));
  const first = left.indexOf(true);
  const missing = first < 0 ? [] : SAVE_ORDER.filter((_, i) => i > first && !left[i]);
  const missingFinal = SAVE_ORDER.filter((name, i) => !left[i] && !has(root, name));
  if (missing.length || missingFinal.length) {
    const tmps = SAVE_ORDER.filter((_, i) => left[i]).map((n) => n + ".tmp");
    throw new OkbError(
      `The last save of ${root} was interrupted (${SAVING_MARKER} is there), and the files aren't in a state okb can finish: ` +
      `${tmps.length ? `${tmps.join(", ")} left over` : "no temp files left"}, ` +
      `${missing.length ? `${missing.map((n) => n + ".tmp").join(", ")} missing` : ""}${missing.length && missingFinal.length ? ", " : ""}` +
      `${missingFinal.length ? `${missingFinal.join(", ")} missing` : ""}. ` +
      "Nothing was changed. Restore the folder from git or a backup, or fix those files by hand and delete " + SAVING_MARKER + ".",
    );
  }
  completeSave(root);
}
