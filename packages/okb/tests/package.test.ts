import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

/**
 * Packs @ontology-kit/reader, @ontology-kit/okb, the unscoped ontology-kit wrapper and @ontology-kit/mcp, installs the
 * tarballs into a temp folder and runs the installed `okb` and `okb-mcp`, the way a user who never cloned the repo would.
 * Nothing is published. The yaml dependency is packed from this workspace's own copy; the MCP server's dependencies (the
 * MCP SDK and zod) come from npm's cache or registry, so the first run needs a network.
 */
const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const WRAPPER = join(dirname(PKG), "ontology-kit");
const READER = join(dirname(PKG), "reader");
const MCP = join(dirname(PKG), "mcp");
const SKIP = process.env.OKB_SKIP_PACKAGE_TEST ? "OKB_SKIP_PACKAGE_TEST is set" : false;

const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string =>
  execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

describe("published packages", { skip: SKIP }, () => {
  let work = "";
  let install = "";
  let readerFiles: string[] = [];
  let okbFiles: string[] = [];
  let wrapperFiles: string[] = [];
  let mcpFiles: string[] = [];
  const okb = (...args: string[]): string => run(join(install, "node_modules", ".bin", "okb"), args, cwd);
  let cwd = "";

  before(() => {
    work = mkdtempSync(join(tmpdir(), "okb-package-test-"));
    const tarballs = join(work, "tarballs");
    mkdirSync(tarballs);
    // `pnpm pack` swaps the wrapper's workspace:* range for the real version; its prepack builds dist/.
    for (const dir of [READER, PKG, WRAPPER, MCP]) run("pnpm", ["pack", "--pack-destination", tarballs], dir);
    const yamlDir = dirname(createRequire(import.meta.url).resolve("yaml/package.json"));
    run("npm", ["pack", yamlDir, "--pack-destination", tarballs], work);
    const names = readdirSync(tarballs);
    const find = (re: RegExp) => join(tarballs, names.find((n) => re.test(n)) as string);
    const files = (tgz: string) => run("tar", ["-tzf", tgz], work).split("\n").filter(Boolean).map((f) => f.replace(/^package\//, ""));
    readerFiles = files(find(/^ontology-kit-reader-/));
    okbFiles = files(find(/^ontology-kit-okb-/));
    wrapperFiles = files(find(/^ontology-kit-\d/));
    mcpFiles = files(find(/^ontology-kit-mcp-/));

    install = join(work, "install");
    cwd = install;
    mkdirSync(install);
    writeFileSync(join(install, "package.json"), '{"name":"install-test","private":true}\n');
    run("npm", ["install", "--prefer-offline", "--omit=optional", "--no-audit", "--no-fund", "--loglevel=error",
      find(/^ontology-kit-reader-/), find(/^ontology-kit-okb-/), find(/^ontology-kit-\d/), find(/^ontology-kit-mcp-/), find(/^yaml-/)], install);
  });

  after(() => rmSync(work, { recursive: true, force: true }));

  it("ships dist, the compiled meta-KB, the JSON Schema files, skills and bin, and nothing else", () => {
    for (const f of ["package.json", "README.md", "LICENSE", "bin/okb.js", "dist/cli.js", "dist/metakb.js",
      "meta-kb/data/nodes.json", "meta-kb/data/edges.json", "schema/node.schema.json", "schema/edge.schema.json", "schema/okb.schema.json", "templates/okb-check.yml", "templates/pull_request_template.md", "skills/ontology-coach/SKILL.md"]) {
      assert.ok(okbFiles.includes(f), `${f} is in the tarball`);
    }
    for (const f of okbFiles.filter((f) => f !== "templates/okb-check.yml")) {
      assert.match(f, /^(package\.json|README\.md|LICENSE|bin\/|dist\/|meta-kb\/data\/|schema\/|skills\/|templates\/)/, `unexpected file ${f}`);
      assert.doesNotMatch(f, /(^|\/)(tests|examples|docs|site|sources)\/|\.ya?ml$|\.pdf$|(?<!\.d)\.ts$|\.map$/, `unwanted file ${f}`);
    }
    assert.ok(!okbFiles.includes("dist/gendocs.js"), "the docs generator stays out of the package");
    assert.ok(!okbFiles.some((f) => /^dist\/(model|relationships|errors|format)\./.test(f)), "the reader lives in @ontology-kit/reader, not in okb");
  });

  it("ships the reader package as compiled code and declarations, with no meta-KB, YAML, tests or CLI", () => {
    for (const f of ["package.json", "README.md", "LICENSE", "dist/index.js", "dist/index.d.ts", "dist/model.js", "dist/model.d.ts", "dist/registry.js"]) {
      assert.ok(readerFiles.includes(f), `${f} is in the tarball`);
    }
    for (const f of readerFiles) {
      assert.match(f, /^(package\.json|README\.md|LICENSE|dist\/)/, `unexpected file ${f}`);
      assert.doesNotMatch(f, /(^|\/)(tests|fixtures|meta-kb|skills|bin)\/|\.ya?ml$|(?<!\.d)\.ts$|\.map$|cli\.|metakb\./, `unwanted file ${f}`);
    }
    const installedReader = JSON.parse(readFileSync(join(install, "node_modules", "@ontology-kit", "reader", "package.json"), "utf8"));
    assert.equal(installedReader.exports["."].default, "./dist/index.js", "the packed exports point at dist");
  });

  it("ships the wrapper as a bin, README and LICENSE only, at the same version", () => {
    assert.deepEqual(wrapperFiles.sort(), ["LICENSE", "README.md", "bin/okb.js", "package.json"]);
    const read = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(read(WRAPPER).version, read(PKG).version);
    assert.equal(read(READER).version, read(PKG).version);
    assert.equal(read(PKG).dependencies["@ontology-kit/reader"], "workspace:*");
    const installedOkb = JSON.parse(readFileSync(join(install, "node_modules", "@ontology-kit", "okb", "package.json"), "utf8"));
    assert.equal(installedOkb.dependencies["@ontology-kit/reader"], read(PKG).version);
    assert.equal(installedOkb.exports["./format"], undefined, "okb has no format subpath");
    assert.equal(read(READER).private, undefined, "the reader package is publishable");
    assert.equal(read(READER).engines.node, ">=24");
    assert.equal(read(WRAPPER).dependencies["@ontology-kit/okb"], "workspace:*");
    const installed = JSON.parse(readFileSync(join(install, "node_modules", "ontology-kit", "package.json"), "utf8"));
    assert.equal(installed.dependencies["@ontology-kit/okb"], read(PKG).version);
    assert.equal(read(PKG).private, undefined, "okb is publishable");
    assert.equal(read(PKG).engines.node, ">=24");
    assert.equal(read(WRAPPER).engines.node, ">=24");
  });

  it("runs the installed okb: version, init, validate and export", () => {
    const pkgVersion = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version;
    assert.match(okb("version"), new RegExp(`^okb ${pkgVersion.replace(/\./g, "\\.")} · meta-KB \\d+\\.\\d+\\.\\d+`));
    okb("init", "my-ontology");
    const dir = join(install, "my-ontology");
    for (const f of ["okb.json", "nodes.jsonl", "edges.jsonl"]) assert.ok(existsSync(join(dir, f)), f);
    cwd = dir; // okb finds the ontology from the folder it runs in
    assert.match(okb("validate"), /./);
    const out = join(install, "export.json");
    okb("export", "--out", out);
    cwd = install;
    assert.equal(JSON.parse(readFileSync(out, "utf8")).format, "okb-export/2");
  });

  it("runs the same okb through the unscoped ontology-kit package", () => {
    const viaWrapper = run(join(install, "node_modules", ".bin", "okb"), ["version"], install);
    assert.equal(viaWrapper, okb("version"));
    // The wrapper's own bin file, run directly the way `npx ontology-kit` does.
    const bin = join(install, "node_modules", "ontology-kit", "bin", "okb.js");
    assert.equal(run(process.execPath, [bin, "version"], install), okb("version"));
  });

  it("reads through the installed reader package, and okb has no format path of its own", () => {
    const script = `import { Ontology } from "@ontology-kit/reader";
      const ont = Ontology.load("./my-ontology");
      console.log(ont.manifest.format);
      await import("@ontology-kit/okb/format").then(() => console.log("imported"), (e) => console.log(e.code));`;
    const out = run(process.execPath, ["--input-type=module", "-e", script], install).trim().split("\n");
    assert.deepEqual(out, ["okb-lpg/3", "ERR_PACKAGE_PATH_NOT_EXPORTED"]);
    const dir = join(install, "node_modules", "@ontology-kit");
    assert.ok(existsSync(join(dir, "reader", "dist", "index.js")));
    assert.ok(!existsSync(join(dir, "okb", "node_modules", "@ontology-kit")), "okb uses the one installed reader package");
  });

  it("runs the compiled sources, not the TypeScript ones", () => {
    const pkgDir = join(install, "node_modules", "@ontology-kit", "okb");
    assert.ok(existsSync(join(pkgDir, "dist", "cli.js")));
    assert.ok(!existsSync(join(pkgDir, "src")));
  });

  it("installs the packaged skills from the installed copy, linked or copied, at the installed version", () => {
    const pkgDir = join(install, "node_modules", "@ontology-kit", "okb");
    const meta = okb("version").match(/meta-KB (\S+)/)![1];
    const skillsDir = join(work, "skills");
    assert.match(okb("skills", "install", "--dir", skillsDir), /ontology-coach: linked/);
    assert.equal(realpathSync(join(skillsDir, "ontology-coach")), realpathSync(join(pkgDir, "skills", "ontology-coach")));
    assert.match(okb("skills", "status", "--dir", skillsDir), new RegExp(`ontology-review +linked to this okb, version ${meta.replace(/\./g, "\\.")}`));
    for (const n of ["ontology-coach", "ontology-review", "ontology-maintainer", "ontology-signoff", "build-domain-kb-from-docs"]) {
      assert.match(readFileSync(join(skillsDir, n, "SKILL.md"), "utf8"), new RegExp(`^\\*\\*Version ${meta.replace(/\./g, "\\.")}\\.\\*\\*`, "m"));
    }
    const copies = join(work, "skill-copies");
    okb("skills", "install", "--copy", "--dir", copies);
    assert.match(okb("skills", "status", "--dir", copies), /a copy of this okb's skill/);
  });

  it("ships the MCP server as compiled code and a bin, at the same version, with the reader as a normal dependency", () => {
    for (const f of ["package.json", "README.md", "LICENSE", "bin/okb-mcp.js", "dist/cli.js", "dist/index.js", "dist/index.d.ts", "skills/query-kb/SKILL.md"]) {
      assert.ok(mcpFiles.includes(f), `${f} is in the tarball`);
    }
    for (const f of mcpFiles) {
      assert.match(f, /^(package\.json|README\.md|LICENSE|bin\/|dist\/|skills\/)/, `unexpected file ${f}`);
      assert.doesNotMatch(f, /(^|\/)(tests|fixtures|examples|src)\/|(?<!\.d)\.ts$|\.map$/, `unwanted file ${f}`);
    }
    const read = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(read(MCP).version, read(PKG).version);
    assert.equal(read(MCP).private, undefined, "the MCP server is publishable");
    assert.equal(read(MCP).engines.node, ">=24");
    assert.equal(read(MCP).dependencies["@ontology-kit/reader"], "workspace:*");
    const installed = JSON.parse(readFileSync(join(install, "node_modules", "@ontology-kit", "mcp", "package.json"), "utf8"));
    assert.equal(installed.dependencies["@ontology-kit/reader"], read(PKG).version);
    assert.ok(!existsSync(join(install, "node_modules", "@ontology-kit", "mcp", "src")), "the installed server runs the compiled code");
  });

  it("serves the wine example through the installed okb-mcp: five tools, and read_source only when asked", () => {
    const wine = join(work, "wine");
    cpSync(join(PKG, "examples", "wine"), wine, { recursive: true });
    // An MCP client from the SDK the server depends on, run from the install folder so it resolves the installed copy.
    const script = `import { Client } from "@modelcontextprotocol/sdk/client/index.js";
      import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
      const session = async (...extra) => {
        const client = new Client({ name: "package-test", version: "0" });
        await client.connect(new StdioClientTransport({ command: "./node_modules/.bin/okb-mcp", args: [${JSON.stringify(wine)}, ...extra], stderr: "ignore" }));
        return client;
      };
      const out = {};
      const plain = await session();
      out.tools = (await plain.listTools()).tools.map((t) => t.name).sort();
      const described = await plain.callTool({ name: "describe_ontology", arguments: {} });
      out.described = { isError: Boolean(described.isError), text: described.content[0].text };
      await plain.close();
      const withSource = await session("--read-source");
      out.withSource = (await withSource.listTools()).tools.map((t) => t.name).sort();
      await withSource.close();
      console.log(JSON.stringify(out));`;
    const out = JSON.parse(run(process.execPath, ["--input-type=module", "-e", script], install));
    assert.deepEqual(out.tools, ["describe_ontology", "find", "get", "list_rules", "traverse"]);
    assert.ok(!out.tools.includes("read_source"), "read_source is off by default");
    assert.equal(out.described.isError, false);
    assert.match(out.described.text, /\S/);
    assert.deepEqual(out.withSource, ["describe_ontology", "find", "get", "list_rules", "read_source", "traverse"]);
  });

  it("checks the wine example's competency questions through the installed okb-mcp", () => {
    const wine = join(work, "wine");
    cpSync(join(PKG, "examples", "wine"), wine, { recursive: true });
    const out = run(join(install, "node_modules", ".bin", "okb-mcp"), ["check", wine], install);
    assert.match(out, /^6\. Which wines does a given winery produce\?: pass \(Chateau Morgon Beaujolais\)$/m);
    assert.doesNotMatch(out, /: fail|can't/);
  });

  it("lists and installs the bundled skills through the installed okb-mcp", () => {
    const bin = join(install, "node_modules", ".bin", "okb-mcp");
    const listed = run(bin, ["skills"], install);
    assert.match(listed, /^query-kb \(bundled\): 1 file, /m);
    const skillsDir = join(work, "installed-skills");
    const out = run(bin, ["skills", "install", "--copy", "--dir", skillsDir], install);
    assert.match(out, /query-kb: copied/);
    assert.ok(existsSync(join(skillsDir, "query-kb", "SKILL.md")));
    assert.match(run(bin, ["skills", "status", "--dir", skillsDir], install), /query-kb: up to date/);
  });

  it("explains how to read a PDF when pdfjs-dist is not installed", () => {
    const pkgDir = join(install, "node_modules", "@ontology-kit", "okb");
    writeFileSync(join(install, "fake.pdf"), "not really a pdf");
    const script = `import { loadPages } from ${JSON.stringify(join(pkgDir, "dist", "quotes.js"))};
      await loadPages("fake.pdf").then(() => console.log("no error"), (e) => console.log(e.message));`;
    // A PATH holding only node, so there is no pdftotext either.
    const nodeOnly = join(work, "node-only");
    mkdirSync(nodeOnly);
    run("ln", ["-s", process.execPath, join(nodeOnly, "node")], work);
    const out = run(join(nodeOnly, "node"), ["--input-type=module", "-e", script], install, { ...process.env, PATH: nodeOnly });
    assert.match(out, /Reading PDFs needs either the `pdftotext` command/);
  });
});
