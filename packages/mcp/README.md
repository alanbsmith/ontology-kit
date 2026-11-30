# @ontology-kit/mcp

An [MCP](https://modelcontextprotocol.io) server that gives an agent a knowledge base built with [okb](https://ontology-kit.dev). The agent can look up classes, instances and relationships, follow links, and read the rules a document states, each with the evidence behind it. It reads the KB's folder and changes nothing in it.

It needs Node 24 or newer. It ships with okb and at okb's version, and reads the okb file formats the reader package loads.

## Run it

```bash
npx @ontology-kit/mcp path/to/ontology-folder
```

From a checkout of this repository, run the sources: `node packages/mcp/src/cli.ts packages/okb/examples/wine`.

The server speaks MCP over stdio, so you start it from an MCP client, for example in a client's settings:

```json
{ "mcpServers": { "wine": { "command": "okb-mcp", "args": ["path/to/ontology-folder"] } } }
```

`okb-mcp check` and `okb-mcp skills` are commands, so a KB folder with one of those names has to be written `./check` or `./skills`. The folder is the one that holds `okb.json`, `nodes.jsonl` and `edges.jsonl`. The server reads it with [`@ontology-kit/reader`](../reader/README.md), so any okb format version the reader loads works, including folders still on `nodes.json` and `edges.json` (`okb-lpg/1` and `okb-lpg/2`) and the current `okb-lpg/3`.

| Option                                                  | What it does                                                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `--quotes full\|locator\|none`                          | How much of each rule's evidence the agent sees (see below). Default `full`.                    |
| `--include-unverified`                                  | Also serve rules that haven't been verified (see below).                                        |
| `--read-source`                                         | Also serve `read_source`, which returns the text of a cited document. Needs `--quotes full`.    |
| `--skills none\|bundled\|all`                           | Which skills to serve (see below). Default `bundled`.                                           |
| `--snapshot-id <id>` and `--snapshot-version <version>` | Report which data this server serves, as a resource the agent never sees. Give both or neither. |

## Tools

| Tool                | What it does                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `describe_ontology` | An overview: what the KB covers, the class tree, properties, relationships and how many rules it holds. Call it first.                                                    |
| `find`              | Search by words, or filter: `class` for the members of a class, `where` for values a thing has (`"*"` for any value), `allows` for values a class permits.                |
| `get`               | Everything about one class, instance, property, relationship, rule or source: description, properties, relationships with their conditions, and the rules that govern it. |
| `traverse`          | Follow one relationship from one or more starting points, forward or backward, up to three hops.                                                                          |
| `list_rules`        | The rules, filtered by what they govern, by modality or by text. A class includes the rules of its parent classes.                                                        |
| `read_source`       | With `--read-source` only: one section of a cited document by heading, or a range of lines.                                                                               |

Names are forgiving: `Segmented Control`, `segmentedcontrol` and an id all find the same class, and a name that matches nothing comes back with similar names.

`find`, `get` and `traverse` read the KB through the reader's query layer (`queryFind`, `queryGet`, `queryTraverse` and `querySlots`), so a question gets the same answer here as from `okb query` and a stored competency question. The server adds what the layer leaves out on purpose: free-text search, the `allows` filter, name matching that ignores punctuation, evidence modes and the text a model reads. The tools' text isn't a stable interface and may change in any release. Their names and arguments follow this package's version.

## Evidence modes

An okb rule cites a verbatim quote from a source document. `--quotes` decides what the agent sees of it. The KB always keeps the quote.

| Mode      | The agent sees                                                       |
| --------- | -------------------------------------------------------------------- |
| `full`    | The quote and where it came from.                                    |
| `locator` | Where it came from (document, heading, line, link) and not the text. |
| `none`    | Neither. The rule's statement and any caveat about it stay.          |

In `locator` and `none` the quote text doesn't reach the agent through the tools above. It isn't searchable, `get` on a source lists locations or nothing, and the tool descriptions don't promise evidence the mode withholds. Use them to test whether an agent does well with the structure alone. `read_source` is the exception: it returns the cited document's own text, quotes included, so the server refuses `--read-source` with `--quotes locator` or `none`.

`read_source` only opens files inside the ontology folder. It follows a symbolic link only when the file it points to is also inside the folder. It refuses the folder's own files: `okb.json`, `nodes.jsonl`, `edges.jsonl`, the older `nodes.json` and `edges.json`, and a hard link to any of them; any file or folder whose name starts with a dot (such as `.env`, `.git` and the `.okb.lock` file); and any name ending in `.tmp` (the files an interrupted save leaves, which hold the whole KB).

A source's `localPath` shows in `find` and `get`, and `find` searches it, only when `--read-source` is on. Without `read_source` the agent has no use for a file path.

## Unverified rules

By default the server serves only verified rules, the same test `okb export` uses: `verification.status` is `SUPPORTED`. It holds back every other rule, each relationship link whose `rule` property points at one, and each quote that only held-back rules cite. Nothing of them is in the data the tools read, so `find`, `get`, `traverse` and `list_rules` can't show them. `read_source` is the exception: it reads the cited documents themselves from disk, so a passage that only a held-back rule cites can still be read through it, if the document is one a source names. The server prints how much it held back to standard error when it starts. `--include-unverified` serves them, each marked with its status.

## Skills

The server serves skills through the [MCP skills extension](https://modelcontextprotocol.io/extensions/skills/overview) (SEP-2640): it declares `io.modelcontextprotocol/skills` in its capabilities, answers `skills/list` and `skills/get`, and serves each file with `resources/read` at `skill://<name>/<path>`. Each skill's manifest lists every file with its SHA-256 digest and size, computed from the file's bytes, so they're the same on every start until a file changes.

`--skills` picks the set:

| Set       | Serves                                                                                                                                                   |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none`    | No skills. The server declares no skills capability. For comparing an agent with and without them.                                                       |
| `bundled` | The skills this package ships, today `query-kb`. The default.                                                                                            |
| `all`     | The bundled skills and every skill folder in `<ontology-folder>/skills/` (the layout is in [the file format](../../docs/FORMAT.md#skills-the-kb-ships)). |

A KB's own skills are instructions its author wrote and the agent follows, so serving them is a choice you make: use `--skills all` only for a KB you trust. With `all` the server prints one line to standard error naming the KB's skills; with the default it prints one line saying how many the KB has that aren't served, and nothing if it has none. At startup the server checks each skill it serves: `SKILL.md` needs frontmatter whose `name` matches the folder and a `description`, `SKILL.md` is at most 100,000 bytes, and a skill has at most 512 files and 16 MiB. A skill that breaks a rule stops the server with a message naming it. A KB skill that isn't served isn't read, so it can't stop a `none` or `bundled` server. An unknown set fails with the list of valid ones.

From code, `createServer(ontology, { skills })` takes `"none"`, `"bundled"` (the default) or `{ kb }`, which serves the bundled skills and the KB's own from `<kb>/skills/`, where `kb` is the `root` that `loadForServing` returns.

The extension is new and the SDK this package builds on (`@modelcontextprotocol/sdk` 1.x) doesn't implement it yet. The server adds the methods itself on the protocol the SDK speaks, in the result shapes the extension defines, so a host that has the extension finds them after the usual `initialize`. Hosts that follow the extension's newer, stateless protocol revision (`server/discover`) need an SDK that speaks it.

## See and install the skills

The commands below write `okb-mcp`, which is on your path after `npm install -g @ontology-kit/mcp`. Without a global install, write `npx @ontology-kit/mcp` in its place. A link made by `skills install` points into the package's folder, and `npx` keeps that folder in a cache it may clear, so with `npx` use `--copy`.

`okb-mcp skills` lists the skills the server can serve, so you can see them before you turn anything on:

```bash
okb-mcp skills                          # the bundled skills
okb-mcp skills path/to/ontology-folder  # also the KB's own, labeled "from the KB"
okb-mcp skills path/to/ontology-folder --json
```

For each skill it prints the name, where it comes from, the file count, the size, the SHA-256 digest of `SKILL.md` and the description. The numbers come from the loader the server uses, so the digests match what `skills/list` returns (`--json` also lists every file's digest and size). The KB's own skills are instructions its author wrote, and the server serves them only with `--skills all`. A skill that fails the server's checks is listed with the reason, and the command exits with code 1.

For a host that doesn't support the skills extension, `okb-mcp skills install` puts the bundled skills (today `query-kb`) where Claude Code and Cursor load them from. It never installs a KB's own skills.

```bash
okb-mcp skills install                  # link into ~/.claude/skills
okb-mcp skills install --copy           # copy instead of linking
okb-mcp skills install --dir ~/.cursor/skills
okb-mcp skills status                   # installed, and does the version match?
```

The folder is `--dir`, else `$OKB_SKILLS_DIR`, else `~/.claude/skills`, as for `okb skills install`. A link keeps the skill current when you update the package; `--copy` needs a second run after an update. Installing again does nothing when the skill is already in place (a link to this package, or a copy identical to the packaged files), and replaces a link that points nowhere any more. For anything else that is there (an older or edited copy, a folder that isn't this skill, a link to somewhere else such as your own checkout), it prints what it found, which files differ from the packaged skill, and what would change, then asks `Replace it? (y/N)`. Only `y` or `yes` continues; anything else, an empty answer or end of input changes nothing and exits with code 2. A copy is replaced only after you confirm, and the old folder is kept: it is moved to `<skills folder>.backup/<skill>-<UTC time>/`, a sibling of the skills folder, because a host loads every folder with a `SKILL.md` and a backup inside it would load twice. A replaced link needs no backup. It asks only when its input and output are both terminals. In a script, CI or an agent it refuses and changes nothing unless you add `--force`, which replaces without asking (and still keeps the backup). With several skills, every check runs first, it asks once per skill, and a "no" for any of them stops the whole run before anything changes. It also refuses a `--dir` that is this package's own `skills` folder or holds it. `status` compares the `**Version X.Y.Z.**` line and exits with code 1 when a skill is missing or out of date. `okb skills install` doesn't install `query-kb`, because okb doesn't depend on this package.

## Check competency questions through the tools

`okb cq answer` stores the answer a competency question should get. `okb cq check` tests those answers against the files. `okb-mcp check` tests them through the server:

```bash
npx @ontology-kit/mcp check path/to/your-kb
```

It starts the server in the same process, asks each stored query as the tool call an agent would make (`find`, `traverse`, or `get` for a property's value), and compares the names the tool lists with the expected names. It prints the same lines as `okb cq check` and exits 0 when every answered question passes and 1 when one fails. `--json` prints the results as data, and `--include-unverified` serves unverified rules, as the server does. Without it, `check` holds back unverified rules and the links that point at them, as the server does by default, so a question answered through one of those links fails in `okb-mcp check` and can still pass in `okb cq check`, which reads every file. Add `--include-unverified` to see what the question gets when they're served. A stored query the tools can't ask is reported as "can't be asked through the tools", with the reason, and counts as a failure.

## Use it from code

The package's one export lets a program start the server itself, for example an evaluation runner that serves a KB to the agent it is testing.

```ts
import { createServer, loadForServing, SNAPSHOT_URI } from "@ontology-kit/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const { ontology, held, root } = loadForServing("path/to/ontology-folder", { includeUnverified: false });
console.error(`holding back ${held.rules} rules and ${held.links} links`);

const server = createServer(ontology, {
  evidence: "locator", // "full" (default), "locator" or "none"
  // skills: { kb: root }, // also serve the KB's own skills from <root>/skills/ (trusted KBs only); "none" serves none; default "bundled"
  // readSource: { root }, // also serve read_source, reading documents from the ontology folder (needs evidence "full")
  snapshot: { id: "lumen-demo", version: "2026-01-01" }, // served at SNAPSHOT_URI, never as a tool
});
await server.connect(new StdioServerTransport());
```

| Export                                                    | What it is                                                                                                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loadForServing(folder, options?)`                        | Loads a folder with the reader and, unless `includeUnverified` is set, returns a view without the unverified rules. Returns `{ ontology, held: { rules, links }, root }`. |
| `createServer(ontology, options?)`                        | Builds the `McpServer` for the reader's `Ontology`. It serves the ontology as given, so pass the one `loadForServing` returned to keep unverified rules out.              |
| `SNAPSHOT_URI`                                            | `eval-kit://snapshot`, the resource that reports the `snapshot` option as JSON `{"id", "version"}`.                                                                       |
| `EVIDENCE_MODES`, `Evidence`                              | The three modes, and their type.                                                                                                                                          |
| `ServerOptions`, `Snapshot`, `HeldBack`, `ServingOptions` | The option and result types.                                                                                                                                              |
| `OkbMcpError`                                             | The error for a bad folder or an unknown name. Tool calls return it to the agent as a tool error.                                                                         |

## Development

```bash
pnpm --filter @ontology-kit/mcp test
```

The tests run the server on a small fictional fixture (`tests/fixtures/lumen`, a UI kit), on a hand-built KB with rules in every verification state, on a KB built by the okb CLI, and on the wine and espresso examples. The fixture is in the current format. Rebuild it with the okb CLI rather than editing its files, and check it with `okb validate --all`.
