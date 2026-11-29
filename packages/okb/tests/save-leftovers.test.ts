// What an interrupted save leaves behind is reported by `okb validate` and `okb check` (issue #187, decision 0033).
// A load finishes a marked save, so the states left to report are temp files with no marker (a save killed before its
// marker, or an older okb's), a marker a load can't finish, and an old-layout file next to a new one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Ontology, OkbError } from "@ontology-kit/reader";
import { runChecks } from "../src/checks.ts";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.ts");
const RULE = "struct-no-save-leftovers";
const MARKER = ".okb.saving.tmp";

function okb(dir: string, args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "-C", dir, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}
function kb(): string {
  const dir = join(mkdtempSync(join(tmpdir(), "okb-leftovers-")), "kb");
  const r = spawnSync(process.execPath, [CLI, "init", dir, "--name", "Leftovers"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(okb(dir, ["class", "add", "A"]).code, 0);
  assert.equal(okb(dir, ["class", "add", "B", "--parent", "A"]).code, 0); // B's IS_A edge is what a torn save loses
  return dir;
}
const leftovers = (dir: string) => runChecks(Ontology.load(dir), { all: true, only: [RULE] }).findings;

describe("a folder with no leftovers", () => {
  it("gets no warning from the rule, validate or check", () => {
    const dir = kb();
    assert.deepEqual(leftovers(dir), []);
    assert.doesNotMatch(okb(dir, ["validate", "--all"]).out, /left over/);
    assert.doesNotMatch(okb(dir, ["check"]).out, /left over/);
  });
});

describe("temp files with no marker", () => {
  for (const name of ["okb.json.tmp", "nodes.jsonl.tmp", "edges.jsonl.tmp"]) {
    it(`${name}: validate and check warn and say what to do`, () => {
      const dir = kb();
      writeFileSync(join(dir, name), readFileSync(join(dir, name.replace(/\.tmp$/, "")), "utf8"));
      const found = leftovers(dir);
      assert.equal(found.length, 1);
      assert.equal(found[0].severity, "warning");
      assert.match(found[0].message, new RegExp(name.replace(/\./g, "\\.")));
      assert.match(found[0].message, /restore the folder from git or a backup/);

      const v = okb(dir, ["validate", "--all"]);
      assert.equal(okb(dir, ["validate", "--rule", RULE]).code, 0); // a warning, not an error
      assert.match(v.out, new RegExp(RULE));
      assert.match(v.out, new RegExp(name.replace(/\./g, "\\.")));
      const json = JSON.parse(okb(dir, ["validate", "--all", "--json"]).out);
      assert.ok(JSON.stringify(json).includes(RULE));

      const c = okb(dir, ["check"]);
      assert.match(c.out, new RegExp(name.replace(/\./g, "\\.")));
      assert.match(c.out, /left over/);
    });
  }

  it("any command that changes the folder overwrites them, and the warning is gone", () => {
    const dir = kb();
    for (const n of ["okb.json.tmp", "nodes.jsonl.tmp", "edges.jsonl.tmp"]) writeFileSync(join(dir, n), "stale");
    assert.equal(okb(dir, ["class", "add", "C"]).code, 0);
    assert.deepEqual(leftovers(dir), []);
  });

  it("names every leftover at once", () => {
    const dir = kb();
    for (const n of ["okb.json.tmp", "edges.jsonl.tmp"]) writeFileSync(join(dir, n), "x");
    const f = leftovers(dir);
    assert.equal(f.length, 1);
    assert.match(f[0].message, /okb\.json\.tmp, edges\.jsonl\.tmp are left over/);
  });
});

describe("a marker", () => {
  it("that a load finishes never reaches the check", () => {
    const dir = kb();
    writeFileSync(join(dir, MARKER), "x"); // every rename was done: the marker is all that's left
    assert.deepEqual(leftovers(dir), []);
    assert.equal(existsSync(join(dir, MARKER)), false);
  });

  it("that appears after the load (a save starting now) is reported, with the way to finish it", () => {
    const dir = kb();
    const ont = Ontology.load(dir);
    writeFileSync(join(dir, MARKER), "x");
    const f = runChecks(ont, { all: true, only: [RULE] }).findings;
    assert.equal(f.length, 1);
    assert.match(f[0].message, /run any okb command that changes this folder/);
  });

  it("that can't be finished stops validate and check with the load's error", () => {
    const dir = kb();
    writeFileSync(join(dir, MARKER), "x");
    writeFileSync(join(dir, "nodes.jsonl.tmp"), readFileSync(join(dir, "nodes.jsonl"), "utf8"));
    unlinkSync(join(dir, "edges.jsonl")); // a final file with no temp file to rename: not a state a crash makes
    for (const args of [["validate"], ["check"]]) {
      const r = okb(dir, args);
      assert.equal(r.code, 2, r.out);
      assert.match(r.out, /interrupted/);
      assert.match(r.out, /edges\.jsonl missing/);
      assert.match(r.out, /Restore the folder from git or a backup/);
    }
    assert.equal(existsSync(join(dir, MARKER)), true);
  });

  it("in a folder nobody can write to stops the load with a message that says where to write", { skip: process.getuid?.() === 0 || process.platform === "win32" }, () => {
    const dir = kb();
    writeFileSync(join(dir, MARKER), "x");
    chmodSync(dir, 0o555);
    try {
      for (const args of [["validate"], ["check"]]) {
        const r = okb(dir, args);
        assert.equal(r.code, 2, r.out);
        assert.match(r.out, /was interrupted and okb can't finish it/);
        assert.match(r.out, /where you can write to it/);
      }
    } finally {
      chmodSync(dir, 0o755);
    }
  });
});

describe("an old-layout file next to a new one", () => {
  /** What an older okb's migration leaves when killed after its second rename: new okb.json and nodes.jsonl, the new edges still in edges.jsonl.tmp. */
  function torn(): { dir: string; newEdges: string } {
    const dir = kb();
    const newEdges = readFileSync(join(dir, "edges.jsonl"), "utf8");
    const nodes = readFileSync(join(dir, "nodes.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const oldNodes = nodes.filter((n) => n.id !== "c.b"); // B did not exist in the old save
    writeFileSync(join(dir, "nodes.json"), JSON.stringify(oldNodes, null, 2));
    writeFileSync(join(dir, "edges.json"), JSON.stringify([]));
    renameSync(join(dir, "edges.jsonl"), join(dir, "edges.jsonl.tmp"));
    return { dir, newEdges };
  }

  it("is refused by every command, so 'run an okb command' would not be true advice", () => {
    const { dir } = torn();
    for (const args of [["validate"], ["check"], ["class", "add", "C"]]) {
      const r = okb(dir, args);
      assert.equal(r.code, 2, r.out);
      assert.match(r.out, /Both nodes\.jsonl and nodes\.json exist/);
    }
  });

  it("says not to delete the old file blindly, and the steps it gives restore the new save", () => {
    const { dir, newEdges } = torn();
    assert.throws(() => Ontology.load(dir), (e) => e instanceof OkbError &&
      /don't just delete nodes\.json/.test(e.message) && /edges\.jsonl\.tmp/.test(e.message) && /restore the folder from git/i.test(e.message));
    // Following the message: rename each temp file over its file, then delete the old-layout files.
    renameSync(join(dir, "edges.jsonl.tmp"), join(dir, "edges.jsonl"));
    unlinkSync(join(dir, "nodes.json"));
    unlinkSync(join(dir, "edges.json"));
    assert.equal(readFileSync(join(dir, "edges.jsonl"), "utf8"), newEdges);
    const ont = Ontology.load(dir);
    assert.ok(ont.find("B", "Class"));
    assert.equal(okb(dir, ["validate", "--rule", "struct-well-formed"]).code, 0);
  });

  it("with only nodes.json deleted, the new nodes keep the old edges and nothing complains (why the message warns)", () => {
    const { dir } = torn();
    unlinkSync(join(dir, "nodes.json"));
    const ont = Ontology.load(dir); // new nodes.jsonl, old edges.json
    assert.ok(ont.find("B", "Class"));
    assert.equal(ont.edges.some((e) => e.type === "IS_A"), false); // B has lost its parent
  });
});
