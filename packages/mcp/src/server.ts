// The MCP server: five tools over an okb ontology, and read_source when asked. Started by cli.ts.
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Ontology } from "@ontology-kit/reader";
import { z } from "zod";
import { OkbMcpError } from "./errors.ts";
import { loadSkills, serveSkills } from "./skills.ts";
import { readSource } from "./source.ts";
import { describeOntology, find, get, listRules, traverse, type Evidence } from "./tools.ts";

export interface ServerOptions {
  /** What tool results show of the evidence behind a rule. Default: the full quote. */
  evidence?: Evidence;
  /**
   * Also serve `read_source`, which returns the text of a cited source document by heading or line range, and
   * show each source's `localPath` in results. `root` is the ontology folder that each `localPath` is relative
   * to: `loadForServing` returns it. Needs `evidence: "full"`. Default: off.
   */
  readSource?: { root: string };
  /**
   * Report which data this server loaded, as Eval Kit's snapshot resource: `eval-kit://snapshot`, served as
   * JSON `{"id", "version"}`. It's a resource, not a tool, so the model never sees it. Default: not served.
   */
  snapshot?: Snapshot;
  /**
   * Which skills to serve through the MCP skills extension. `"bundled"` serves the skills this package ships
   * (`query-kb`). `{ kb }` serves those plus the skill folders in `<kb>/skills/`, where `kb` is the ontology
   * folder (`loadForServing` returns it as `root`); those are instructions the KB's author wrote, so pass it only
   * for a KB you trust. `"none"` serves no skills and the server advertises no skills capability. Default: `"bundled"`.
   */
  skills?: "none" | "bundled" | { kb: string };
}

export interface Snapshot {
  id: string;
  version: string;
}

/** The resource URI Eval Kit reads a server's snapshot report from. */
export const SNAPSHOT_URI = "eval-kit://snapshot";

/** This package's version, read from its package.json (one level above both src/ and dist/). */
export const VERSION: string = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

/** Wording for the tool descriptions, which the model reads: they must match what the results actually contain. */
function evidenceWording(evidence: Evidence) {
  switch (evidence) {
    case "full":
      return {
        search: "names, descriptions, rule statements and quoted source text",
        get: "the rules that govern it, and the verbatim source passages behind them",
        rules: "the verbatim quote it came from",
        ruleQuery: "Words to look for in the rule or its quote",
      };
    case "locator":
      return {
        search: "names, descriptions and rule statements",
        get: "the rules that govern it, and where in the source documents each came from",
        rules: "where in the source documents it came from",
        ruleQuery: "Words to look for in the rule",
      };
    case "none":
      return {
        search: "names, descriptions and rule statements",
        get: "and the rules that govern it",
        rules: "its statement",
        ruleQuery: "Words to look for in the rule",
      };
  }
}

/**
 * Builds the server for an ontology. The ontology is served as given: to hold back rules that aren't
 * verified, load it with `loadForServing`.
 */
export function createServer(ont: Ontology, { evidence = "full", readSource: readSourceOptions, snapshot, skills = "bundled" }: ServerOptions = {}): McpServer {
  const withReadSource = readSourceOptions !== undefined;
  if (withReadSource && !readSourceOptions.root) throw new OkbMcpError("read_source needs the ontology folder: pass `readSource: { root }`, where root is what loadForServing returns.");
  if (withReadSource && evidence !== "full") {
    throw new OkbMcpError(
      `read_source returns the documents' own text, quotes included, so it can't be served with evidence "${evidence}". Use "full", or leave read_source off.`,
    );
  }
  const name = String(ont.meta.name || "ontology");
  const words = evidenceWording(evidence);
  const server = new McpServer({ name: `okb-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, version: VERSION });

  /** Runs a tool, returning ordinary mistakes (unknown names) to the model as tool errors it can act on. */
  const run = (fn: () => string) => {
    try {
      return { content: [{ type: "text" as const, text: fn() }] };
    } catch (err) {
      if (err instanceof OkbMcpError) return { content: [{ type: "text" as const, text: err.message }], isError: true };
      throw err;
    }
  };

  server.registerTool(
    "describe_ontology",
    {
      description:
        `Overview of the ${name} knowledge base: what it covers, the class hierarchy, properties, relationships and how many rules it holds. Call this first to learn what exists and what to search for.`,
    },
    async () => run(() => describeOntology(ont, evidence)),
  );

  server.registerTool(
    "find",
    {
      description:
        `Search or filter the knowledge base. Free-text \`query\` matches ${words.search}. ` +
        "`class` lists the members of a class (including subclasses). `where` filters on values the thing has: " +
        "where={shippedIn: \"lumen-web\"}, or \"*\" for any value. `allows` filters classes by the values their properties permit: " +
        "allows={size: \"large\"} finds components that support a large size. Abstract categories are left out of filtered results, so you get the " +
        "members. Use this for 'which ...' and 'list every ...' questions.",
      inputSchema: {
        query: z.string().optional().describe("Words to search for"),
        type: z.enum(["class", "instance", "slot", "rule", "source"]).optional().describe("Only return this kind of thing"),
        class: z.string().optional().describe("Only members (and subclasses) of this class"),
        where: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
          .describe("Property or relationship name → the value it has (\"*\" for any value)"),
        allows: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
          .describe("Property name → a value the class permits (\"*\" for classes that have the property)"),
        limit: z.number().int().min(1).max(200).optional().describe("Maximum results (default 25)"),
      },
    },
    async (args) => run(() => find(ont, args, evidence, withReadSource)),
  );

  server.registerTool(
    "get",
    {
      description:
        "Everything the knowledge base says about one class, instance, property, relationship, rule or source: description, properties, " +
        `relationships (with conditions), ${words.get}. Accepts a name or id.`,
      inputSchema: { name: z.string().describe("Name or id, such as Button, lumen-web, or rule.modals-must-trap-focus-while-open") },
    },
    async ({ name }) => run(() => get(ont, name, evidence, withReadSource)),
  );

  server.registerTool(
    "traverse",
    {
      description:
        "Follow one relationship from one or more starting points. Use for questions that connect things " +
        "('what is preferred over X', 'what is built on Y'). `depth` follows the relationship further (up to 3).",
      inputSchema: {
        from: z.array(z.string()).min(1).describe("Names of the starting classes or instances"),
        relationship: z.string().describe("Relationship name, such as preferredOver (see describe_ontology)"),
        direction: z.enum(["out", "in"]).optional().describe("out follows links away from the start; in reads them backwards"),
        depth: z.number().int().min(1).max(3).optional().describe("How many hops (default 1)"),
      },
    },
    async (args) => run(() => traverse(ont, args)),
  );

  server.registerTool(
    "list_rules",
    {
      description:
        `List documented rules and recommendations, each with its modality (MUST, SHOULD, MUST_NOT...) and ${words.rules}. ` +
        "Filter by what it governs, by modality, or by text. Rules from parent classes are included for a class.",
      inputSchema: {
        about: z.string().optional().describe("Class or instance the rules should govern"),
        modality: z.string().optional().describe("MUST, MUST_NOT, SHOULD or MAY"),
        query: z.string().optional().describe(words.ruleQuery),
        limit: z.number().int().min(1).max(100).optional().describe("Maximum rules (default 25)"),
      },
    },
    async (args) => run(() => listRules(ont, args, evidence)),
  );

  if (withReadSource) {
    server.registerTool(
      "read_source",
      {
        description:
          "Read the original text of a source document: one section by heading, or a range of lines. Use the document, heading and " +
          "line numbers that other results cite. With neither heading nor lines it returns the document's outline. Long sections " +
          "are cut off with a note saying which lines to ask for next.",
        inputSchema: {
          source: z.string().describe("Name of the source document, such as Button"),
          heading: z.string().optional().describe("Heading to read, or a path such as \"Examples › Grow Prop\""),
          lines: z.string().optional().describe("Line range such as \"40-72\", or one line"),
        },
      },
      async (args) => run(() => readSource(ont, readSourceOptions!.root, args)),
    );
  }

  if (snapshot) {
    if (!snapshot.id || !snapshot.version) throw new OkbMcpError("A snapshot needs a non-empty id and version.");
    const report = JSON.stringify({ id: snapshot.id, version: snapshot.version });
    server.registerResource(
      "snapshot",
      SNAPSHOT_URI,
      { title: "Snapshot", description: "The data snapshot this server serves, for an eval harness to verify.", mimeType: "application/json" },
      (uri) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: report }] }),
    );
  }

  if (skills !== "none") serveSkills(server, loadSkills(skills));

  return server;
}
