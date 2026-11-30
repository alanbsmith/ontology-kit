/**
 * `okb export --format eval-cases`: the competency questions as cases an evaluation runner can load
 * (decision 0036). A case is a question, the names a correct answer holds, the nodes the question needs
 * (the facts a correct answer should retrieve) and the stored query that produces the names. A question
 * with no stored answer isn't a case: it is listed under `skipped`, so a runner never scores a question
 * that has no answer to compare with. The file names the KB and its released version, so a runner can
 * serve that release and check it served the right one. It reads the ontology and never writes it.
 */
import { join } from "node:path";
import { OkbError, type CompetencyQuestionNode, type Ontology } from "@ontology-kit/reader";
import { MANIFEST_FILE, readReleaseManifest, verifyRelease } from "./release.ts";

export const EVAL_CASES_FORMAT = "okb-eval-cases/1";

export interface EvalNeed {
  id: string;
  type: string;
  name: string;
}
export interface EvalCase {
  id: string;
  number: number;
  question: string;
  /** The stored query (see "Expected answers" in docs/FORMAT.md). */
  query: Record<string, unknown>;
  /** The names a correct answer holds. */
  expect: string[];
  match: "exact" | "includes";
  /** The classes, slots and instances the question needs: what a correct answer should retrieve. */
  needs: EvalNeed[];
}
export interface EvalCases {
  format: typeof EVAL_CASES_FORMAT;
  kb: {
    name: string;
    /** The release's id (from manifest.json), or null before the first release. */
    id: string | null;
    /** The released version these cases were exported from, or null before the first release. */
    version: string | null;
  };
  cases: EvalCase[];
  skipped: { id: string; number: number; question: string; reason: string }[];
  notes: string[];
}

export function exportEvalCases(ont: Ontology): EvalCases {
  const version = ont.manifest.version ?? null;
  const manifestFile = join(ont.root, MANIFEST_FILE);
  let id: string | null = null;
  if (version) {
    // A KB that names a version must have the release's manifest: verifyRelease throws when it is missing.
    const v = verifyRelease(ont.root);
    if (!v.ok) throw new OkbError(`The folder has changed since release ${version} (${v.problems[0]}), so cases exported now would name a version the files don't match. Cut a release first (okb release <version>), then export.`);
    id = readReleaseManifest(manifestFile).id;
  }
  const notes = version ? [] : ["This KB has no release yet, so the cases name no version. Cut one with `okb release <version>` so a runner can pin what it queries."];
  const cases: EvalCase[] = [];
  const skipped: EvalCases["skipped"] = [];
  for (const q of ont.numbered("CompetencyQuestion") as CompetencyQuestionNode[]) {
    const number = ont.displayNumber(q);
    if (!q.answer) {
      skipped.push({ id: q.id, number, question: q.text, reason: "no stored answer (okb cq answer)" });
      continue;
    }
    const needs = ont.targets(q.id, "NEEDS").map((t) => {
      const n = ont.require(t);
      return { id: n.id, type: n.type, name: ont.label(t) };
    });
    cases.push({ id: q.id, number, question: q.text, query: q.answer.query, expect: q.answer.expect, match: q.answer.match ?? "exact", needs });
  }
  return { format: EVAL_CASES_FORMAT, kb: { name: ont.meta.name || ont.manifest.name || "", id, version }, cases, skipped, notes };
}
