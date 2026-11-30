import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { chmodSync, cpSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Ontology, type OkbNode } from "@ontology-kit/reader";
import { OkbMcpError } from "../src/errors.ts";
import { createServer } from "../src/server.ts";
import { readSource } from "../src/source.ts";
import { loadForServing } from "../src/serving.ts";
import { LUMEN, okbBuiltWithUnverifiedRule } from "./helpers.ts";

const DOC = [
  "---",
  "title: Widget",
  "---",
  "",
  "# Widget",
  "",
  "## Usage",
  "",
  "Use a Widget for things.",
  "",
  "## Examples",
  "",
  "### Grow Prop",
  "",
  "```tsx",
  "# not a heading, it is inside a code fence",
  "<Widget grow />",
  "```",
  "",
  "### Custom Styles",
  "",
  "Styles go in `cs`.",
  "",
  "## Props",
  "",
  "### Grow Prop",
  "",
  "The grow prop.",
].join("\n");

function withDoc<T>(fn: (ont: Ontology, root: string) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "okb-mcp-source-"));
  try {
    writeFileSync(path.join(dir, "widget.md"), DOC);
    const ont = Ontology.fromData(
      [
        { type: "Ontology", id: "ontology", name: "T" },
        { type: "Source", id: "src.widget", title: "Widget", localPath: "widget.md" },
        { type: "Source", id: "src.gone", title: "Gone", localPath: "missing.md" },
        { type: "Source", id: "src.nopath", title: "NoPath" },
        { type: "Source", id: "src.escape", title: "Escape", localPath: "../outside.md" },
      ] as unknown as OkbNode[],
      [],
    );
    return fn(ont, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("with no heading or lines it returns the outline, ignoring # lines inside code fences", () => {
  withDoc((ont, root) => {
    const text = readSource(ont, root, { source: "Widget" });
    assert.match(text, /Widget: 28 lines\. Headings:/);
    assert.match(text, /Examples \(line 11\)/);
    assert.match(text, /Custom Styles \(line 20\)/);
    assert.doesNotMatch(text, /not a heading/);
  });
});

test("a heading returns its section up to the next heading of the same or a higher level", () => {
  withDoc((ont, root) => {
    const text = readSource(ont, root, { source: "Widget", heading: "Custom Styles" });
    assert.match(text, /^Widget, lines 20-22 \(Custom Styles\):/);
    assert.match(text, /Styles go in `cs`\./);
    assert.doesNotMatch(text, /The grow prop/);

    // A parent section includes its subsections.
    const examples = readSource(ont, root, { source: "Widget", heading: "Examples" });
    assert.match(examples, /lines 11-22/);
    assert.match(examples, /<Widget grow \/>/);
    assert.match(examples, /# not a heading, it is inside a code fence/);
  });
});

test("a repeated heading needs a longer path, and unknown headings list the outline", () => {
  withDoc((ont, root) => {
    assert.throws(() => readSource(ont, root, { source: "Widget", heading: "Grow Prop" }), (e) =>
      e instanceof OkbMcpError && /matches 2 headings/.test(e.message) && /Examples › Grow Prop \(line 13\)/.test(e.message));
    const text = readSource(ont, root, { source: "Widget", heading: "Examples › Grow Prop" });
    assert.match(text, /lines 13-18/);
    assert.match(text, /<Widget grow \/>/);
    assert.match(readSource(ont, root, { source: "Widget", heading: "props > grow prop" }), /The grow prop\./);
    assert.throws(() => readSource(ont, root, { source: "Widget", heading: "Nope" }), (e) => e instanceof OkbMcpError && /Headings:/.test(e.message));
  });
});

test("a line range returns those lines, clamped to the end of the file", () => {
  withDoc((ont, root) => {
    assert.match(readSource(ont, root, { source: "Widget", lines: "9" }), /^Widget, lines 9-9:\n\nUse a Widget for things\.$/);
    assert.match(readSource(ont, root, { source: "Widget", lines: "26-99" }), /lines 26-28:/);
    assert.throws(() => readSource(ont, root, { source: "Widget", lines: "abc" }), OkbMcpError);
    assert.throws(() => readSource(ont, root, { source: "Widget", lines: "400" }), /past the end/);
  });
});

test("long sections are cut at a line boundary with a note on how to continue", () => {
  withDoc((ont, root) => {
    const text = readSource(ont, root, { source: "Widget", lines: "1-28" }, 120);
    assert.match(text, /\[Stopped at line \d+ of 28\. Call again with lines="\d+-28" to continue\.\]/);
    const next = /lines="(\d+)-28"/.exec(text)![1]!;
    assert.match(readSource(ont, root, { source: "Widget", lines: `${next}-28` }), /The grow prop\./);
  });
});

test("only a cited source's own file can be read, and problems come back as errors", () => {
  withDoc((ont, root) => {
    assert.throws(() => readSource(ont, root, { source: "../etc/passwd" }), OkbMcpError);
    assert.throws(() => readSource(ont, root, { source: "Gone" }), /isn't available/);
    assert.throws(() => readSource(ont, root, { source: "NoPath" }), /no local file/);
    // A source's path can't point outside the ontology folder.
    assert.throws(() => readSource(ont, root, { source: "Escape" }), /isn't available/);
  });
});

test("a symbolic link can't lead out of the ontology folder", () => {
  const outside = mkdtempSync(path.join(tmpdir(), "okb-mcp-outside-"));
  const root = mkdtempSync(path.join(tmpdir(), "okb-mcp-root-"));
  try {
    writeFileSync(path.join(outside, "secret.md"), "# Secret\n\nnot for the agent\n");
    symlinkSync(path.join(outside, "secret.md"), path.join(root, "link.md"));
    symlinkSync(outside, path.join(root, "linked-dir"));
    writeFileSync(path.join(root, "inside.md"), "# Inside\n");
    symlinkSync(path.join(root, "inside.md"), path.join(root, "inside-link.md"));
    const ont = Ontology.fromData(
      [
        { type: "Ontology", id: "ontology", name: "T" },
        { type: "Source", id: "src.link", title: "Link", localPath: "link.md" },
        { type: "Source", id: "src.dir", title: "Dir", localPath: "linked-dir/secret.md" },
        { type: "Source", id: "src.inside", title: "Inside", localPath: "inside-link.md" },
      ] as unknown as OkbNode[],
      [],
    );
    assert.throws(() => readSource(ont, root, { source: "Link" }), (e) => e instanceof OkbMcpError && /isn't available/.test(e.message) && !/not for the agent/.test(e.message));
    assert.throws(() => readSource(ont, root, { source: "Dir" }), /isn't available/);
    // A link that stays inside the folder is fine.
    assert.match(readSource(ont, root, { source: "Inside" }), /Inside: 2 lines/);
  } finally {
    rmSync(outside, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("the KB's own files can't be read, however the path is spelled", () => {
  const root = mkdtempSync(path.join(tmpdir(), "okb-mcp-own-"));
  try {
    const own = ["okb.json", "nodes.jsonl", "edges.jsonl", "nodes.json", "edges.json", ".okb.lock", ".okb.saving.tmp", ".okb.anything"];
    for (const f of own) writeFileSync(path.join(root, f), "# secret rule text\n");
    writeFileSync(path.join(root, "notes.md"), "# Notes\n");
    const spellings = [...own, "./nodes.jsonl", "docs/../nodes.jsonl", "NODES.JSONL", "Okb.Json", ".OKB.lock"];
    const ont = Ontology.fromData(
      [
        { type: "Ontology", id: "ontology", name: "T" },
        { type: "Source", id: "src.notes", title: "Notes", localPath: "notes.md" },
        ...spellings.map((p, i) => ({ type: "Source", id: `src.own${i}`, title: `Own${i}`, localPath: p })),
      ] as unknown as OkbNode[],
      [],
    );
    spellings.forEach((p, i) => {
      assert.throws(() => readSource(ont, root, { source: `Own${i}` }), (e) => e instanceof OkbMcpError && /isn't available/.test(e.message) && !/secret/.test(e.message), p);
    });
    // A link to one of them is refused too.
    symlinkSync(path.join(root, "nodes.jsonl"), path.join(root, "alias.md"));
    const aliased = Ontology.fromData(
      [{ type: "Ontology", id: "ontology", name: "T" }, { type: "Source", id: "src.alias", title: "Alias", localPath: "alias.md" }] as unknown as OkbNode[],
      [],
    );
    assert.throws(() => readSource(aliased, root, { source: "Alias" }), /isn't available/);
    assert.match(readSource(ont, root, { source: "Notes" }), /Notes: 2 lines/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("read_source keeps to the KB's documents: no dotfiles, save leftovers or hard links to the data files", () => {
  const root = mkdtempSync(path.join(tmpdir(), "okb-mcp-docs-"));
  try {
    cpSync(LUMEN, root, { recursive: true });
    for (const f of [".env", "nodes.jsonl.tmp", "okb.json.tmp", "edges.jsonl.tmp", "docs/draft.tmp"]) writeFileSync(path.join(root, f), "# secret rule text\n");
    mkdirSync(path.join(root, ".private"));
    writeFileSync(path.join(root, ".private", "a.md"), "# secret rule text\n");
    mkdirSync(path.join(root, "docs", ".hidden"));
    writeFileSync(path.join(root, "docs", ".hidden", "a.md"), "# secret rule text\n");
    linkSync(path.join(root, "nodes.jsonl"), path.join(root, "docs", "hard.md"));
    linkSync(path.join(root, "okb.json"), path.join(root, "hard-okb.txt"));
    writeFileSync(path.join(root, "docs", "plain.txt"), "plain text\n");
    const paths = [".env", "nodes.jsonl.tmp", "okb.json.tmp", "edges.jsonl.tmp", "docs/draft.tmp", ".private/a.md", "docs/.hidden/a.md", "docs/hard.md", "hard-okb.txt", "./.env", "docs/../.env", "NODES.JSONL.TMP"];
    const ont = Ontology.fromData(
      [
        { type: "Ontology", id: "ontology", name: "T" },
        { type: "Source", id: "src.plain", title: "Plain", localPath: "docs/plain.txt" },
        ...paths.map((p, i) => ({ type: "Source", id: `src.p${i}`, title: `P${i}`, localPath: p })),
      ] as unknown as OkbNode[],
      [],
    );
    paths.forEach((p, i) => {
      assert.throws(() => readSource(ont, root, { source: `P${i}` }), (e) => e instanceof OkbMcpError && /isn't available/.test(e.message) && !/secret/.test(e.message), p);
    });
    assert.match(readSource(ont, root, { source: "Plain" }), /Plain: 2 lines/);
    assert.match(readSource(loadForServing(root).ontology, root, { source: "Button", heading: "Accessibility" }), /accessible name/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a directory or an unreadable file is reported as unavailable, without a system message or path", { skip: process.platform === "win32" }, () => {
  const root = mkdtempSync(path.join(tmpdir(), "okb-mcp-dir-"));
  try {
    mkdirSync(path.join(root, "docs"));
    writeFileSync(path.join(root, "locked.md"), "# Locked\n");
    chmodSync(path.join(root, "locked.md"), 0o000);
    const ont = Ontology.fromData(
      [
        { type: "Ontology", id: "ontology", name: "T" },
        { type: "Source", id: "src.dir", title: "Dir", localPath: "docs" },
        { type: "Source", id: "src.locked", title: "Locked", localPath: "locked.md" },
      ] as unknown as OkbNode[],
      [],
    );
    for (const source of ["Dir", "Locked"]) {
      if (source === "Locked" && process.getuid?.() === 0) continue; // root can read it
      assert.throws(() => readSource(ont, root, { source }), (e) => e instanceof OkbMcpError && /isn't available \(/.test(e.message) && !/EISDIR|EACCES|\/tmp|\/var/.test(e.message), source);
    }
  } finally {
    chmodSync(path.join(root, "locked.md"), 0o600);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a fence closes only with the same character, at least as long, and nothing after it", () => {
  const root = mkdtempSync(path.join(tmpdir(), "okb-mcp-fence-"));
  try {
    const doc = ["# Top", "", "````md", "```ts", "# not a heading", "```", "## also not a heading", "````", "", "## Real", "", "text", "", "~~~", "```", "# still inside", "~~~", "", "## After tilde"].join("\n");
    writeFileSync(path.join(root, "f.md"), doc);
    const ont = Ontology.fromData([{ type: "Ontology", id: "ontology", name: "T" }, { type: "Source", id: "src.f", title: "F", localPath: "f.md" }] as unknown as OkbNode[], []);
    const out = readSource(ont, root, { source: "F" });
    assert.match(out, /Top \(line 1\)\n {2}Real \(line 10\)\n {2}After tilde \(line 19\)\n/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("one huge line is cut to the budget with a note, and an outline has a budget too", () => {
  const root = mkdtempSync(path.join(tmpdir(), "okb-mcp-huge-"));
  try {
    writeFileSync(path.join(root, "big.md"), ["# Big", "x".repeat(5000), "after"].join("\n"));
    writeFileSync(path.join(root, "many.md"), Array.from({ length: 500 }, (_, i) => `## Heading number ${i}`).join("\n"));
    const ont = Ontology.fromData(
      [{ type: "Ontology", id: "ontology", name: "T" }, { type: "Source", id: "src.big", title: "Big", localPath: "big.md" }, { type: "Source", id: "src.many", title: "Many", localPath: "many.md" }] as unknown as OkbNode[],
      [],
    );
    const out = readSource(ont, root, { source: "Big", lines: "2-3" }, 200);
    assert.ok(out.length < 600, `${out.length} characters`);
    assert.match(out, /lines 2-2:/);
    assert.match(out, /Line 2 has 5000 characters; showed the first 200\. Call again with lines="3-3" to continue after it\./);
    const last = readSource(ont, root, { source: "Big", lines: "2-2" }, 200);
    assert.doesNotMatch(last, /continue after it/);
    const outline = readSource(ont, root, { source: "Many" }, 1000);
    assert.ok(outline.length < 1600, `${outline.length} characters`);
    assert.match(outline, /… \d+ more headings/);
    assert.throws(() => readSource(ont, root, { source: "Many", heading: "Nope" }, 1000), (e) => e instanceof OkbMcpError && e.message.length < 1600);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads the Lumen fixture's documents", () => {
  const lumen = loadForServing(LUMEN).ontology;
  const text = readSource(lumen, LUMEN, { source: "Button", heading: "Accessibility" });
  assert.match(text, /Icon-only buttons must have an accessible name\./);
});

test("reads documents through a view with rules held back, using the root loadForServing returns", () => {
  const { dir } = okbBuiltWithUnverifiedRule();
  const { ontology, held, root } = loadForServing(dir);
  assert.equal(held.rules, 1, "the served view is a rebuilt, filtered copy");
  assert.equal(root, path.resolve(dir));
  assert.match(readSource(ontology, root, { source: "Modal", heading: "Usage" }), /^Modal, lines \d+-\d+ \(Usage\):/);
});

test("createServer refuses read_source without the folder to read from", () => {
  assert.throws(() => createServer(loadForServing(LUMEN).ontology, { readSource: { root: "" } }), /needs the ontology folder/);
  createServer(loadForServing(LUMEN).ontology, { readSource: { root: LUMEN } });
});

test("read_source can't be served where quotes are held back", async () => {
  for (const mode of ["locator", "none"] as const) {
    assert.throws(
      () => createServer(loadForServing(LUMEN).ontology, { evidence: mode, readSource: { root: LUMEN } }),
      (e) => e instanceof OkbMcpError && /read_source returns the documents' own text/.test(e.message) && e.message.includes(mode),
    );
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "src", "cli.ts"), LUMEN, "--read-source", "--quotes", mode], { encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--read-source can't be combined with --quotes (locator|none)/);
  }
  createServer(loadForServing(LUMEN).ontology, { evidence: "full", readSource: { root: LUMEN } });
});

test("the tool is served only with --read-source", async () => {
  const names = async (...flags: string[]) => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.join(import.meta.dirname, "..", "src", "cli.ts"), LUMEN, ...flags],
    }));
    try {
      const { tools } = await client.listTools();
      const read = tools.some((t) => t.name === "read_source");
      const res = read ? await client.callTool({ name: "read_source", arguments: { source: "Modal", heading: "Usage" } }) : null;
      return { read, text: res ? ((res.content as { text: string }[])[0]!).text : "", count: tools.length };
    } finally {
      await client.close();
    }
  };
  const off = await names();
  assert.deepEqual([off.read, off.count], [false, 5]);
  const on = await names("--read-source");
  assert.deepEqual([on.read, on.count], [true, 6]);
  assert.match(on.text, /^Modal, lines \d+-\d+ \(Usage\):/);
});

test("an ambiguous heading lists a bounded number of matches, not every one", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "okb-mcp-source-"));
  try {
    writeFileSync(path.join(dir, "many.md"), Array.from({ length: 80 }, (_, i) => `## Notes\n\ntext ${i}\n`).join("\n"));
    const ont = Ontology.fromData(
      [{ type: "Ontology", id: "ontology", name: "T" }, { type: "Source", id: "src.many", title: "Many", localPath: "many.md" }] as unknown as OkbNode[],
      [],
    );
    assert.throws(() => readSource(ont, dir, { source: "Many", heading: "Notes" }), (e) =>
      e instanceof OkbMcpError && /matches 80 headings/.test(e.message) && /60 more/.test(e.message) && e.message.split("\n").length <= 25);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an ambiguous heading under a very long parent heading stays within the character budget", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "okb-mcp-source-"));
  try {
    const parent = "P".repeat(50_000);
    writeFileSync(path.join(dir, "long.md"), `# ${parent}\n\n## Notes\n\none\n\n## Notes\n\ntwo\n`);
    const ont = Ontology.fromData(
      [{ type: "Ontology", id: "ontology", name: "T" }, { type: "Source", id: "src.long", title: "Long", localPath: "long.md" }] as unknown as OkbNode[],
      [],
    );
    assert.throws(() => readSource(ont, dir, { source: "Long", heading: "Notes" }), (e) =>
      e instanceof OkbMcpError && /matches 2 headings/.test(e.message) && e.message.length <= 12_500);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
