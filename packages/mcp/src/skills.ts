// Serves skills through the MCP skills extension (SEP-2640, `io.modelcontextprotocol/skills`): the bundled `query-kb`
// skill and any skill folders in the KB's own `skills/` folder. Used by server.ts.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { OkbMcpError } from "./errors.ts";

/** The capability name a host looks for. */
export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
/** The folder in a KB folder that holds the KB's own skills, one folder per skill. */
export const KB_SKILLS_FOLDER = "skills";

/** Limits. The file count and total size are the extension's own; the rest are ours. */
export const SKILL_LIMITS = {
  /** Files in one skill, `SKILL.md` included. */
  files: 512,
  /** Total bytes of one skill's files (16 MiB). */
  bytes: 16 * 1024 * 1024,
  /** Bytes in `SKILL.md`, because a host puts the whole file in the agent's context. */
  skillMd: 100_000,
  nameLength: 64,
  descriptionLength: 1024,
} as const;

/** How long a host may reuse a listing. Digests only change when the server restarts on changed files. */
const TTL_MS = 300_000;

interface SkillFile {
  uri: string;
  bytes: Buffer;
  digest: string;
  size: number;
}

export interface Skill {
  name: string;
  uri: string;
  frontmatter: Record<string, unknown>;
  files: SkillFile[];
}

/** The folder of the skills this package bundles. Both `src/` and `dist/` sit one level below the package root. */
const BUNDLED = new URL("../skills", import.meta.url);
/** The same folder as a path. */
export const BUNDLED_SKILLS_DIR = fileURLToPath(BUNDLED);

/** Every file under a folder, as paths relative to it with `/` separators, sorted by code point so the order never varies. */
function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue; // .DS_Store, editor files
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new OkbMcpError(`Skill file ${path.join(dir, r)} is a symbolic link. Skills can't contain links; copy the file in.`);
    if (entry.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function parseFrontmatter(text: string, where: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) throw new OkbMcpError(`${where} must start with a frontmatter block (--- lines) holding \`name\` and \`description\`.`);
  let data: unknown;
  try {
    data = parseYaml(m[1]!);
  } catch (err) {
    throw new OkbMcpError(`The frontmatter of ${where} isn't valid YAML: ${(err as Error).message.split("\n")[0]}`);
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) throw new OkbMcpError(`The frontmatter of ${where} must be a list of \`key: value\` lines.`);
  return JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
}

/** Reads and checks one skill folder. Throws `OkbMcpError` naming the folder and what's wrong. */
export function loadSkill(dir: string): Skill {
  const folder = path.basename(dir);
  const skillMd = path.join(dir, "SKILL.md");
  if (!existsSync(skillMd)) throw new OkbMcpError(`Skill folder ${dir} has no SKILL.md.`);
  if (!statSync(skillMd).isFile()) throw new OkbMcpError(`${skillMd} isn't a file. A skill folder needs a SKILL.md file.`);
  const rels = walk(dir);
  if (rels.length > SKILL_LIMITS.files) throw new OkbMcpError(`Skill ${folder} has ${rels.length} files; the limit is ${SKILL_LIMITS.files}.`);
  const files = rels.map((rel) => {
    const bytes = readFileSync(path.join(dir, rel));
    return { rel, bytes };
  });
  const total = files.reduce((n, f) => n + f.bytes.length, 0);
  if (total > SKILL_LIMITS.bytes) throw new OkbMcpError(`Skill ${folder} is ${total} bytes; the limit is ${SKILL_LIMITS.bytes}.`);
  const main = files.find((f) => f.rel === "SKILL.md")!;
  if (main.bytes.length > SKILL_LIMITS.skillMd) {
    throw new OkbMcpError(`${skillMd} is ${main.bytes.length} bytes; the limit is ${SKILL_LIMITS.skillMd}. Move detail into other files in the folder.`);
  }
  const frontmatter = parseFrontmatter(main.bytes.toString("utf8"), skillMd);
  const { name, description } = frontmatter;
  if (typeof name !== "string" || typeof description !== "string" || !name || !description.trim()) {
    throw new OkbMcpError(`The frontmatter of ${skillMd} needs a \`name\` and a \`description\`, both text.`);
  }
  if (name !== folder) throw new OkbMcpError(`The frontmatter \`name\` of ${skillMd} is "${name}", but its folder is "${folder}". They must match.`);
  if (name.length > SKILL_LIMITS.nameLength || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
    throw new OkbMcpError(`Skill name "${name}" must be lowercase letters, digits and single hyphens, at most ${SKILL_LIMITS.nameLength} characters.`);
  }
  if (description.length > SKILL_LIMITS.descriptionLength) {
    throw new OkbMcpError(`The \`description\` of ${skillMd} is ${description.length} characters; the limit is ${SKILL_LIMITS.descriptionLength}.`);
  }
  return {
    name,
    uri: `skill://${name}/SKILL.md`,
    frontmatter,
    files: files.map(({ rel, bytes }) => ({
      uri: `skill://${name}/${rel.split("/").map(encodeURIComponent).join("/")}`,
      bytes,
      digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
      size: bytes.length,
    })),
  };
}

/** The KB's `skills/` folder as a link: it could lead anywhere, so it is refused as a skill link inside it is. */
export function isLinkedSkillsRoot(skillsDir: string): boolean {
  try {
    return lstatSync(skillsDir).isSymbolicLink();
  } catch {
    return false;
  }
}

function loadFolder(skillsDir: string): Skill[] {
  if (isLinkedSkillsRoot(skillsDir)) throw new OkbMcpError(`${skillsDir} is a symbolic link. The ${KB_SKILLS_FOLDER}/ folder has to be a real folder inside the KB, with the skill folders in it.`);
  if (!existsSync(skillsDir)) return [];
  const names = readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith("."))
    .map((e) => {
      if (!e.isDirectory() || lstatSync(path.join(skillsDir, e.name)).isSymbolicLink()) {
        throw new OkbMcpError(`${path.join(skillsDir, e.name)} isn't a skill folder. ${KB_SKILLS_FOLDER}/ holds only folders, one per skill.`);
      }
      return e.name;
    })
    .sort();
  return names.map((n) => loadSkill(path.join(skillsDir, n)));
}

/** The skill sets the CLI offers, as `--skills` values. */
export const SKILL_SETS = ["none", "bundled", "all"] as const;

/** The names of the skill folders in `<kbRoot>/skills/`, sorted, without reading or checking them. */
export function kbSkillNames(kbRoot: string): string[] {
  const dir = path.join(kbRoot, KB_SKILLS_FOLDER);
  if (!existsSync(dir) || isLinkedSkillsRoot(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
}

/**
 * The skills to serve: the ones this package bundles, plus, for `{ kb }`, those in `<kb>/skills/`. Only the sets
 * asked for are read, so a broken KB skill can't stop a server that doesn't serve them. Throws `OkbMcpError` if
 * a skill that is read is invalid or two share a name.
 */
export function loadSkills(set: "bundled" | { kb: string } = "bundled"): Skill[] {
  const bundled = loadFolder(BUNDLED_SKILLS_DIR);
  const own = typeof set === "object" ? loadFolder(path.join(set.kb, KB_SKILLS_FOLDER)) : [];
  const seen = new Set(bundled.map((s) => s.name));
  for (const s of own) {
    if (seen.has(s.name)) throw new OkbMcpError(`The KB's skill "${s.name}" has the name of a skill the server bundles. Rename its folder and \`name\`.`);
    seen.add(s.name);
  }
  return [...bundled, ...own].sort((a, b) => (a.name < b.name ? -1 : 1));
}

function mimeType(file: string, bytes: Buffer): string | undefined {
  const ext = path.extname(file).toLowerCase();
  const known: Record<string, string> = { ".md": "text/markdown", ".json": "application/json", ".yaml": "application/yaml", ".yml": "application/yaml", ".txt": "text/plain" };
  if (known[ext]) return known[ext];
  return isText(bytes) ? "text/plain" : "application/octet-stream";
}

function isText(bytes: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const entry = (s: Skill) => ({
  uri: s.uri,
  frontmatter: s.frontmatter,
  resources: s.files.map(({ uri, digest, size }) => ({ uri, digest, size })),
});

/** Declares the extension on a server, answers `skills/list` and `skills/get`, and serves each file with `resources/read`. */
export function serveSkills(server: McpServer, skills: readonly Skill[]): void {
  server.server.registerCapabilities({ extensions: { [SKILLS_EXTENSION]: {} } });
  const list = z.object({ method: z.literal("skills/list"), params: z.looseObject({}).optional() });
  const get = z.object({ method: z.literal("skills/get"), params: z.looseObject({ uri: z.string().optional() }).optional() });
  server.server.setRequestHandler(list, () => ({ resultType: "complete", skills: skills.map(entry), ttlMs: TTL_MS, cacheScope: "public" }));
  server.server.setRequestHandler(get, (request) => {
    const uri = request.params?.uri;
    const skill = skills.find((s) => s.uri === uri);
    if (!skill) throw new McpError(ErrorCode.InvalidParams, `No skill has the SKILL.md URI ${String(uri)}.`);
    return { resultType: "complete", skill: entry(skill), ttlMs: TTL_MS, cacheScope: "public" };
  });
  // One template for every file, with no list callback, so the files are read by URI but don't crowd `resources/list`.
  const files = new Map(skills.flatMap((s) => s.files.map((f) => [f.uri, f] as const)));
  server.registerResource("skill-files", new ResourceTemplate("skill://{+path}", { list: undefined }), { description: "Files of the skills this server serves." }, (uri) => {
    const file = files.get(uri.href);
    if (!file) throw new McpError(ErrorCode.InvalidParams, `No skill file at ${uri.href}.`);
    const mime = mimeType(file.uri, file.bytes);
    return {
      contents: [
        isText(file.bytes)
          ? { uri: uri.href, mimeType: mime, text: file.bytes.toString("utf8") }
          : { uri: uri.href, mimeType: mime, blob: file.bytes.toString("base64") },
      ],
    };
  });
}
