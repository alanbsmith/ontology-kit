/** Skills: install the Claude skills that ship with okb. */
import { type Command, opt } from "../command-table.ts";
import { renderSkillsInstall, renderSkillsStatus } from "../render.ts";
import { skillsInstallReport, skillsStatusReport } from "../workflows.ts";

const { str, bool } = opt;

const SKILLS_USAGE = "Usage: okb skills install [--copy] [--dir <folder>] [--force]  ·  okb skills status [--dir <folder>]";

export const skills: Command[] = [
  {
    name: "skills",
    group: "Skills",
    summary: "install the Claude skills that ship with okb",
    description: "Puts the skills that come with okb where Claude Code and Cursor load them from, and checks that they match this okb.",
    usage: SKILLS_USAGE,
    forms: [
      {
        sub: "install",
        description: "Links the skills into `~/.claude/skills/` (a link keeps them current when the package updates), or copies them. A skill that isn't there, a copy identical to okb's, a link to this okb and a broken link are handled without a question. For anything else that is there (an older or edited copy, a folder that isn't one of okb's skills, a link to somewhere else) it shows what it found and which files differ, and asks `Replace it? (y/N)`. Only `y` or `yes` continues; anything else leaves everything untouched and exits with code 2. The old folder is kept in `<skills folder>.backup/<skill>-<UTC time>/` (a link needs no backup). It asks only in a terminal; in a script, CI or an agent it refuses and changes nothing unless you pass `--force`. Every check runs before anything changes, so a no for one skill stops the whole run.",
        examples: ["okb skills install", "okb skills install --copy", "okb skills install --dir ~/.cursor/skills"],
        args: [
          ["--copy", "flag", "Copy the skill folders instead of linking to them. Run it again after you update okb."],
          ["--dir", "path", "The skills folder to use instead of `~/.claude/skills/`. The `OKB_SKILLS_DIR` environment variable sets it too."],
          ["--force", "flag", "Replace without asking, for scripts and CI. The old folder is still kept in the backup folder."],
        ],
        options: { copy: bool, dir: str, force: bool },
        usage: SKILLS_USAGE,
        max: 0,
        cheat: { example: "okb skills install", description: "Install the Claude skills that ship with okb" },
        run: async (ctx) => {
          // --json output can't carry a question, so it behaves as if there were no terminal.
          const { dir, lines, backups } = await skillsInstallReport({ dir: ctx.opts.dir, copy: ctx.opts.copy, force: ctx.opts.force, interactive: ctx.json ? false : undefined });
          ctx.emit(() => ({ dir, lines, backups }), () => renderSkillsInstall(dir, lines));
        },
      },
      {
        sub: "status",
        description: "Lists each skill with where it is installed and whether its version matches this okb. It exits with code 1 when any skill is missing or out of date.",
        examples: ["okb skills status", "okb skills status --dir ~/.cursor/skills"],
        args: [
          ["--dir", "path", "The skills folder to check instead of `~/.claude/skills/`."],
        ],
        options: { dir: str },
        usage: SKILLS_USAGE,
        max: 0,
        run: (ctx) => {
          const r = skillsStatusReport({ dir: ctx.opts.dir });
          ctx.emit(() => ({ dir: r.dir, metaKbVersion: r.metaVersion, skills: r.skills }), () => renderSkillsStatus(r.dir, r.metaVersion, r.skills));
          if (!r.allCurrent) ctx.exit(1);
        },
      },
    ],
  },
];
