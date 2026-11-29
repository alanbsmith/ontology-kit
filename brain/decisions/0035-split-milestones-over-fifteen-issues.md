---
summary: Keep a milestone to about 10–15 issues. When planning puts it over that, split it into separate milestones, each with its own epic, integration branch and PR to main.
status: accepted
decided-by: owner
date: 2026-11-29
updated: 2026-11-29
links: ["milestones/README.md", "milestones/serving-a-kb.md", "milestones/maintaining-a-kb.md"]
---

# 0035: Split a milestone that grows past 10–15 issues

**Decision:** a milestone holds about 10–15 issues. The number is a guide, not a hard limit. When planning (or a review that files follow-ups) puts a milestone past it, split it into separate milestones before dispatching more work: each gets its own GitHub milestone, epic, integration branch and PR to `main`, and they're ordered in [road-to-1-0.md](../milestones/road-to-1-0.md). Split along a line that ships on its own, so each part can merge and release without waiting for the others.

**Why:** the large milestones were hard to run. Maintaining a KB reached 17 issues, Serving a KB (0.3.0) reached 32 and Approachable docs 40. A big milestone means a long-lived integration branch that drifts from `main`, one PR too large to review well, an epic checklist too long to steer by, and a parent session whose context fills before the work is done.

**Consequences:** the `run-milestone` skill checks the issue count while planning and proposes a split when it's over the guide. A milestone already over it is split at its next clean boundary rather than finished as one.
