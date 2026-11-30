import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";
import { LUMEN, lumen } from "./helpers.ts";

const ROOT = path.join(import.meta.dirname, "..");
const SKILL = readFileSync(path.join(ROOT, "skills", "query-kb", "SKILL.md"), "utf8");

/** What an agent sees: the tools the server registers (all six, with read_source on) and the arguments they take. */
async function serverTools(): Promise<{ names: string[]; args: Set<string> }> {
  const server = createServer(lumen(), { evidence: "full", readSource: { root: LUMEN } });
  const client = new Client({ name: "skill-test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  const args = new Set(tools.flatMap((t) => Object.keys((t.inputSchema.properties ?? {}) as object)));
  return { names: tools.map((t) => t.name).sort(), args };
}

/**
 * What is wrong with a skill text next to the server's tools. A tool the skill names is any backticked snake_case
 * word, or the first backticked word of a numbered step in "Pick the tool" (that is how it names `find` and `get`).
 * A parameter the skill names is a backticked word followed by a colon or a bracket in that section's steps.
 */
function problems(skill: string, tools: { names: string[]; args: Set<string> }): string[] {
  const steps = (/## 1\. Pick the tool\n([\s\S]*?)\n## /.exec(skill)?.[1] ?? "").split("\n").filter((l) => /^\d\. /.test(l));
  const named = new Set([
    ...[...skill.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!),
    ...steps.flatMap((l) => /\*\*`([a-z_]+)`/.exec(l)?.[1] ?? []),
  ]);
  const out: string[] = [];
  for (const n of named) if (!tools.names.includes(n)) out.push(`the skill names \`${n}\`, which is not a tool of the server`);
  for (const n of tools.names) if (!named.has(n) && !skill.includes(`\`${n}\``)) out.push(`the server's tool \`${n}\` is not in the skill`);
  for (const l of steps) for (const m of l.matchAll(/`(query|class|where|allows|type|direction|depth|about|modality)`/g)) {
    if (!tools.args.has(m[1]!)) out.push(`the skill names the argument \`${m[1]}\`, which no tool takes`);
  }
  return out;
}

test("the skill names exactly the server's tools", async () => {
  const tools = await serverTools();
  assert.deepEqual(tools.names, ["describe_ontology", "find", "get", "list_rules", "read_source", "traverse"]);
  assert.deepEqual(problems(SKILL, tools), []);
});

test("a renamed, removed or invented tool is caught", async () => {
  const tools = await serverTools();
  // The server renamed describe_ontology; the skill still says the old name.
  const renamed = { ...tools, names: tools.names.map((n) => (n === "describe_ontology" ? "describe_kb" : n)) };
  assert.match(problems(SKILL, renamed).join("\n"), /names `describe_ontology`.*not a tool/);
  assert.match(problems(SKILL, renamed).join("\n"), /`describe_kb` is not in the skill/);
  // The skill names a tool that does not exist.
  assert.match(problems(SKILL.replace(/`list_rules`/g, "`list_policies`"), tools).join("\n"), /names `list_policies`/);
  // The skill leaves a tool out.
  assert.match(problems(SKILL.replace(/`traverse`/g, "`walk`"), tools).join("\n"), /`traverse` is not in the skill/);
  // A single-word tool renamed in the server.
  const find2 = { ...tools, names: tools.names.map((n) => (n === "find" ? "search" : n)) };
  assert.match(problems(SKILL, find2).join("\n"), /names `find`/);
  // An argument that no tool takes.
  assert.match(problems(SKILL,{ ...tools, args: new Set([...tools.args].filter((a) => a !== "about")) }).join("\n"), /argument `about`/);
});

test("the skill's frontmatter and version line match the package", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.match(SKILL, /^---\nname: query-kb\ndescription: .{40,}\n---\n/);
  assert.equal(/^\*\*Version (\S+?)\.\*\*/m.exec(SKILL)?.[1], pkg.version);
  assert.ok(pkg.files.includes("skills"), "the skill ships in the package");
});
