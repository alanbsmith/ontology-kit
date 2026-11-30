# Serve your KB to an agent

An agent that answers questions about your domain needs more than a pile of documents. It needs the classes, the relationships and the rules your KB holds, each with the evidence behind it. `@ontology-kit/mcp` is a small server that gives an agent exactly that. It speaks the [Model Context Protocol](https://modelcontextprotocol.io) (MCP) over standard input and output, reads your KB's folder and changes nothing in it.

Use it when an agent is the reader. If a graph database or an app is the reader, [export](export.md) the KB instead.

## What you need

- A KB folder, the one with `okb.json`, `nodes.jsonl` and `edges.jsonl`. The examples on this page use the wine example, `packages/okb/examples/wine` in a clone of this repository.
- Node 24 or newer.
- An MCP client, such as Claude Code or Claude Desktop.

## Start the server

Give the server the path to the KB folder:

```bash
npx @ontology-kit/mcp path/to/ontology-folder
```

You don't normally run this yourself. The server waits for an MCP client to talk to it over stdio, so it prints nothing and does nothing on its own. The client starts it and stops it. In a clone of this repository, run the sources instead: `node packages/mcp/src/cli.ts packages/okb/examples/wine`.

## Add it to an MCP client

Every client needs the same three things: a name for the server, the command that starts it and its arguments. Give the command a full path to the folder, because the client starts the server from its own working directory.

In a client that reads a JSON settings file, add this block:

```json
{
  "mcpServers": {
    "wine": {
      "command": "npx",
      "args": ["-y", "@ontology-kit/mcp", "/full/path/to/ontology-folder"]
    }
  }
}
```

**Claude Code.** Add the server from your terminal, then run `/mcp` inside Claude Code to check that it connected:

```bash
claude mcp add wine -- npx -y @ontology-kit/mcp /full/path/to/ontology-folder
```

By default, the server is yours alone, for the current project. Add `--scope project` before the name to write it to a `.mcp.json` file in the project, which your team can commit.

**Claude Desktop.** Go to Settings, then Developer, then `Edit Config`. That opens `claude_desktop_config.json`. Put the JSON block above in it and restart Claude Desktop.

Other clients take the same block or the same command and arguments. Check your client's own docs for where it goes. The server's options are in the [package README](https://github.com/alanbsmith/ontology-kit/blob/main/packages/mcp/README.md), which is the source for everything this page says about flags.

## What the tools answer

The server gives the agent five tools. They read the KB the way [`okb query`](review.md) does, so a question gets the same answer in both places. This is what the wine example returns. The output is trimmed, and the agent sees text, not the stored nodes.

`describe_ontology` is the first call. It says what the KB covers, then lists the class tree, the properties and the relationships:

```text
Wine and Food — Wines, foods, and which wines go well with which foods
Purpose: Suggest good wine and food combinations for a restaurant menu and answer diners' questions
Out of scope: winery inventory; restaurant staff
21 classes, 9 instances, 0 rules, 0 source documents.

Classes:
Food (abstract) — A kind of dish or ingredient a wine can be paired with.
  RedMeat — Beef, lamb and similar dishes, including grilled meat.
  Seafood — Fish and shellfish dishes.
Wine — A specific wine produced by a specific winery (not an individual bottle).
  ...

Relationships:
  goesWellWith: Wine → Food; edge properties: strength
  grape: Wine → WineGrape
  maker: Wine → Winery; read backwards as produces
  region: Wine → WineRegion
```

`find` searches by words or filters by class. With `class: "Wine"` it lists the kinds of wine and the wines themselves:

```text
16 matches:
- class Beaujolais (kind of RedWine): Light red wine from the Beaujolais region, made from Gamay.
  ...
- instance Chateau Morgon Beaujolais (Beaujolais): body=light, color=red, flavor=delicate
- instance Sterling Vineyards Merlot (Merlot): body=medium, color=red, flavor=moderate
```

`get` returns everything about one thing. Here it's an instance, and a value that comes from a parent class says so:

```text
Instance: Chateau Morgon Beaujolais — a Beaujolais > RedWine > Wine

Properties:
  body: light
  color: red (from RedWine)
  flavor: delicate
  sugar: dry
  tanninLevel: low

Relationships:
  Chateau Morgon Beaujolais grape Gamay
  Chateau Morgon Beaujolais maker Chateau Morgon
  Chateau Morgon Beaujolais region Beaujolais region
```

`traverse` follows one relationship from one or more starting points, up to three hops. With `from: ["Chateau Morgon Beaujolais"]` and `relationship: "goesWellWith"`:

```text
1 goesWellWith link (following):
Chateau Morgon Beaujolais —goesWellWith→ RedMeat {strength: classic} (inherited from RedWine)
```

`list_rules` returns the rules the KB holds, with their evidence. The wine example has none, so it answers `No rules match.`. A KB built from documents has rules, and the [evidence modes](#evidence-modes) below decide how much of each rule's source the agent sees.

Names are forgiving: `Segmented Control`, `segmentedcontrol` and an id all find the same class, and a name that matches nothing comes back with similar names. The [README](https://github.com/alanbsmith/ontology-kit/blob/main/packages/mcp/README.md#tools) lists each tool's arguments. The wording of the answers isn't a stable interface and may change in any release.

## Evidence modes

An okb rule cites a verbatim quote from a source document. The `--quotes` option decides how much of that the agent sees: `full` (the default) shows the quote and where it came from, `locator` shows where it came from and not the text, and `none` shows neither, though the rule's statement and any caveat stay. The KB always keeps the quote. Use `locator` or `none` to test whether an agent does well from the structure alone.

## Unverified rules

By default the server holds back every rule that hasn't been verified, the same test [`okb export`](export.md) uses, along with the links those rules justify. It prints how many it held back when it starts. Pass `--include-unverified` to serve them, each marked with its status. `read_source`, if you turn it on, reads the cited documents from disk, so it can still show a passage that only a held-back rule cites. Do that to test or review a KB, not to give it to an agent for real use.

## Let the agent read the sources

`read_source` is a sixth tool that returns the text of a document a rule cites, by heading or by line range. It's off by default, because it exposes more than the other tools do: the whole text of every cited document, up to 12,000 characters a call and with no limit on calls, and each source's file path. Turn it on with `--read-source`:

```bash
npx @ontology-kit/mcp path/to/ontology-folder --quotes full --read-source
```

It needs `--quotes full`. The document's own text holds the quotes, so with `locator` or `none` the server refuses to start rather than undo the mode. It only opens files inside the KB folder, and never the KB's own files. Turn it on only when you're happy for the agent to read every cited document.

## Skills

A tool tells an agent what it can ask. A skill tells it how to ask well. The package bundles one, [`query-kb`](../../packages/mcp/skills/query-kb), which teaches an agent to work through the tools above.

The server offers its skills through the [MCP skills extension](https://modelcontextprotocol.io/extensions/skills/overview), so a host that supports it lists and loads them with no install step. By default it serves only `query-kb`. A KB can also ship skills of its own in its `skills/` folder, one folder per skill (see [the file format](../FORMAT.md#skills-the-kb-ships)), such as "choosing a component". Those are instructions the KB's author wrote, and the agent follows them, so serve them only from a KB you trust:

```bash
okb-mcp path/to/ontology-folder --skills all
```

With `--skills all` the server prints the names of the KB's skills to standard error when it starts, so you can see them in your client's logs. With the default it prints how many it isn't serving. `--skills none` serves no skills at all, to compare an agent with and without them. The server checks each skill it serves when it starts, and each file comes with a SHA-256 digest that stays the same until the file changes, because hosts ask you to approve a skill again when it does. Hosts are still adding support, so a host that doesn't support the extension can't see them.

To see what the server would serve, run `npx @ontology-kit/mcp skills`. Add the KB's folder to list its own skills too, each marked "from the KB", with its file count, size and digest:

```bash
npx @ontology-kit/mcp skills path/to/ontology-folder
```

A skill that the server would refuse shows up in the list with the reason, and the command exits with code 1.

For a host without the extension, install `query-kb` into the folder where it loads skills from:

```bash
npx @ontology-kit/mcp skills install --copy
```

A link points into the package's folder, and a one-off run from the package name keeps that folder in a cache that may be cleared, so add `--copy` when you install that way. With the package installed (`npm install -g @ontology-kit/mcp`, which puts `okb-mcp` on your path), `okb-mcp skills install` links the skill into `~/.claude/skills` instead, so updating the package updates the skill. `--copy` copies it, or `--dir <folder>` to use another folder, such as `~/.cursor/skills`. `npx @ontology-kit/mcp skills status` (or `okb-mcp skills status`) checks that the installed version matches. If something is already there that isn't a link to this package (an older or edited copy, a folder that isn't this skill, a link to somewhere else), the command shows what it found and which files differ, and asks `Replace it? (y/N)`. A copy is replaced only after you confirm, the old one is kept in `<skills folder>.backup/` (a link needs no backup), and a script or CI job, which has no terminal to ask in, passes `--force`. This installs only the bundled skills, never a KB's own, so a skill an author wrote is never put in your folder without you copying it there yourself.

## Competency questions as checks

The [competency questions](../METHOD.md) you wrote while building the KB are the questions an agent should answer well. `okb cq answer` stores a query and the names it must return, and `okb cq check` runs every stored query against the KB's files and fails if an answer changed:

```bash
okb cq answer 6 --query '{"traverse":{"from":"Chateau Morgon","slot":"produces"}}' --expect "Chateau Morgon Beaujolais"
okb cq check
```

That check reads the files, so it tells you the KB is right and not what an agent can do with it. To ask the same questions through the server, run:

```bash
npx @ontology-kit/mcp check path/to/your-kb
```

It starts the server in the same process, turns each stored query into the tool call an agent would make (`find`, `traverse` or `get`), reads the names the tool lists and compares them with the expected names, the same way `okb cq check` does. The report and the exit codes match: 0 when every answered question passes, 1 when one fails. Add `--json` for the results as data and `--include-unverified` to serve unverified rules, as the server does. Without it the check holds back unverified rules and the links that point at them, as the server does by default, so a question answered through one of those links fails here and can still pass in `okb cq check`, which reads every file.

A stored query the tools can't ask, such as a `where` that needs several values for one property, shows as "can't be asked through the tools" with the reason. It counts as a failure, so the check never passes by skipping a question. To run the check on every pull request, see [Check a KB in CI](check-in-ci.md).

See [Review and iterate](review.md) for more on questions and `okb query`.

## Test an agent with an evaluation runner

The checks above test the KB. To find out whether an _agent_ answers well from it, you give an evaluation runner three things: the questions, the KB, and a model. okb gives the runner the first two. Running the model and grading its answers is the runner's job.

**1. Pin a release.** A runner should always query the same bytes, so cut a [release](../FORMAT.md#releases) first:

```bash
okb release 1.0.0
```

**2. Export the eval cases.** Each competency question that has a stored answer becomes one case:

```bash
okb export --format eval-cases --out eval-cases.json
```

A case holds the question, the names a correct answer holds (`expect`), the stored `query` that produces them, and `needs`: the classes, slots and instances the question needs, which are the facts a correct answer should retrieve. If the agent's answer is wrong, comparing its tool calls with `needs` shows whether it asked for the wrong things or the facts weren't in the KB. A question with no stored answer isn't a case. It's listed under `skipped`, so the runner doesn't score it.

The file's `kb` object names the KB's `id` and the release `version` the cases came from. Export stops if the folder changed since that release, so the version is always true. Before your first release both are `null`.

**3. Serve the release and say which one.** Pass the `kb` values from the file to the server:

```bash
npx @ontology-kit/mcp path/to/ontology-folder --snapshot-id espresso-drinks --snapshot-version 1.0.0
```

The server reports those two values at the `eval-kit://snapshot` resource. The runner compares them with the `kb` object in the cases file before it scores anything, so a run can't quietly use the wrong KB. To serve exactly the files that were released, and not later edits, point the server at `releases/<version>/` or at a checkout of the release's tag.

The eval-cases format is young: its format string is `okb-eval-cases/1`, and it may change in any release before 1.0 (see [File format](../FORMAT.md#eval-cases)).
