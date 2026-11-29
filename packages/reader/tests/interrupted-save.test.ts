/**
 * An interrupted save is finished by the next load (issue #186, decision 0033).
 *
 * Crashes are made two ways: a throw from `saveSeam.at` at a named step (the files are left exactly as a kill leaves them;
 * only the lock is released, which a kill wouldn't do), and a child process that SIGKILLs itself at that step.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { OkbError } from "../src/errors.ts";
import { SAVING_MARKER, saveSeam } from "../src/layout.ts";
import { LOCK_FILE } from "../src/lock.ts";
import { Ontology } from "../src/model.ts";
import { change } from "./fixtures/changes.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "fixtures", "coffee");
const FILES = ["okb.json", "nodes.jsonl", "edges.jsonl"];
/** Every step of a save, in order. `temps` is before the marker; every later one is after it. */
const STEPS = ["temps", "marker", "renamed:nodes.jsonl", "renamed:edges.jsonl", "renamed:okb.json", "legacy", "unmarked"];
const realAt = saveSeam.at;

let work: string;
before(() => {
  process.env.SOURCE_DATE_EPOCH = "1790000000"; // stamps the same in the reference save and the interrupted one
  work = mkdtempSync(join(tmpdir(), "okb-interrupted-"));
});
after(() => rmSync(work, { recursive: true, force: true }));
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(work, "kb-"));
  cpSync(FIXTURE, dir, { recursive: true });
  Ontology.edit(dir, (ont) => ont.save()); // the current layout (the fixture is the old one)
});
afterEach(() => { saveSeam.at = realAt; });

const snapshot = (d = dir): Record<string, string> => Object.fromEntries(FILES.map((f) => [f, readFileSync(join(d, f), "utf8")]));
/** The folder's files, without the lock (a killed command leaves it; the next one takes it over). */
const names = (d = dir) => readdirSync(d).filter((f) => f !== LOCK_FILE).sort();
const settled = ["edges.jsonl", "nodes.jsonl", "okb.json"];

/** The files an uninterrupted save of `op` makes from the same starting point. */
function expected(op: string, start = dir): Record<string, string> {
  const copy = mkdtempSync(join(work, "ref-"));
  cpSync(start, copy, { recursive: true });
  for (const f of readdirSync(copy)) if (f.endsWith(".tmp") || f === LOCK_FILE) unlinkSync(join(copy, f));
  Ontology.edit(copy, (ont) => { change(ont, op); ont.save(); });
  return snapshot(copy);
}

class Crash extends Error {}
/** Run `op` as a save that stops (as a crash would) right after `step`. */
function crashAt(step: string, op: string, d = dir): void {
  saveSeam.at = (s) => { if (s === step) throw new Crash(step); };
  assert.throws(() => Ontology.edit(d, (ont) => { change(ont, op); ont.save(); }), Crash);
  saveSeam.at = realAt;
}

for (const op of ["add", "remove"]) {
  for (const via of ["load", "edit"] as const) {
    describe(`a save of '${op}' interrupted, then found by ${via}`, () => {
      for (const step of STEPS) {
        it(`after ${step}`, () => {
          const before = snapshot();
          const done = expected(op);
          crashAt(step, op);
          if (step === "temps") {
            // No marker yet: the old files are untouched and nothing is rolled forward.
            assert.deepEqual(snapshot(), before);
            assert.equal(existsSync(join(dir, SAVING_MARKER)), false);
          }
          if (via === "load") Ontology.load(dir);
          else Ontology.edit(dir, () => {});
          assert.deepEqual(snapshot(), step === "temps" ? before : done);
          if (step !== "temps") assert.deepEqual(names(), settled, "no marker, temp or old-layout file is left");
          // The loaded folder is the finished save, not the old one.
          const ont = Ontology.load(dir);
          assert.equal(Boolean(ont.get("c.probe")), op === "add" && step !== "temps");
          assert.equal(Boolean(ont.get("c.milk-drink")), op === "remove" && step === "temps" || op === "add");
        });
      }
      it("a later save after a crash before the marker overwrites the stale temp files", () => {
        crashAt("temps", op);
        Ontology.edit(dir, (ont) => { change(ont, op); ont.save(); });
        assert.deepEqual(names(), settled);
      });
    });
  }
}

describe("a process killed with SIGKILL", () => {
  const crash = (step: string, op: string, d = dir) =>
    spawnSync(process.execPath, [join(HERE, "fixtures", "crash-save.ts"), d, op], { env: { ...process.env, OKB_CRASH_AT: step }, encoding: "utf8" });

  for (const op of ["add", "remove"]) {
    for (const step of STEPS) {
      it(`'${op}' killed after ${step}: the next load matches an uninterrupted save`, () => {
        const before = snapshot();
        const done = expected(op);
        const r = crash(step, op);
        assert.equal(r.signal, "SIGKILL", r.stderr);
        // A kill leaves the lock behind, owned by a process that's gone.
        if (step === "temps") assert.deepEqual(snapshot(), before);
        Ontology.load(dir);
        assert.deepEqual(snapshot(), step === "temps" ? before : done);
        if (step !== "temps") assert.deepEqual(names(), settled);
      });
    }
  }

  it("a migration from nodes.json and edges.json killed after each step is finished or cleaned up", () => {
    for (const step of STEPS) {
      const legacy = mkdtempSync(join(work, "legacy-"));
      cpSync(FIXTURE, legacy, { recursive: true });
      const done = expected("none", legacy); // the migration alone
      const r = crash(step, "none", legacy);
      assert.equal(r.signal, "SIGKILL", r.stderr);
      Ontology.load(legacy);
      if (step === "temps") {
        // Nothing renamed yet: still the old layout, and it still loads.
        assert.deepEqual(names(legacy).filter((f) => !f.endsWith(".tmp")), ["edges.json", "nodes.json", "okb.json"], step);
      } else {
        assert.deepEqual(snapshot(legacy), done, step);
        assert.deepEqual(names(legacy), settled, step);
      }
    }
  });
});

describe("states a crash can leave besides the table", () => {
  it("a stale marker whose temp files are gone (every rename was done) is removed", () => {
    const before = snapshot();
    writeFileSync(join(dir, SAVING_MARKER), "x");
    Ontology.load(dir);
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(names(), settled);
  });

  it("an empty marker (killed while writing it) still finishes the save", () => {
    const done = expected("add");
    crashAt("marker", "add");
    writeFileSync(join(dir, SAVING_MARKER), "");
    Ontology.load(dir);
    assert.deepEqual(snapshot(), done);
  });

  it("a roll-forward that is itself interrupted can be run again, whichever step it stops after", () => {
    for (const first of STEPS.slice(1, -1)) {
      for (const second of ["renamed:nodes.jsonl", "renamed:edges.jsonl", "renamed:okb.json", "legacy", "unmarked"]) {
        const d = mkdtempSync(join(work, "twice-"));
        cpSync(FIXTURE, d, { recursive: true });
        Ontology.edit(d, (ont) => ont.save());
        const done = expected("remove", d);
        crashAt(first, "remove", d);
        saveSeam.at = (s) => { if (s === second) throw new Crash(s); };
        try { Ontology.load(d); } catch (e) { assert.ok(e instanceof Crash, String(e)); }
        saveSeam.at = realAt;
        Ontology.load(d);
        assert.deepEqual(snapshot(d), done, `${first}, then ${second}`);
        assert.deepEqual(names(d), settled);
      }
    }
  });

  it("temp files that can't be a crash's leftovers stop the load with an error and change nothing", () => {
    crashAt("marker", "add");
    unlinkSync(join(dir, "edges.jsonl.tmp")); // nodes.jsonl.tmp and okb.json.tmp remain: the order says edges' rename was done
    const files = names();
    const contents = Object.fromEntries(files.map((f) => [f, readFileSync(join(dir, f), "utf8")]));
    assert.throws(() => Ontology.load(dir), (e) => e instanceof OkbError && /interrupted/.test(e.message) && /edges\.jsonl\.tmp/.test(e.message));
    assert.throws(() => Ontology.edit(dir, () => {}), OkbError);
    assert.deepEqual(names(), files);
    for (const f of files) assert.equal(readFileSync(join(dir, f), "utf8"), contents[f], f);
  });

  it("a marker with a final file missing and no temp file for it stops with an error", () => {
    writeFileSync(join(dir, SAVING_MARKER), "x");
    unlinkSync(join(dir, "edges.jsonl"));
    assert.throws(() => Ontology.load(dir), (e) => e instanceof OkbError && /edges\.jsonl missing/.test(e.message));
    assert.equal(existsSync(join(dir, SAVING_MARKER)), true);
  });

  it("a marker while a live command holds the lock is a save in flight: the loader waits, then stops, and doesn't touch the files", () => {
    crashAt("marker", "add");
    writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: process.pid, host: hostname(), token: "other" }));
    const files = names();
    const old = process.env.OKB_LOCK_WAIT_MS;
    process.env.OKB_LOCK_WAIT_MS = "150";
    try {
      assert.throws(() => Ontology.load(dir), (e) => e instanceof OkbError && /Another okb command/.test(e.message));
    } finally {
      if (old === undefined) delete process.env.OKB_LOCK_WAIT_MS; else process.env.OKB_LOCK_WAIT_MS = old;
    }
    assert.deepEqual(names(), files);
    unlinkSync(join(dir, LOCK_FILE)); // the saver finished or died: now the loader finishes the save
    Ontology.load(dir);
    assert.ok(Ontology.load(dir).get("c.probe"));
  });

  it("the marker's name is covered by the .gitignore that okb init writes (*.tmp)", () => {
    assert.match(SAVING_MARKER, /\.tmp$/);
  });
});

describe("several processes finding the same interrupted save", () => {
  const load = (d: string) => new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, [join(HERE, "fixtures", "load-kb.ts"), d], { env: { ...process.env, OKB_LOCK_WAIT_MS: "20000" } });
    let out = "";
    child.stdout.on("data", (b) => { out += b; });
    child.stderr.on("data", (b) => { out += b; });
    child.on("close", (code) => resolve({ code, out }));
  });

  for (const op of ["add", "remove"]) {
    it(`six loaders race to finish a '${op}' save: all see the finished save and the lock serializes the roll-forward`, async () => {
      const done = expected(op);
      const want = (() => { const c = mkdtempSync(join(work, "want-")); for (const [f, t] of Object.entries(done)) writeFileSync(join(c, f), t); const o = Ontology.load(c); return { nodes: o.nodes.length, edges: o.edges.length }; })();
      crashAt("marker", op);
      const results = await Promise.all(Array.from({ length: 6 }, () => load(dir)));
      for (const r of results) {
        assert.equal(r.code, 0, r.out);
        assert.deepEqual(JSON.parse(r.out), want);
      }
      assert.deepEqual(snapshot(), done);
      assert.deepEqual(names(), settled);
    });
  }
});
