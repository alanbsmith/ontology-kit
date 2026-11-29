// Pins the `--json` output of every command that has it (issue #158). A renamed or dropped field
// fails here before it reaches a tool that parses the output. Snapshots live in tests/snapshots/;
// rewrite them on purpose with `UPDATE_SNAPSHOTS=1 pnpm test` (see CONTRIBUTING.md, "Snapshot tests").
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import { COMMANDS } from "../src/commands.ts";
import { resolve } from "../src/command-table.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(PKG, "src", "cli.ts");
const SNAPSHOTS = join(PKG, "tests", "snapshots");
const FIXTURE = join(PKG, "examples", "espresso");
const VERSION: string = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version;
const UPDATE = process.env.UPDATE_SNAPSHOTS === "1";

const scratch = mkdtempSync(join(tmpdir(), "okb-snap-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A command line (the words after `okb`) that prints JSON, and what to run first to set it up. */
interface Case {
  /** The command and form: `cq check`, `status`. */
  key: string;
  /** The words after `okb`, without `--json` (the test adds it). */
  args: string[];
  /** Commands (no `--json`) to run in the folder first. */
  setup?: string[][];
  /** Commands run in a copy of the fixture named `old` next to the folder, first. */
  withOld?: boolean;
}

const CASES: Case[] = [
  { key: "status", args: ["status"] },
  { key: "explain", args: ["explain", "class"] },
  { key: "validate", args: ["validate", "--all"] },
  { key: "scope", args: ["scope"] },
  { key: "cq list", args: ["cq", "list"] },
  { key: "cq check", args: ["cq", "check"] },
  { key: "term list", args: ["term", "list"] },
  { key: "show", args: ["show", "Drink"] },
  { key: "review", args: ["review", "--all"] },
  { key: "decision list", args: ["decision", "list"] },
  { key: "export", args: ["export"] },
  { key: "query", args: ["query", '{"traverse":{"from":"Vertex cappuccino","slot":"contains"}}'] },
  { key: "docs", args: ["docs", "--out", "docs/kb"] },
  { key: "source outline", args: ["source", "outline", "house-guide"] },
  { key: "source refresh", args: ["source", "refresh", "--all", "--dry-run"] },
  { key: "quote list", args: ["quote", "list"] },
  { key: "skills install", args: ["skills", "install", "--dir", "<DIR>/skills"] },
  { key: "skills status", args: ["skills", "status", "--dir", "<DIR>/skills"] },
  { key: "drift", args: ["drift", "."] },
  { key: "check", args: ["check"] },
  { key: "diff", args: ["diff", "../old"], setup: [["class", "add", "Syrupy", "--desc", "A drink with syrup"]], withOld: true },
  { key: "release", args: ["release", "1.0.0"] },
  { key: "release verify", args: ["release", "verify"], setup: [["release", "1.0.0"]] },
];

/** Forms whose `run` doesn't mention `emit` in its own source but still print JSON. */
const KNOWN_JSON = ["export"];

const keyOf = (cmd: string, sub?: string) => (sub ? `${cmd} ${sub}` : cmd);

function okb(cwd: string, args: string[]) {
  const env = { ...process.env, SOURCE_DATE_EPOCH: "1790000000", NO_COLOR: "1" };
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Make the output the same on every machine and every release: paths and the okb version. */
function normalize(value: unknown, dir: string): unknown {
  if (typeof value === "string") {
    return value.split(dir).join("<DIR>").split(VERSION).join("<okb-version>");
  }
  if (Array.isArray(value)) return value.map((v) => normalize(v, dir));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v, dir)]));
  return value;
}

describe("--json snapshots", () => {
  it("covers every form that prints JSON", () => {
    const emits = COMMANDS.flatMap((c) => c.forms.filter((f) => f.run && /\bemit(Raw)?\(/.test(f.run.toString())).map((f) => keyOf(c.name, f.sub)));
    const forms = new Set(COMMANDS.flatMap((c) => c.forms.filter((f) => f.run).map((f) => keyOf(c.name, f.sub))));
    const covered = new Set(CASES.map((c) => c.key));
    for (const key of [...emits, ...KNOWN_JSON]) assert.ok(covered.has(key), `'okb ${key}' prints JSON but has no case in tests/json-snapshots.test.ts. Add one and run UPDATE_SNAPSHOTS=1.`);
    for (const key of covered) assert.ok(forms.has(key), `'${key}' is not a command form; remove its case.`);
    for (const c of CASES) {
      const { cmd, form } = resolve(COMMANDS, c.args.map((a) => a));
      assert.equal(keyOf(cmd.name, form.sub), c.key, `args for '${c.key}' reach another form`);
    }
  });

  it("has no snapshot without a case", () => {
    const files = existsSync(SNAPSHOTS) ? readdirSync(SNAPSHOTS) : [];
    const expected = new Set(CASES.map((c) => `${c.key.replaceAll(" ", "-")}.json`));
    for (const f of files) assert.ok(expected.has(f), `tests/snapshots/${f} has no case; delete it.`);
  });

  for (const c of CASES) {
    it(`okb ${c.args.join(" ")} --json`, () => {
      const dir = mkdtempSync(join(scratch, "case-"));
      const kb = join(dir, "kb");
      cpSync(FIXTURE, kb, { recursive: true });
      if (c.withOld) cpSync(FIXTURE, join(dir, "old"), { recursive: true });
      // The espresso source document lives in its tutorial sources; a registered source needs its file in place.
      for (const s of c.setup ?? []) {
        const r = okb(kb, s);
        assert.equal(r.code, 0, `setup 'okb ${s.join(" ")}' failed: ${r.err}${r.out}`);
      }
      const args = c.args.map((a) => a.replace("<DIR>", dir));
      const r = okb(kb, [...args, "--json"]);
      assert.ok(r.out.trim(), `no output (exit ${r.code}): ${r.err}`);
      const actual = normalize(JSON.parse(r.out), dir);
      const text = JSON.stringify(actual, null, 2) + "\n";
      const file = join(SNAPSHOTS, `${c.key.replaceAll(" ", "-")}.json`);
      if (UPDATE) {
        mkdirSync(SNAPSHOTS, { recursive: true });
        writeFileSync(file, text);
        return;
      }
      assert.ok(existsSync(file), `No snapshot for 'okb ${c.key}'. Run UPDATE_SNAPSHOTS=1 pnpm test and commit tests/snapshots/.`);
      assert.deepEqual(actual, JSON.parse(readFileSync(file, "utf8")), `'okb ${c.key} --json' no longer matches tests/snapshots/${c.key.replaceAll(" ", "-")}.json. If the change is intended, run UPDATE_SNAPSHOTS=1 pnpm test and commit the new snapshot.`);
    });
  }
});
