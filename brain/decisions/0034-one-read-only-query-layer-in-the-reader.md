---
summary: Spike #157 found three separate implementations of find and traverse. Put one small, read-only query layer in the reader package, with the three declarative query shapes competency questions already store. The MCP server formats it, and `okb query` is the human door.
status: accepted
decided-by: owner, on a recommendation
date: 2026-11-28
updated: 2026-11-28
links: ["#157", "#182", "#183", "#184", "#185", "#94", "#97", "#108", "#158", "#162", "0006-format-reader-as-a-subpath.md", "0022-one-point-zero-conditions-and-the-soak.md", "0026-road-to-one-point-zero-guardrails.md", "packages/reader/src/index.ts", "packages/okb/src/cqanswer.ts"]
---

# 0034: One read-only query layer in the reader

**Decision:** the reader package gets a small query layer above `Ontology`: pure, read-only functions that return typed data, not text. It has three operations, which are the three query shapes `okb cq answer` already stores ([FORMAT.md, "Expected answers"](../../docs/FORMAT.md)): `find` (instances of a class and its subclasses, filtered by slot values), `traverse` (what a slot gives from a class or instance, one hop or more, with a direction) and `slots` (the slots a class or instance has), plus `get` (one node with its values and links, the data `okb show --json` already prints). `Ontology` stays the primitive API and the way to load a KB. The layer is not a query language: a query is a JSON object with one key, as today.

The three consumers then share it:

- **`@ontology-kit/mcp`** (#94) keeps what is its own: tool names, zod schemas, free-text search and ranking, evidence modes, the hold-back of unverified rules, line limits and the text a model reads. Its `find`, `get` and `traverse` tools call the layer and format the result.
- **`okb cq check`** (`cqanswer.ts`) calls the layer instead of its own `evaluate`.
- **A human or a script** gets one new command, `okb query '<json>'`, with `--json`. It takes the same object a question stores, so a query tried at the terminal can be stored with `okb cq answer` unchanged. `okb show`, `okb docs` and the browsable site (#108) stay what people use to look around; none of them is deterministic input for a script.

At 1.0 these are promised stable, under the reader's semver: the query shapes (their keys and what they mean), the result types, the reader's other exports (already pinned by `reader-api.test.ts`) and the `--json` shape of `okb query` and `okb show` (pinned by the snapshot tests from #158). Not promised: the MCP tools' text output, search ranking and relevance, and the rendering of `okb show` without `--json`. The MCP tool names and arguments get the MCP package's own semver.

**Why:** the reader library already is the standard API for loading and the primitives. What's missing is the layer above it, and its absence has already cost something.

- **Three implementations, already different.** `cqanswer.ts` (149 lines) evaluates `find`, `traverse` and `slots` with `statedValues`, `inheritedFixed` and `applicableSlots`. The MCP server (a private repo, `okb-mcp`) has its own `find`, `get` and `traverse` in `tools.ts` (582 lines), on its own `Ontology` class (514 lines). They don't agree: the MCP `find` matches case- and punctuation-insensitively, takes `"*"` for "has any value" and an `allows` filter, and searches text; the cq `find` matches case-insensitively on stated and fixed values only. The MCP `traverse` takes several starting points, a direction and a depth of up to 3, and returns edge properties; the cq `traverse` returns the names one slot gives. A question that passes `okb cq check` can give a different answer through the MCP tool. `okb export` is a fourth, separate walk over the same indexes.
- **The MCP server doesn't use the reader.** It reads `okb-lpg/2` (`nodes.json`, `edges.json`) with its own loader and its own copy of the relationship rules ([0005](0005-one-module-for-relationship-storage.md)). #94 has to replace that loader with the reader anyway (decision 0022's outside-tool condition needs the MCP package to depend only on published reader exports). Moving the queries into the reader at the same time removes the copy of the rules instead of porting it.
- **The tools return strings.** `find`, `get` and `traverse` build the text a model reads, so no other program can reuse them. A layer that returns data lets the text be a rendering step.
- **The query shapes are already a public contract.** They're stored in a KB's `nodes.jsonl` and documented in FORMAT.md, so a change to their meaning is already a format change. Making them the library's shapes adds no new promise: it makes the one that exists testable in one place.
- **A query language stays out of scope.** [Discussion #105](https://github.com/alanbsmith/ontology-kit/discussions/105) rules it out. A fixed set of three shapes that a model and a person can both write is that decision applied, not an exception to it.

**Evidence:** read for this spike, none of it run against a large KB.

- The reader's exports (`packages/reader/src/index.ts`): `Ontology` with its indexes and queries, `ont.rel`, the name helpers, no query functions.
- `okb show` (`commands/modeling.ts`, `render.ts`): `show` and `showData` walk one node. `okb cq check` and `okb export` each walk the graph with the `Ontology` primitives.
- The MCP server's tools: `describe_ontology`, `find`, `get`, `traverse`, `list_rules`, and an `Ontology` of its own with its own `resolve`, `descendants`, `instancesOf`, `propertyValues` and `relationshipsOf`.
- **Not seen:** the Canvas KB's own code wasn't opened for this note, because it's private ([related-projects.md](../related-projects.md)); the point that matters here is that it reaches a KB through the MCP server, so it would gain from one shared layer without any query code of its own to port. No evidence yet on how a layer behaves on a KB large enough to matter (benchmark #29).

**Weighed:**

- **The reader as the API, nothing above it.** The status quo. Rejected: every consumer rebuilds `find` and `traverse`, and the copies have already drifted apart.
- **The layer in the MCP package.** Rejected: `okb` would depend on a package that carries the MCP SDK and a server, and the dependency would point the wrong way for the CLI and for any app that wants queries without a server. It would also leave a library that's meant to be the stable surface living in a package whose output isn't promised stable.
- **A new package, for example `@ontology-kit/query`.** Rejected for now: a fourth package to keep at one version ([0014](0014-rename-format-package-to-reader.md) shows what a rename costs), for about a few hundred lines. The reader is the one supported library and has no dependency on okb. Revisit if the layer grows past reading, for example into indexes or caching.
- **A query language, or a REST or GraphQL service.** Rejected: #105 rules out the language, and a service means hosting, authentication and a version of its own, for a need MCP, the library and the export already cover.
- **A command per operation** (`okb find`, `okb traverse`). Rejected: three commands to freeze before 1.0 where one that takes the stored shape does the job, and `okb show` already covers `get`.
- **No new command.** Considered: `okb show --json`, `okb cq check` and the site cover a human who is looking around. Not chosen, because none runs an arbitrary query to get deterministic output, and the command is one record on top of the layer.
- **Promise the MCP text output.** Rejected: it's written for a model and will change as models and hosts do. Search ranking is a heuristic and has no right answer to pin.

**Consequences:**

1. **The query layer in the reader** (reader, minor version). One module, three shapes plus `get`, typed results, `OkbError` for a name that doesn't exist. Reconcile the MCP and cq semantics first and write the decisions down (match rules, `"*"`, direction, depth, inherited and fixed values); a test suite that runs the same queries the MCP tests and the cq tests use and gets one answer. A reader export change needs a version decision, and a test in `reader-api.test.ts`.
2. **`okb cq check` and `okb export` call the layer**, without a change in their output (the example KBs must stay byte-identical).
3. **`okb query`** (okb): one record in `commands/`, text and `--json` output, a snapshot test (#158's pattern), docs and the CLI cheat sheet regenerated.
4. **#94 builds on the layer**: it should drop the private loader for the reader and use the layer for `find`, `get` and `traverse`, and its scope grows by that. Say so on #94 before it starts. Its hold-back of unverified rules needs a view of the KB the reader can serve, which wasn't checked here.
5. **The docs** say what is stable and what isn't: FORMAT.md gets the query shapes as the library's API, and the loader guide (#162) points a program that wants answers instead of files at the layer.
6. **Open question closed:** the entry on production queries in open-questions.md is removed with this acceptance.
7. **Issues:** #182 (the layer), #183 (`cq check` and `export` call it), #184 (`okb query`), #185 (docs); #94's scope grows (commented there).
