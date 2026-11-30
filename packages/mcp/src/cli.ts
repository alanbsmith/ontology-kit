#!/usr/bin/env node
// Usage: node src/cli.ts <ontology-folder> [--quotes full|locator|none] [--include-unverified] [--read-source] [--skills none|bundled|all]
//        [--snapshot-id <id> --snapshot-version <version>]
import path from "node:path";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { OkbMcpError } from "./errors.ts";
import { kbSkillNames, SKILL_SETS } from "./skills.ts";
import { loadForServing } from "./serving.ts";
import { createServer } from "./server.ts";
import { EVIDENCE_MODES, type Evidence } from "./tools.ts";

// `okb-mcp check <folder>` asks the competency questions through the tools instead of starting the server.
if (process.argv[2] === "check") process.exit(await (await import("./check-cli.ts")).main(process.argv.slice(3)));

// `okb-mcp skills [<folder>]`, `okb-mcp skills install` and `okb-mcp skills status` list, install and check the skills.
if (process.argv[2] === "skills") process.exit(await (await import("./skills-cli.ts")).main(process.argv.slice(3)));

const USAGE = `Usage: okb-mcp <ontology-folder> [--quotes full|locator|none] [--include-unverified] [--read-source] [--skills none|bundled|all]
                      [--snapshot-id <id> --snapshot-version <version>]

Serves an okb ontology (the folder with okb.json, nodes.jsonl and edges.jsonl) over MCP on stdio.

Other commands:
  okb-mcp check <ontology-folder>      ask the competency questions through the tools
  okb-mcp skills [<ontology-folder>]   list the skills the server can serve
  okb-mcp skills install               install the bundled skills into a skills folder
  okb-mcp skills status                check the installed skills against the bundled ones
Run one with --help for its options. A folder named check or skills has to be written ./check or ./skills,
or the word is taken as the command.

  --quotes full      show each rule's verbatim source quote and where it came from (default)
  --quotes locator   show only where it came from: document, heading, line, link
  --quotes none      show neither

  --include-unverified   also serve rules that haven't been verified against their quote.
                         By default they're held back, as \`okb export\` does, along with any
                         link whose \`rule\` property points at one.

  --read-source          also serve read_source: the text of a cited document, by heading or
                         line range, from the files the ontology's sources name. Off by default,
                         because it gives the agent the documents as well as the structure.
                         Works only with --quotes full, since the documents contain the quotes.

  --skills none      serve no skills
  --skills bundled   serve the skills this package ships, today query-kb, through the MCP
                     skills extension (default)
  --skills all       also serve the skills in the KB's skills/ folder. They're instructions
                     the KB's author wrote and the agent follows, so use \`all\` only for a KB
                     you trust.

  --snapshot-id <id> --snapshot-version <version>
                         report which data this is as the eval-kit://snapshot resource, JSON
                         {"id", "version"}, so an eval harness can check it before a run. The
                         model never sees it. Give both or neither.
`;

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const { positionals, values } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        quotes: { type: "string" },
        "include-unverified": { type: "boolean" },
        "read-source": { type: "boolean" },
        skills: { type: "string" },
        "snapshot-id": { type: "string" },
        "snapshot-version": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    return fail(`${(err as Error).message}\n\n${USAGE}`);
  }
})();
if (values.help) {
  console.error(USAGE);
  process.exit(0);
}
const dir = positionals[0];
if (!dir) fail(USAGE);

const quotes = values.quotes ?? "full";
if (!(EVIDENCE_MODES as readonly string[]).includes(quotes)) {
  fail(`--quotes must be one of ${EVIDENCE_MODES.join(", ")}, not "${quotes}".`);
}

if (values["read-source"] && quotes !== "full") {
  fail(`--read-source can't be combined with --quotes ${quotes}: read_source returns the documents' own text, quotes included. Use --quotes full, or leave --read-source off.`);
}

const skillSet = values.skills ?? "bundled";
if (!(SKILL_SETS as readonly string[]).includes(skillSet)) {
  fail(`--skills must be one of ${SKILL_SETS.join(", ")}, not "${skillSet}".`);
}

const snapshotId = values["snapshot-id"];
const snapshotVersion = values["snapshot-version"];
if ((snapshotId === undefined) !== (snapshotVersion === undefined) || snapshotId === "" || snapshotVersion === "") {
  fail("--snapshot-id and --snapshot-version go together, and neither can be empty.");
}
const snapshot = snapshotId && snapshotVersion ? { id: snapshotId, version: snapshotVersion } : undefined;

let loaded: ReturnType<typeof loadForServing>;
try {
  loaded = loadForServing(path.resolve(dir), { includeUnverified: values["include-unverified"] ?? false });
} catch (err) {
  fail(err instanceof OkbMcpError ? err.message : String(err));
}
const { ontology, held, root } = loaded;
if (held.rules > 0) {
  // stderr, so an operator sees it in the MCP client's logs without it reaching the agent.
  console.error(
    `okb-mcp: holding back ${held.rules} unverified rule${held.rules === 1 ? "" : "s"}` +
      `${held.links ? ` and ${held.links} link${held.links === 1 ? "" : "s"} they justify` : ""}. Use --include-unverified to serve them.`,
  );
}
let server: ReturnType<typeof createServer>;
try {
  server = createServer(ontology, {
    evidence: quotes as Evidence,
    readSource: values["read-source"] ? { root } : undefined,
    snapshot,
    skills: skillSet === "all" ? { kb: root } : (skillSet as "none" | "bundled"),
  });
} catch (err) {
  fail(err instanceof OkbMcpError ? err.message : String(err));
}
// Also stderr: which author-written instructions go out, or how many are held back.
const kbSkills = skillSet === "none" ? [] : kbSkillNames(root);
if (skillSet === "all" && kbSkills.length > 0) {
  console.error(`okb-mcp: serving ${kbSkills.length} skill${kbSkills.length === 1 ? "" : "s"} from the KB's skills/ folder: ${kbSkills.join(", ")}.`);
} else if (skillSet === "bundled" && kbSkills.length > 0) {
  console.error(`okb-mcp: the KB has ${kbSkills.length} skill${kbSkills.length === 1 ? "" : "s"} in skills/ that aren't served. Use --skills all to serve ${kbSkills.length === 1 ? "it" : "them"}.`);
}
await server.connect(new StdioServerTransport());
