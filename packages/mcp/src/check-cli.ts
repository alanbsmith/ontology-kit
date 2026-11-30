// The `okb-mcp check` subcommand: argument handling and output. The checking is in check.ts.
import path from "node:path";
import { parseArgs } from "node:util";
import { describeResult, checkQuestionsThroughServer } from "./check.ts";
import { OkbMcpError } from "./errors.ts";
import { loadForServing } from "./serving.ts";

const USAGE = `Usage: okb-mcp check <ontology-folder> [--include-unverified] [--json]

Asks each competency question's stored query (okb cq answer) through the server's tools, as an agent
would, and compares the names the tools list with the expected answer. Prints pass, fail or "can't be
asked through the tools" for each question, and exits 1 when any fails, as \`okb cq check\` does.

Like the server, it holds back unverified rules, and any link whose \`rule\` property points at one. A
question whose answer comes through such a link fails here and can still pass in \`okb cq check\`, which
reads every file. Add --include-unverified to see what the question gets when they're served.

  --include-unverified   also serve rules that haven't been verified, as the server's flag does (by default they and the links to them are held back)
  --json                 print the results as JSON
`;

/** Runs the check and returns the exit code: 0 when every answered question passes, 1 on a failure, 2 on a usage error. */
export async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { "include-unverified": { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    });
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (parsed.values.help) {
    console.error(USAGE);
    return 0;
  }
  const dir = parsed.positionals[0];
  if (!dir || parsed.positionals.length > 1) {
    console.error(USAGE);
    return 2;
  }
  try {
    const { ontology, held } = loadForServing(path.resolve(dir), { includeUnverified: parsed.values["include-unverified"] ?? false });
    if (held.rules > 0) {
      console.error(`okb-mcp: holding back ${held.rules} unverified rule${held.rules === 1 ? "" : "s"}. Use --include-unverified to serve them.`);
    }
    const results = await checkQuestionsThroughServer(ontology);
    if (parsed.values.json) console.log(JSON.stringify(results, null, 2));
    else for (const line of results.length ? results.map(describeResult) : ["No competency questions yet."]) console.log(line);
    return results.some((r) => r.status === "fail" || r.status === "unsupported") ? 1 : 0;
  } catch (err) {
    if (err instanceof OkbMcpError) {
      console.error(err.message);
      return 2;
    }
    throw err;
  }
}
