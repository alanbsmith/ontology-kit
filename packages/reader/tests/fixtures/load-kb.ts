// Child process for interrupted-save.test.ts: loads a folder and prints how many nodes and edges it saw.
import { Ontology } from "../../src/model.ts";

const ont = Ontology.load(process.argv[2]);
console.log(JSON.stringify({ nodes: ont.nodes.length, edges: ont.edges.length }));
