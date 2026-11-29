// okb query (issue #184): the same one-key JSON object okb cq answer stores, run from the terminal.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(PKG, "src", "cli.ts");

describe("okb query", () => {
  let dir: string;
  const okb = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "okb-query-"));
    cpSync(join(PKG, "examples", "wine"), dir, { recursive: true });
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("prints a readable list, and {kind, hits} under --json", () => {
    const q = '{"find":{"class":"Wine","where":{"color":"red"}}}';
    const text = okb("query", q);
    assert.equal(text.code, 0, text.err);
    assert.deepEqual(text.out.trim().split("\n"), ["Chateau Morgon Beaujolais", "Sterling Vineyards Merlot"]);
    const json = JSON.parse(okb("query", q, "--json").out);
    assert.equal(json.kind, "find");
    assert.deepEqual(json.hits.map((h: { name: string }) => h.name), ["Chateau Morgon Beaujolais", "Sterling Vineyards Merlot"]);
    assert.equal(okb("query", q, "--json").out, okb("query", q, "--json").out, "the same bytes every time");
  });

  it("runs all three shapes", () => {
    assert.match(okb("query", '{"traverse":{"from":"Chateau Morgon","slot":"produces"}}').out, /Chateau Morgon Beaujolais/);
    assert.match(okb("query", '{"slots":{"of":"RedWine"}}').out, /tanninLevel/);
  });

  it("a query that works here is stored by okb cq answer unchanged, and cq check passes", () => {
    const q = '{"traverse":{"from":"Chateau Morgon","slot":"produces"}}';
    assert.equal(okb("query", q).code, 0);
    assert.equal(okb("cq", "add", "What does Chateau Morgon produce?").code, 0);
    const n = JSON.parse(okb("cq", "list", "--json").out).at(-1).number ?? JSON.parse(okb("cq", "list", "--json").out).length;
    const a = okb("cq", "answer", String(n), "--query", q, "--expect", "Chateau Morgon Beaujolais");
    assert.equal(a.code, 0, a.err);
    const check = okb("cq", "check", "--json");
    const mine = JSON.parse(check.out).find((r: { actual?: string[] }) => r.actual?.includes("Chateau Morgon Beaujolais") && r.actual.length === 1);
    assert.equal(mine?.status, "pass");
  });

  it("fails with exit code 2 and a message for bad JSON, a bad shape and an unknown name", () => {
    for (const [q, msg] of [["{nope", /isn't valid JSON/], ['{"find":{"class":"Wine"},"slots":{"of":"Wine"}}', /one key/], ['{"find":{"class":"Nope"}}', /No Class named 'Nope'/]] as const) {
      const r = okb("query", q);
      assert.equal(r.code, 2, q);
      assert.match(r.err, msg);
    }
    assert.equal(okb("query").code, 2);
  });
});
