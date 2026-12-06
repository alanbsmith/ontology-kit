/**
 * okb's entry point as a function: run one command line (without the program name) and set
 * `process.exitCode` the way the `okb` binary does. `cli.ts` calls it; the tutorial engine
 * calls it in-process so a tutorial build doesn't start Node once per command.
 */
import { OkbError } from "@ontology-kit/reader";
import { COMMANDS } from "./commands.ts";
import { asksForHelp, isParseError, leadingGlobals } from "./command-table.ts";
import { runCommand } from "./runner.ts";
import { SYMBOL } from "./render.ts";

export async function main(argv: string[]): Promise<void> {
  try {
    // Global options (-C, --json) may come before the command; they also work after it.
    const { globals, rest } = leadingGlobals(argv);
    const words = asksForHelp(rest) ? ["help"] : rest;
    await runCommand(COMMANDS, words, globals);
  } catch (e) {
    if (e instanceof OkbError || isParseError(e)) {
      console.error(`${SYMBOL.error} ${(e as Error).message}`);
      process.exitCode = 2;
    } else throw e;
  }
}
