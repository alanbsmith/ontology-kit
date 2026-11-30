import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { LUMEN, syntheticFolder, tempDir } from "./helpers.ts";

const ROOT = path.join(import.meta.dirname, "..");

async function connect(...flags: string[]): Promise<Client> {
  return connectTo(LUMEN, ...flags);
}

async function connectTo(folder: string, ...flags: string[]): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "src", "cli.ts"), folder, ...flags], cwd: ROOT }));
  return client;
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!).text;

test("serves five tools over stdio and answers a call", async () => {
  const client = await connect();
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["describe_ontology", "find", "get", "list_rules", "traverse"]);
    assert.ok(tools.every((t) => (t.description ?? "").length > 40));
    const res = await client.callTool({ name: "get", arguments: { name: "Modal" } });
    assert.notEqual(res.isError, true);
    assert.match(text(res), /Modals must trap focus while open/);
  } finally {
    await client.close();
  }
});

test("a bad name comes back as a tool error the model can act on", async () => {
  const client = await connect();
  try {
    const res = await client.callTool({ name: "get", arguments: { name: "Hovercraft" } });
    assert.equal(res.isError, true);
    assert.match(text(res), /Nothing named "Hovercraft"/);
  } finally {
    await client.close();
  }
});

test("exits with a message when the folder isn't an ontology", async () => {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, [path.join(ROOT, "src", "cli.ts"), tempDir()], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /No ontology found/);
});

test("--quotes none: results carry no quote and the tool descriptions don't promise one", async () => {
  const client = await connect("--quotes", "none");
  try {
    const { tools } = await client.listTools();
    const descriptions = tools.map((t) => t.description ?? "").join("\n");
    assert.doesNotMatch(descriptions, /verbatim|quote/i);
    const res = await client.callTool({ name: "get", arguments: { name: "SegmentedControl" } });
    assert.match(text(res), /Segmented Controls must not be used for navigation between pages/);
    assert.doesNotMatch(text(res), /“|Use Tabs for that|source:/);
  } finally {
    await client.close();
  }
});

test("--quotes locator: descriptions say where, results give locations", async () => {
  const client = await connect("--quotes=locator");
  try {
    const { tools } = await client.listTools();
    const get = tools.find((t) => t.name === "get")!;
    assert.match(get.description ?? "", /where in the source documents/);
    assert.doesNotMatch(get.description ?? "", /verbatim/);
    const res = await client.callTool({ name: "list_rules", arguments: { about: "Modal" } });
    assert.match(text(res), /source: Modal › Accessibility, line 16/);
    assert.doesNotMatch(text(res), /“/);
  } finally {
    await client.close();
  }
});

test("default keeps quotes, and an unknown --quotes mode is refused", async () => {
  const client = await connect();
  try {
    const { tools } = await client.listTools();
    assert.match(tools.find((t) => t.name === "list_rules")?.description ?? "", /verbatim quote/);
  } finally {
    await client.close();
  }
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, [path.join(ROOT, "src", "cli.ts"), LUMEN, "--quotes", "some"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--quotes must be one of full, locator, none, not "some"/);
});

test("unverified rules are held back by default, and --include-unverified serves them", async () => {
  {
    const dir = syntheticFolder();
    const strict = await connectTo(dir);
    try {
      const res = await strict.callTool({ name: "list_rules", arguments: {} });
      assert.match(text(res), /Books should have an author/);
      assert.doesNotMatch(text(res), /must always have a genre|never prose|may have a genre/);
    } finally {
      await strict.close();
    }
    const open = await connectTo(dir, "--include-unverified");
    try {
      const res = await open.callTool({ name: "list_rules", arguments: {} });
      assert.match(text(res), /4 rules:/);
      assert.match(text(res), /must always have a genre.*verification: overreach/);
    } finally {
      await open.close();
    }
  }
});

test("the operator is told, on stderr, how much was held back", async () => {
  const { spawnSync } = await import("node:child_process");
  {
    const dir = syntheticFolder();
    const cli = path.join(ROOT, "src", "cli.ts");
    // stdin closes immediately, so the server exits once it has started.
    const held = spawnSync(process.execPath, [cli, dir], { encoding: "utf8", input: "", timeout: 10_000 });
    assert.match(held.stderr, /holding back 3 unverified rules and 1 link they justify\. Use --include-unverified/);
    const open = spawnSync(process.execPath, [cli, dir, "--include-unverified"], { encoding: "utf8", input: "", timeout: 10_000 });
    assert.doesNotMatch(open.stderr, /holding back/);
    const clean = spawnSync(process.execPath, [cli, LUMEN], { encoding: "utf8", input: "", timeout: 10_000 });
    assert.doesNotMatch(clean.stderr, /holding back/);
  }
});

test("--snapshot-id and --snapshot-version serve the eval-kit://snapshot resource", async () => {
  const client = await connect("--snapshot-id", "lumen-demo", "--snapshot-version", "2026-01-01");
  try {
    assert.ok(client.getServerCapabilities()?.resources);
    const { resources } = await client.listResources();
    assert.deepEqual(resources.map((r) => r.uri), ["eval-kit://snapshot"]);
    const { contents } = await client.readResource({ uri: "eval-kit://snapshot" });
    assert.deepEqual(JSON.parse((contents[0] as { text: string }).text), { id: "lumen-demo", version: "2026-01-01" });
    // Not a tool: the model never sees it.
    const { tools } = await client.listTools();
    assert.ok(!tools.some((t) => /snapshot/i.test(t.name)));
  } finally {
    await client.close();
  }
});

test("without the snapshot flags there are no resources; one flag alone is refused", async () => {
  const client = await connect("--skills", "none"); // skill files are resources too, so turn them off
  try {
    assert.equal(client.getServerCapabilities()?.resources, undefined);
  } finally {
    await client.close();
  }
  const { spawnSync } = await import("node:child_process");
  for (const flags of [["--snapshot-id", "lumen-demo"], ["--snapshot-version", "1"], ["--snapshot-id", "", "--snapshot-version", "1"]]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, "src", "cli.ts"), LUMEN, ...flags], { encoding: "utf8" });
    assert.equal(r.status, 2, flags.join(" "));
    assert.match(r.stderr, /--snapshot-id and --snapshot-version go together/);
  }
});
