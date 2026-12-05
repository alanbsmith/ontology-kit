---
summary: Keep FORWARD_MERGE_TOKEN as a secret of a `forward-merge` environment that only `main` may deploy to, not as a repository secret, and make it a fine-grained PAT.
status: accepted
decided-by: owner
date: 2026-12-05
updated: 2026-12-05
links: [".github/workflows/forward-merge.yml", "CONTRIBUTING.md", "decisions/0010-trusted-publishing-only.md"]
---

# 0038: The forward-merge token lives in a main-only environment

**Decision:** `FORWARD_MERGE_TOKEN` is a secret of the `forward-merge` environment, whose deployment branches allow only `main`, with no required reviewer. The forward-merge job names that environment and keeps its `main`-only guard. The token is a fine-grained PAT with contents, pull requests and workflows write access, not a GitHub App installation token.

**Why:** the token can push to `prerelease/alpha` past its branch rule, and a push there publishes an alpha. As a repository secret, any workflow run could read it, including a copy of `forward-merge.yml` that someone with push access edits and runs on another branch; a trigger or `if:` in the file only guards the copy on `main`. An environment's allowed branches are checked by GitHub, not by the file, which is how the `release` environment already guards publishing ([decision 0010](0010-trusted-publishing-only.md)). No reviewer, so forward merges stay automatic. An installation token stored as a secret expires within the hour, and workflows access is needed for a merge that changes `.github/workflows/`.

**Consequences:** setup order matters. The environment is created, limited to `main` and given the secret before the workflow that names it merges, because a run that names a missing environment creates one with no limits; the repository secret is deleted only after a forward merge has worked from the environment. The PAT expires, so its date is noted and the secret replaced before then. The same change hardened the workflow's script: the auth header is passed with `--config-env`, `GH_TOKEN` is set only on the step that calls `gh`, a conflict is detected by unmerged files rather than `MERGE_HEAD`, the open-PR lookup ignores forks, the conflict branch is never force-pushed, and the same-files skip merges anyway when `main` reaches a stable tag alpha doesn't.
