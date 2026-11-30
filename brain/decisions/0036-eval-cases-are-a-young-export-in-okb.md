---
summary: An eval case is a competency question with a stored answer. okb writes them with `okb export --format eval-cases`, a small JSON file marked young, that names the released KB version. A runner serves that release through the MCP server and checks the snapshot it reports.
status: accepted
decided-by: owner, on a recommendation
date: 2026-11-29
updated: 2026-11-29
links: ["#165", "#94", "#97", "#98", "0030-an-evaluation-runner-for-goal-6.md", "0034-one-read-only-query-layer-in-the-reader.md", "packages/okb/src/export-eval-cases.ts"]
---

# 0036: Eval cases are a young export in okb

**Decision:** an eval case is one competency question that has a stored answer ([0030](0030-an-evaluation-runner-for-goal-6.md) says what the runner is for). `okb export --format eval-cases` writes the cases as one JSON file.

A case holds:

- `question`: the question's text, plus its `id` and display `number`.
- `expect` and `match`: the names a correct answer holds, and whether others may come back (`exact` or `includes`), as `okb cq answer` stores them.
- `query`: the stored query that produces those names ([0034](0034-one-read-only-query-layer-in-the-reader.md)).
- `needs`: the classes, slots and instances the question `NEEDS` (`{id, type, name}`). These are the facts a correct answer should retrieve. A runner can compare them with what the agent's tool calls touched, to tell "asked for the wrong things" from "the facts weren't in the KB".

A question with no stored answer isn't a case. It is listed under `skipped` with a reason, so a runner never scores a question that has nothing to compare with.

**Pinning.** The file's `kb` object holds `name`, `id` and `version`: the release's id and version from `manifest.json` (`okb release`). Export refuses to run if the folder changed since that release, so the version always names the bytes the cases came from. Before a first release `id` and `version` are `null` and a note says to cut a release. A runner points the server at the release folder and says which version it expects:

```bash
okb-mcp <kb folder> --snapshot-id <kb.id> --snapshot-version <kb.version>
```

The server then reports those two values at `eval-kit://snapshot`, and the runner compares them with the file's `kb` object before it scores anything. To serve exactly the cut bytes and not later edits, the runner serves `releases/<version>/` or a checkout of the release's git tag.

**Stable surface or adapter.** Part of okb, as a small documented shape, marked young in [FORMAT.md](../../docs/FORMAT.md)'s terms: it may change in any release before 1.0 and gets a decision before it is promised. The format string is `okb-eval-cases/1`, so a runner can refuse a version it doesn't know.

**Why:**

- Everything a case holds already lives in the KB (question, answer, needs, release), so the export only reads it. An adapter outside okb would have to learn the answer storage and `NEEDS` edges, which are okb's own.
- The shape is plain JSON with no runner's name in it, which keeps okb independent of any one runner ([0030](0030-an-evaluation-runner-for-goal-6.md)). A runner that wants another layout converts this file, which is a few lines.
- It is a format on the export command and not a new command, so there is one command more to freeze, not two.

**An eval case and a competency question.** An eval case is a view of a competency question, not a second thing to keep. Both hold the same question, answer and `needs`, and they serve different purposes: a competency question tests the KB (does it hold the answer, checked by `okb cq check` and `okb-mcp check`), and an eval case tests an agent (does it retrieve the right facts and answer correctly). The export only reads the competency question, so the two can't drift. If a runner later needs something a competency question doesn't hold, such as alternative phrasings, distractors or a grading rubric, that is a new decision and not a reason to copy the question into a second store.

**Weighed:**

- **An adapter package per runner.** Rejected for now: runners' case formats are young, and each adapter would copy okb's answer storage. Revisit if a second runner needs a layout this one can't convert.
- **Promise it as stable at 1.0.** Not yet: one runner has used it. It joins the 1.0 promise only after a decision that says so.
- **Put the expected facts in the file as rows** (every value the query returns, with its source). Rejected: `needs` plus `query` is enough to find them, and rows would copy KB data into a file that drifts.

**Out of scope:** running or grading evals, and the deterministic checks of the MCP tools ([#98](https://github.com/alanbsmith/ontology-kit/issues/98)).

**Left open when accepted** (revisit when a runner needs them):

1. Is `needs` the right "expected retrieval", or does the runner want the facts themselves (the rows `query` returns, with sources)?
2. Should export refuse an unreleased KB (today it writes `null` and a note, so the espresso example works)?
3. Should the file be promised stable at 1.0, or stay young until a second runner uses it?
4. Does the runner want one file per release, named by version, so old runs can be repeated?
