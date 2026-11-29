// After an interrupted save, okb validate and okb check pass on the recovered KB, and the KB is the finished save (issue #186).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(PKG, "src", "cli.ts");
const PRELOAD = join(PKG, "tests", "fixtures", "crash-preload.ts");
const WINE = join(PKG, "examples", "wine");
const FILES = ["okb.json", "nodes.jsonl", "edges.jsonl"];

let work: string;
before(() => { work = mkdtempSync(join(tmpdir(), "okb-interrupted-")); });
after(() => rmSync(work, { recursive: true, force: true }));

function kb(): string {
  const dir = mkdtempSync(join(work, "kb-"));
  for (const f of FILES) cpSync(join(WINE, f), join(dir, f));
  return dir;
}
const okb = (dir: string, args: string[], crashAt?: string) =>
  spawnSync(process.execPath, [...(crashAt ? ["--import", PRELOAD] : []), CLI, "-C", dir, ...args], {
    encoding: "utf8", input: "", env: { ...process.env, NO_COLOR: "1", SOURCE_DATE_EPOCH: "1790000000", ...(crashAt ? { OKB_CRASH_AT: crashAt } : {}) },
  });
const files = (dir: string) => Object.fromEntries(FILES.map((f) => [f, readFileSync(join(dir, f), "utf8")]));

describe("a real okb command killed in the middle of its save", () => {
  const commands: [string, string[]][] = [
    ["class add", ["class", "add", "Probe", "--parent", "Wine"]],
    ["remove", ["remove", "Red wine"]],
  ];
  for (const [name, args] of commands) {
    for (const step of ["marker", "renamed:nodes.jsonl", "renamed:edges.jsonl", "renamed:okb.json", "legacy"]) {
      it(`${name} killed after ${step}: validate passes and the KB is what a whole save makes`, () => {
        const whole = kb();
        const ref = okb(whole, args);
        assert.equal(ref.status, 0, `the reference command failed: ${ref.stdout}${ref.stderr}`);
        const interrupted = kb();
        const killed = okb(interrupted, args, step);
        assert.equal(killed.signal, "SIGKILL", killed.stdout + killed.stderr);
        // `validate` only reads, and it finishes the save first.
        const validate = okb(interrupted, ["validate"]);
        assert.equal(validate.status, okb(whole, ["validate"]).status, validate.stdout + validate.stderr);
        assert.deepEqual(files(interrupted), files(whole));
        const check = okb(interrupted, ["check"]);
        assert.equal(check.status, okb(whole, ["check"]).status, check.stdout + check.stderr);
        assert.deepEqual(readdirSync(interrupted).filter((f) => f.endsWith(".tmp")), []);
        assert.equal(existsSync(join(interrupted, ".okb.saving.tmp")), false);
      });
    }
  }
});
