---
summary: A workflow run creates the stable release tag with the owner's token, gated by approval of the `release-tag` environment, instead of the owner pushing the tag from a laptop.
status: proposed
decided-by: owner
date: 2026-12-06
updated: 2026-12-06
links: [".github/workflows/release.yml", "scripts/release.ts", "CONTRIBUTING.md#cutting-a-release", "decisions/0010-trusted-publishing-only.md", "decisions/0038-forward-merge-token-in-a-main-only-environment.md"]
---

# 0039: Release tags come from a workflow run, approved in the `release-tag` environment

**Decision:** Running Release with a `version` and dry-run off checks the commit, before any of its code runs (a run with a version must start from `main`, even as a dry run; the commit is on `main`, package versions equal the version, `release.ts check` passes, the tag is absent or already on that commit), then a job in the `release-tag` environment creates the annotated tag `vX.Y.Z` there with `RELEASE_TOKEN`, a fine-grained PAT of the owner (Contents read and write, this repository only) stored as a secret of that environment, which allows only `main` and needs the owner's approval. The job never moves or deletes a tag and publishes nothing. The tag it pushes starts the existing `v*` tag run, which publishes with its own approval. A run with a version runs no CI and packs nothing, and skips the tag job when the tag is already on that commit. A tag pushed by hand still works. After a stable publish, the tag run dispatches `forward-merge.yml` on `main` with `GITHUB_TOKEN`.

**Why:** tagging from a laptop is a manual step that is easy to get wrong (wrong commit, stale checkout) and has to be followed by a hand-run forward merge. The workflow checks what the tag should point at before it is created. A tag pushed with `GITHUB_TOKEN` starts no workflow, so the token has to be the owner's; as an admin, the owner already bypasses the `v*` tag ruleset, so no ruleset change was needed.

**Consequences:** the guard on release tags moves from "who can push a `v*` tag" to "who can approve the `release-tag` environment". The token lives in that environment, not in `release`, so the publish jobs can't read it and `release` keeps allowing only `v*` and `prerelease/alpha`. A new tag created by a run costs two approvals (the tag job, then the tag run's publish); a tag pushed by hand costs one, as before. The PAT expires on 2027-12-06 and must be renewed before then; until it is, tagging by hand still works. Only the tag job reads the token, and the environment keeps a copy of the workflow on another branch from reading it, as with [decision 0038](0038-forward-merge-token-in-a-main-only-environment.md).
