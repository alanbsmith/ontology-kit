#!/usr/bin/env node
/** okb: command-line interface. Run `okb help` for usage. */
import { main } from "./main.ts";

await main(process.argv.slice(2));
