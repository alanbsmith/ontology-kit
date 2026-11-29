import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createServer, type ServerOptions } from "../src/server.ts";
import { LUMEN, lumen, okb, tempDir } from "./helpers.ts";

const PKG = path.join(import.meta.dirname, "..");
const ListResult = z.looseObject({ resultType: z.string(), skills: z.array(z.looseObject({ uri: z.string(), frontmatter: z.looseObject({ name: z.string() }), resources: z.array(z.looseObject({ uri: z.string(), digest: z.string(), size: z.number() })) })) });
const GetResult = z.looseObject({ resultType: z.string(), skill: z.looseObject({ uri: z.string() }) });

async function connect(options: ServerOptions) {
  const server = createServer(lumen(), options);
  const client = new Client({ name: "skills-test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const list = async () => ListResult.parse(await client.request({ method: "skills/list", params: {} }, ListResult));
  return { client, list };
}

/** A copy of the Lumen folder whose skills/ folder is replaced by `files` (path under skills/ → text). */
function kbWith(files: Record<string, string>): string {
  const dir = tempDir("okb-mcp-skills-");
  cpSync(LUMEN, dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(dir, "skills", rel);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, text);
  }
  return dir;
}
const skillMd = (name: string, extra = "") => `---\nname: ${name}\ndescription: A test skill that is long enough to be a real description.\n${extra}---\n\n# Body\n`;

test("skills/list serves the bundled skill and the KB's own, with a manifest of every file", async () => {
  const { client, list } = await connect({ skills: { root: LUMEN } });
  assert.ok(client.getServerCapabilities()?.extensions?.["io.modelcontextprotocol/skills"]);
  const { skills } = await list();
  assert.deepEqual(skills.map((s) => s.frontmatter.name), ["choosing-a-component", "query-kb"]);
  const own = skills[0]!;
  assert.equal(own.uri, "skill://choosing-a-component/SKILL.md");
  assert.deepEqual(own.resources.map((r) => r.uri), ["skill://choosing-a-component/SKILL.md", "skill://choosing-a-component/references/comparison.md"]);
  await client.close();
});

test("skills/get returns one skill, and an unknown URI is invalid params", async () => {
  const { client } = await connect({ skills: { root: LUMEN } });
  const got = GetResult.parse(await client.request({ method: "skills/get", params: { uri: "skill://query-kb/SKILL.md" } }, GetResult));
  assert.equal(got.skill.uri, "skill://query-kb/SKILL.md");
  await assert.rejects(client.request({ method: "skills/get", params: { uri: "skill://nope/SKILL.md" } }, GetResult), /-32602|No skill/);
  await client.close();
});

test("resources/read returns the file, and every digest and size match the file's bytes", async () => {
  const { client, list } = await connect({ skills: { root: LUMEN } });
  for (const skill of (await list()).skills) {
    for (const r of skill.resources) {
      const { contents } = await client.readResource({ uri: r.uri });
      const text = (contents[0] as { text: string }).text;
      const bytes = Buffer.from(text, "utf8");
      assert.equal(r.size, bytes.length, r.uri);
      assert.equal(r.digest, `sha256:${createHash("sha256").update(bytes).digest("hex")}`, r.uri);
    }
  }
  // The bundled skill's digest is that of the file on disk.
  const query = (await list()).skills.find((s) => s.frontmatter.name === "query-kb")!;
  const disk = readFileSync(path.join(PKG, "skills", "query-kb", "SKILL.md"));
  assert.equal(query.resources[0]!.digest, `sha256:${createHash("sha256").update(disk).digest("hex")}`);
  const read = await client.readResource({ uri: "skill://choosing-a-component/references/comparison.md" });
  assert.match((read.contents[0] as { text: string }).text, /Comparison notes/);
  await client.close();
});

test("listings are identical across two server starts", async () => {
  const one = await connect({ skills: { root: LUMEN } });
  const two = await connect({ skills: { root: LUMEN } });
  assert.deepEqual(await one.list(), await two.list());
  await one.client.close();
  await two.client.close();
});

test("by default only the bundled skill is served", async () => {
  const { client, list } = await connect({});
  assert.deepEqual((await list()).skills.map((s) => s.frontmatter.name), ["query-kb"]);
  await client.close();
});

test("skills: false advertises no skills capability and answers no skills request", async () => {
  const { client } = await connect({ skills: false });
  assert.equal(client.getServerCapabilities()?.extensions?.["io.modelcontextprotocol/skills"], undefined);
  await assert.rejects(client.request({ method: "skills/list", params: {} }, ListResult), /Method not found|-32601/);
  await client.close();
});

test("an invalid skill stops the server at startup, with the folder and the problem", () => {
  const start = (files: Record<string, string>) => () => createServer(lumen(), { skills: { root: kbWith(files) } });
  const bad = (re: RegExp) => ({ name: "OkbMcpError", message: re });
  assert.throws(start({ "wrong-name/SKILL.md": skillMd("other-name") }), bad(/"other-name", but its folder is "wrong-name"/));
  assert.throws(start({ "no-file/notes.md": "x" }), bad(/no-file has no SKILL\.md/));
  assert.throws(start({ "plain/SKILL.md": "# No frontmatter" }), bad(/must start with a frontmatter block/));
  assert.throws(start({ "Bad_Name/SKILL.md": skillMd("Bad_Name") }), bad(/lowercase letters/));
  assert.throws(start({ "big/SKILL.md": skillMd("big") + "x".repeat(100_000) }), bad(/limit is 100000/));
  assert.throws(start({ "no-desc/SKILL.md": "---\nname: no-desc\n---\n" }), bad(/needs a `name` and a `description`/));
  assert.throws(start({ "query-kb/SKILL.md": skillMd("query-kb") }), bad(/name of a skill the server bundles/));
});

test("a KB's skills folder doesn't bother okb validate", () => {
  const dir = kbWith({});
  okb(dir, "validate"); // throws if okb fails
  okb(dir, "check");
});

test("the CLI serves skills by default, --no-skills serves none, and a bad skill exits with its message", async () => {
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { spawnSync } = await import("node:child_process");
  const cli = path.join(PKG, "src", "cli.ts");
  for (const [flags, expected] of [[[], true], [["--no-skills"], false]] as const) {
    const client = new Client({ name: "cli-test", version: "0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, LUMEN, ...flags], cwd: PKG }));
    try {
      assert.equal(client.getServerCapabilities()?.extensions?.["io.modelcontextprotocol/skills"] !== undefined, expected);
      if (expected) assert.equal((await client.request({ method: "skills/list", params: {} }, ListResult)).skills.length, 2);
    } finally {
      await client.close();
    }
  }
  const r = spawnSync(process.execPath, [cli, kbWith({ "wrong-name/SKILL.md": skillMd("other") })], { encoding: "utf8", input: "", timeout: 10_000 });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /"other", but its folder is "wrong-name"/);
  assert.equal(spawnSync(process.execPath, [cli, kbWith({ "wrong-name/SKILL.md": skillMd("other") }), "--no-skills"], { encoding: "utf8", input: "", timeout: 10_000 }).status, 0);
});
