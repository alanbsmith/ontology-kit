---
summary: Where Ontology Kit stands and why the current focus is the focus.
updated: 2026-11-30
---

# Now

**Version:** 0.3.0, released 2026-11-30 (#201), with the meta-KB at 2.8.1 and the `okb-lpg/3` file format. It is the first release of `@ontology-kit/mcp`, and all four packages share the version. 0.2.0 (2026-11-24, #148) was the first to ship `@ontology-kit/reader`, the renamed file-format package (#146).

## Focus

The road to 1.0 is planned. 0.3.0 Serving a KB shipped on 2026-11-30, and 0.4.0 Team guardrails is next. The plan is in [milestones/road-to-1-0.md](milestones/road-to-1-0.md): six user goals (decisions 0021 to 0031 in [decisions/](decisions/)), then 0.3.0 Serving a KB, 0.4.0 Team guardrails with cross-KB references, 0.5.0 Component docs extraction with the tokens and icons KBs, 0.6.0 Subject-matter experts, a soak of 0.7.0 and 0.8.0, and 1.0.0. The owner approved it, and GitHub matches it: each milestone's title carries its version, each has an epic (label `epic`), and Discussion #105 now holds only the vision, with the plan here (decision 0031).

Before it, the [Maintaining a KB](milestones/maintaining-a-kb.md) work shipped in 0.2.0. The Create a Project Brain milestone is done and merged.

## Next

Plan and start 0.4.0 Team guardrails (epic #89), which now also holds #179 (50k-node scaling, not blocking). Open questions are in [open-questions.md](open-questions.md). Two small follow-ups from 0.3.0 are filed and unscheduled: #197 (structured tool output for `okb-mcp check`) and #198 (check the snapshot against the KB's manifest).

## Why this order

A KB has to be installable before anyone keeps one, safe to change before a team shares one, and stable before tools depend on it, so Packaging and Maintaining a KB came first. Serving comes next because it produces the reader's first real consumer and feeds the health report in Team guardrails. Everything that changes the file format lands by 0.4.0, so the soak can prove the CLI stable before 1.0. The full reasons are in [milestones/road-to-1-0.md](milestones/road-to-1-0.md).

## Blocked or waiting

Nothing recorded. Check the board.
