/**
 * `okb check`: the one answer to "is this KB safe to merge?". It reads the folder and never writes it
 * or takes the lock. Each check is one entry in CHECK_STEPS; to add a check (the ledger check, `okb cq check`),
 * add an entry and, if it handles a rule that `validate` also reports, list the rule in its `rules`.
 */
import type { Ontology } from "@ontology-kit/reader";
import { loadSourcePages, runChecks, type CheckContext } from "./checks.ts";
import { checkQuestions, describeResult } from "./cqanswer.ts";
import { compareVersions as compareSemver } from "./release.ts";
import type { Finding } from "./types.ts";

export type StepStatus = "pass" | "warn" | "fail";

export interface StepResult {
  id: string;
  title: string;
  status: StepStatus;
  /** One line saying what was found, for the summary. */
  summary: string;
  /** What a reviewer should look at, one entry per problem. */
  problems: string[];
}

export interface CheckInput {
  ont: Ontology;
  /** The report of `validate --all` (nothing hidden). */
  findings: Finding[];
  /** The okb version running this check. */
  installed: string;
}

export interface CheckStep {
  id: string;
  title: string;
  /** Rules this step reports. `validation` leaves them out so a problem shows once. */
  rules?: string[];
  run(input: CheckInput): Omit<StepResult, "id" | "title">;
}

const open = (fs: Finding[]) => fs.filter((f) => !f.explainedBy);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Compare `a.b.c[-pre]` versions (a leading `v` and `+build` are ignored): negative when `a` is older than `b`. Null for text that isn't a version. */
export function compareVersions(a: string, b: string): number | null {
  const core = (v: string) => /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+.*)?$/.exec(v.trim())?.[1];
  const x = core(a), y = core(b);
  return x && y ? compareSemver(x, y) : null;
}

const SAVE_LEFTOVERS_RULE = "struct-no-save-leftovers";
const QUOTE_RULES = ["prov-quote-current"];
const VERIFY_RULES = ["prov-verified", "prov-cites-quote"];

/** The checks, in the order they're reported. */
export const CHECK_STEPS: CheckStep[] = [
  {
    id: "validate",
    title: "Validation (okb validate --all)",
    run({ findings }) {
      const claimed = new Set(CHECK_STEPS.flatMap((s) => s.rules ?? []));
      const mine = open(findings).filter((f) => !claimed.has(f.rule));
      const errors = mine.filter((f) => f.severity === "error");
      const warnings = mine.filter((f) => f.severity === "warning").length;
      const tail = warnings ? ` (${plural(warnings, "warning")} ${warnings === 1 ? "doesn't" : "don't"} block a merge; okb validate --all lists them)` : "";
      // Leftovers of an interrupted save say the files may not belong together, which the other warnings don't, so show them here.
      const torn = mine.filter((f) => f.rule === SAVE_LEFTOVERS_RULE);
      return errors.length
        ? { status: "fail", summary: `${plural(errors.length, "error")}${tail}`, problems: [...errors, ...torn].map((f) => `${f.rule}: ${f.message}`) }
        : torn.length
          ? { status: "warn", summary: `no errors, but a save was cut short${tail}`, problems: torn.map((f) => `${f.rule}: ${f.message}`) }
          : { status: "pass", summary: `no errors${tail}`, problems: [] };
    },
  },
  {
    id: "quotes",
    title: "Quotes are still in their sources",
    rules: QUOTE_RULES,
    run({ ont, findings }) {
      // A quote that can't be checked fails too: in CI a missing source file means the check proved nothing.
      // A quote that only moved is still in its source (the validator reports it at info level), so it doesn't fail.
      const found = open(findings).filter((f) => QUOTE_RULES.includes(f.rule));
      const bad = found.filter((f) => f.severity !== "info");
      const moved = found.length - bad.length;
      const unchecked = ont.ofType("Source").filter((s) => !s.localPath && ont.sources(s.id, "PART_OF").some((i) => ont.get(i)?.type === "SourceLocation")).length;
      const notes = [
        unchecked ? `${plural(unchecked, "source")} with quotes has no localPath, so its quotes weren't checked` : "",
        moved ? `${plural(moved, "quote")} moved; okb source refresh --all updates them` : "",
      ].filter(Boolean);
      const note = notes.length ? ` (${notes.join("; ")})` : "";
      return bad.length
        ? { status: "fail", summary: `${plural(bad.length, "quote")} can't be matched${note}`, problems: bad.map((f) => f.message) }
        : { status: unchecked ? "warn" : "pass", summary: `every checked quote is still in its source${note}`, problems: [] };
    },
  },
  {
    id: "verification",
    title: "Rules and extracted facts are verified",
    rules: VERIFY_RULES,
    run({ findings }) {
      const bad = open(findings).filter((f) => VERIFY_RULES.includes(f.rule));
      return bad.length
        ? { status: "fail", summary: `${plural(bad.length, "problem")}: something unverified, not supported by its quote, or without a quote`, problems: bad.map((f) => f.message) }
        : { status: "pass", summary: "nothing is unverified, unsupported or waiting for approval", problems: [] };
    },
  },
  {
    id: "competency-questions",
    title: "Competency questions are still answered (okb cq check)",
    run({ ont }) {
      const results = checkQuestions(ont);
      const failed = results.filter((r) => r.status === "fail");
      const none = results.filter((r) => r.status === "none").length;
      const tail = none ? ` (${plural(none, "question")} with no answer stored)` : "";
      return failed.length
        ? { status: "fail", summary: `${plural(failed.length, "question")} no longer get the expected answer${tail}`, problems: failed.map(describeResult) }
        : { status: "pass", summary: `${results.length - none} of ${plural(results.length, "question")} get the expected answer${tail}`, problems: [] };
    },
  },
  {
    id: "okb-version",
    title: "okb version",
    run({ ont, installed }) {
      const pinned = ont.manifest.okbVersion;
      if (!pinned) return { status: "pass", summary: `installed ${installed}; the KB pins no version (okbVersion in okb.json)`, problems: [] };
      const cmp = compareVersions(installed, pinned);
      if (cmp === null) return { status: "warn", summary: `okbVersion '${pinned}' in okb.json isn't a version like 1.2.3`, problems: [] };
      return cmp < 0
        ? { status: "warn", summary: `installed ${installed} is older than the ${pinned} this KB pins; install ${pinned} or newer (npm i -g @ontology-kit/okb@${pinned})`, problems: [] }
        : { status: "pass", summary: `installed ${installed}, pinned ${pinned}`, problems: [] };
    },
  },
];

export interface CheckReport {
  ok: boolean;
  installed: string;
  pinned: string | null;
  steps: StepResult[];
}

/** Run every check. Reads the folder and its source files; writes nothing. */
export async function runCheck(ont: Ontology, installed: string): Promise<CheckReport> {
  const ctx: CheckContext = { pages: await loadSourcePages(ont) };
  const { findings } = runChecks(ont, { all: true }, ctx);
  const steps = CHECK_STEPS.map((s) => ({ id: s.id, title: s.title, ...s.run({ ont, findings, installed }) }));
  return { ok: steps.every((s) => s.status !== "fail"), installed, pinned: ont.manifest.okbVersion ?? null, steps };
}
