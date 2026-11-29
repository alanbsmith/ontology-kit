// The two changes the interrupted-save tests make: a class with its edge added (a silent mix if torn), and a class removed.
import type { Ontology } from "../../src/model.ts";

export function change(ont: Ontology, op: string): void {
  if (op === "add") {
    ont.addNode({ type: "Class", id: "c.probe", name: "Probe" });
    ont.addEdge("c.probe", "IS_A", "c.drink");
  } else if (op === "remove") {
    ont.removeNode("c.milk-drink");
  } else if (op === "none") {
    // a save with no change: the layout still gets rewritten
  } else throw new Error(`unknown change ${op}`);
}
