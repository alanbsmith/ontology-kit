import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const PKG = path.join(import.meta.dirname, "..");

test("the reader package's internals aren't importable, so the MCP package can only use what the reader exports", () => {
  for (const deep of ["@ontology-kit/reader/src/model.ts", "@ontology-kit/reader/src/layout.ts", "@ontology-kit/reader/dist/index.js"]) {
    assert.throws(() => import.meta.resolve(deep), (e: NodeJS.ErrnoException) => e.code === "ERR_PACKAGE_PATH_NOT_EXPORTED", deep);
  }
  assert.doesNotThrow(() => import.meta.resolve("@ontology-kit/reader"));
});

test("no source file of the MCP package imports a deep path of the reader package", () => {
  const files = readdirSync(path.join(PKG, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length > 5);
  for (const f of files) {
    const text = readFileSync(path.join(PKG, "src", f), "utf8");
    assert.doesNotMatch(text, /["']@ontology-kit\/reader\/[^"']*["']/, f);
    assert.doesNotMatch(text, /["'](?:\.\.\/)+reader\/[^"']*["']/, f);
  }
});

test("the build compiles against the reader's published declarations (dist), not its sources", () => {
  const build = JSON.parse(readFileSync(path.join(PKG, "tsconfig.build.json"), "utf8")) as { compilerOptions: { paths: Record<string, string[]>; customConditions: string[] } };
  assert.deepEqual(build.compilerOptions.paths["@ontology-kit/reader"], ["../reader/dist/index.d.ts"]);
  assert.deepEqual(build.compilerOptions.customConditions, []);
  const scripts = (JSON.parse(readFileSync(path.join(PKG, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  assert.match(scripts.build!, /^pnpm --filter @ontology-kit\/reader run build && /);
});
