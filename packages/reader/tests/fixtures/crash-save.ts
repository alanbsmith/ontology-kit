// Child process for interrupted-save.test.ts: runs one change on a folder and kills itself (SIGKILL, so nothing
// cleans up: the lock and every temp file stay) when the save reaches the step named in OKB_CRASH_AT.
import { Ontology } from "../../src/model.ts";
import { saveSeam } from "../../src/layout.ts";
import { change } from "./changes.ts";

const [folder, op] = process.argv.slice(2);
saveSeam.at = (step) => {
  if (step === process.env.OKB_CRASH_AT) process.kill(process.pid, "SIGKILL");
};
Ontology.edit(folder, (ont) => {
  change(ont, op);
  ont.save();
});
