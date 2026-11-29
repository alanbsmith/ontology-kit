// `node --import` preload for interrupted-save.test.ts: SIGKILLs the okb process when its save reaches OKB_CRASH_AT.
// It imports the reader's source by path, which is the same module okb gets from "@ontology-kit/reader" in a clone.
import { saveSeam } from "../../../reader/src/layout.ts";

saveSeam.at = (step) => {
  if (step === process.env.OKB_CRASH_AT) process.kill(process.pid, "SIGKILL");
};
