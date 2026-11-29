---
summary: Serving a KB, planned as 0.3.0. Agents, apps, graph databases and an evaluation runner can use a KB.
updated: 2026-11-28
links: ["https://github.com/alanbsmith/ontology-kit/milestone/7", "Discussion #105"]
---

# Serving a KB (0.3.0)

## Why

Goals 4, 5 and 6 of [0021](../decisions/0021-one-point-zero-is-six-user-goals.md): a bulk-import-ready export with a guide to writing a loader, tools to query a KB in production, and a KB ready for an evaluation runner ([0030](../decisions/0030-an-evaluation-runner-for-goal-6.md)). Discussion #105 adds the MCP server as `@ontology-kit/mcp`, a `query-kb` skill and competency questions with expected answers that run as checks.

## Why now

Discussion #105 puts it after Maintaining a KB because a KB that agents depend on has to change safely, and ids and releases are what consumers pin. It also makes `@ontology-kit/mcp` the reader's first consumer, which the 1.0 condition needs ([0022](../decisions/0022-one-point-zero-conditions-and-the-soak.md)).

## Done when

The milestone's issues are merged, and 0.3.0 is released with:

- First: the CLI command-table refactor (#8), prerelease infrastructure (#129), spike #143 and benchmark #29, since each can change the CLI or the format.
- The MCP server in the workspace (#94), built in CI against the packed reader (#159) ([0026](../decisions/0026-road-to-one-point-zero-guardrails.md)).
- A spike on how humans and programs query a KB deterministically, beside MCP for agents (#157) ([open question](../open-questions.md)).
- Competency questions with expected answers (okb cq answer and okb cq check), and what an evaluation runner needs from okb (#165, [open question](../open-questions.md)).
- The Cypher export, bulk-loader CSVs and change sets (#111 to #113), a guide to writing your own loader (#162), and the local graph playground (#163) ([0029](../decisions/0029-graph-playground-is-a-local-database.md)).
- Snapshot tests that pin the `--json` shapes (#158), and "What 0.x means" updated to the new 1.0 conditions (#164).

## Log

- 2026-11-24: file written from the road-to-1-0 plan.
- 2026-11-25: playground, evaluation runner, query spike, #143 and #29 added.
- 2026-11-25: milestone retitled with its version; #8, #129, #143 and #29 moved in; #157 to #159 and #162 to #165 created.
- 2026-11-26: spike #175 settled #8's approach: a hand-built command table on `parseArgs`, no CLI framework ([0032](../decisions/0032-hand-built-command-table-on-parseargs.md)); #8's scope and criteria updated; the one-step undo follow-up is #176.
- 2026-11-26: spike #143 found that a save interrupted after the second rename can leave a KB that passes `okb check`; keep three files and finish the save from a marker on the next load ([0033](../decisions/0033-finish-an-interrupted-save-keep-three-files.md)); three follow-up issues proposed, one file kept as the fallback.
- 2026-11-26: #8 built: the CLI is a table of command records (`packages/okb/src/commands/`), with one runner and the help and docs rendered from the records. `property`/`relationship` as real commands (step 8) and structured notes (tips as data) are not done.
- 2026-11-28: alpha 0.3.0-alpha.23 published from `prerelease/alpha` (#129); #111, #97, #158 and #164 merged into `serving`; the owner accepted decisions 0032 and 0033. #94 stays in the milestone and goes last; #112 and #157 next.
- 2026-11-28: spike #157 recommends one read-only query layer in the reader (`find`, `get`, `traverse`, `slots`, the shapes competency questions store), shared by the MCP server, `okb cq check` and a new query command ([0034](../decisions/0034-one-read-only-query-layer-in-the-reader.md), accepted); #94's scope grows by it.
- 2026-11-28: accepted decision 0034 and filed #182 (reader query layer), #183 (`cq check` and `export` call it), #184 (the query command) and #185 (docs); #94 now depends on #182.
- 2026-11-28: #190 made `property` and `relationship` real command records, with no argv rewrite left.
- 2026-11-28: #186 built decision 0033: a marker, `okb.json` renamed last, roll-forward on load and edit, flushed temp files (see the decision for the cost).
