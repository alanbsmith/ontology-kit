/**
 * `okb export --format cypher --since <release|git ref>`: an openCypher script that moves a database
 * loaded from the older release to the current one, without clearing it.
 *
 * It compares the two EXPORT graphs (what `okb export` writes for each side, with the same options),
 * not the okb files: the export is a projection (labels from ancestors, inherited values, rules held
 * back until verified), so only a comparison of the projections says exactly what a database holds.
 * Nodes match by `okbId` and relationships by (from, type, to), the same keys the full script's MERGE uses,
 * so loading release A and then this script gives the graph a full load of release B gives.
 *
 * The script's order, which is also why it is safe to stop and run again:
 *   1. guard: fails, before anything changes, unless the (:OkbRelease) node holds the starting version
 *   2. delete removed relationships, 3. DETACH DELETE removed nodes
 *   4. REMOVE the properties and labels a changed node no longer has
 *   5. MERGE added and changed nodes (SET +=, so what other systems added to a node stays)
 *   6. MERGE added and changed relationships
 *   7. move the (:OkbRelease) version forward: last, so a script that stopped half-way still passes the guard
 * Every statement but the last is idempotent.
 */
import { CYPHER_NODE_LABEL, RELEASE_LABEL, chunks, comment, groupBy, ident, literal, mapLiteral, type ExportGraph, type ExportNode, type ExportRel, type ReleaseStamp } from "./export.ts";

export interface ChangeSetOptions {
  /** The release the database must be at, and the one the script moves it to. */
  from: ReleaseStamp;
  to: ReleaseStamp;
  /** The export flags both graphs were made with, so a reader sees what to repeat. */
  flags?: string;
}

export interface ChangeSetSummary {
  nodesAdded: number;
  nodesChanged: number;
  nodesRemoved: number;
  relationshipsAdded: number;
  relationshipsChanged: number;
  relationshipsRemoved: number;
}

export interface ChangeSet {
  text: string;
  summary: ChangeSetSummary;
}

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const labelSet = (n: ExportNode): string[] => [...new Set(n.labels)].sort();
const relKey = (r: Pick<ExportRel, "from" | "type" | "to">): string => `${r.from}\0${r.type}\0${r.to}`;

/** The properties of `a` that `b` doesn't have, in order. */
const droppedKeys = (a: Record<string, unknown>, b: Record<string, unknown>): string[] => Object.keys(a).filter((k) => !(k in b)).sort();

export function changeSetCypher(oldG: ExportGraph, newG: ExportGraph, o: ChangeSetOptions): ChangeSet {
  const oldNodes = new Map(oldG.nodes.map((n) => [n.id, n]));
  const newNodes = new Map(newG.nodes.map((n) => [n.id, n]));
  const oldRels = new Map(oldG.relationships.map((r) => [relKey(r), r]));
  const newRels = new Map(newG.relationships.map((r) => [relKey(r), r]));

  const addedNodes: ExportNode[] = [];
  const changedNodes: { before: ExportNode; after: ExportNode }[] = [];
  for (const [id, after] of newNodes) {
    const before = oldNodes.get(id);
    if (!before) addedNodes.push(after);
    else if (stable(before.properties) !== stable(after.properties) || stable(labelSet(before)) !== stable(labelSet(after))) changedNodes.push({ before, after });
  }
  const removedNodes = [...oldNodes.keys()].filter((id) => !newNodes.has(id));
  // A relationship that touches a removed node goes with it (DETACH DELETE), so it isn't listed on its own.
  const gone = new Set(removedNodes);
  const removedRels = [...oldRels].filter(([k, r]) => !newRels.has(k) && !gone.has(r.from) && !gone.has(r.to)).map(([, r]) => r);
  const addedRels: ExportRel[] = [];
  const changedRels: { before: ExportRel; after: ExportRel }[] = [];
  for (const [k, after] of newRels) {
    const before = oldRels.get(k);
    if (!before) addedRels.push(after);
    else if (stable(before.properties) !== stable(after.properties)) changedRels.push({ before, after });
  }

  const summary: ChangeSetSummary = {
    nodesAdded: addedNodes.length, nodesChanged: changedNodes.length, nodesRemoved: removedNodes.length,
    relationshipsAdded: addedRels.length, relationshipsChanged: changedRels.length, relationshipsRemoved: removedRels.length,
  };
  const out: string[] = [
    comment(`${o.to.ontology}: change set from ${o.from.version} to ${o.to.version}, written by okb (meta-KB ${newG.metaKbVersion})`),
    comment(`Run it against a database loaded at version ${o.from.version} (a full export of ${o.from.version}, or the change sets before this one). It stops before changing anything at any other version.`),
    comment(`${summary.nodesAdded} node(s) added, ${summary.nodesChanged} changed, ${summary.nodesRemoved} removed; ${summary.relationshipsAdded} relationship(s) added, ${summary.relationshipsChanged} changed, ${summary.relationshipsRemoved} removed.`),
    ...(o.flags ? [comment(`Made with ${o.flags}. Use the same flags for the full export this builds on.`)] : []),
    comment("Run it with cypher-shell --fail-fast (its default) so the first error stops the run."),
    "",
    comment(`1. Guard. 1 / 0 is the error that stops the run: the database isn't at version ${o.from.version}.`),
    `OPTIONAL MATCH (r:${RELEASE_LABEL} {ontology: ${literal(o.from.ontology)}})`,
    `WITH r, CASE WHEN r.version = ${literal(o.from.version)} THEN 1 ELSE 0 END AS atStartingVersion`,
    "RETURN 1 / atStartingVersion AS atStartingVersion;",
    "",
  ];
  const section = (title: string, empty: boolean) => {
    if (!empty) out.push(comment(title));
  };

  section("2. Delete removed relationships.", !removedRels.length);
  for (const [type, group] of groupBy(removedRels, (r) => r.type)) {
    for (const rows of chunks(group)) {
      out.push(
        "UNWIND [",
        rows.map((r) => `  {from: ${literal(r.from)}, to: ${literal(r.to)}}`).join(",\n"),
        `] AS row MATCH (a:${CYPHER_NODE_LABEL} {okbId: row.from})-[r:${ident(type)}]->(b:${CYPHER_NODE_LABEL} {okbId: row.to}) DELETE r;`,
        "",
      );
    }
  }

  section("3. Delete removed nodes, with whatever is attached to them.", !removedNodes.length);
  for (const ids of chunks(removedNodes)) {
    out.push("UNWIND [", ids.map((id) => "  " + literal(id)).join(",\n"), `] AS id MATCH (n:${CYPHER_NODE_LABEL} {okbId: id}) DETACH DELETE n;`, "");
  }

  const removals: string[] = [];
  for (const { before, after } of changedNodes) {
    const labels = labelSet(before).filter((l) => !labelSet(after).includes(l));
    const props = droppedKeys(before.properties, after.properties);
    if (labels.length || props.length) removals.push(`MATCH (n:${CYPHER_NODE_LABEL} {okbId: ${literal(after.id)}}) REMOVE ${[...labels.map((l) => "n:" + ident(l)), ...props.map((p) => "n." + ident(p))].join(", ")};`);
  }
  for (const { before, after } of changedRels) {
    const props = droppedKeys(before.properties, after.properties);
    if (props.length) removals.push(`MATCH (:${CYPHER_NODE_LABEL} {okbId: ${literal(after.from)}})-[r:${ident(after.type)}]->(:${CYPHER_NODE_LABEL} {okbId: ${literal(after.to)}}) REMOVE ${props.map((p) => "r." + ident(p)).join(", ")};`);
  }
  section("4. Remove the properties and labels that are gone.", !removals.length);
  if (removals.length) out.push(...removals, "");

  section("5. Add and update nodes. SET += leaves properties other systems added.", !addedNodes.length && !changedNodes.length);
  const upserts = [...addedNodes, ...changedNodes.map((c) => c.after)];
  for (const group of groupBy(upserts, (n) => n.labels.join("\0")).values()) {
    const labels = group[0].labels.length ? ", n:" + group[0].labels.map(ident).join(":") : "";
    for (const rows of chunks(group)) {
      out.push("UNWIND [", rows.map((n) => "  " + mapLiteral(n.properties)).join(",\n"), `] AS row MERGE (n:${CYPHER_NODE_LABEL} {okbId: row.okbId}) SET n += row${labels};`, "");
    }
  }

  section("6. Add and update relationships.", !addedRels.length && !changedRels.length);
  for (const [type, group] of groupBy([...addedRels, ...changedRels.map((c) => c.after)], (r) => r.type)) {
    for (const rows of chunks(group)) {
      out.push(
        "UNWIND [",
        rows.map((r) => `  {from: ${literal(r.from)}, to: ${literal(r.to)}, props: ${mapLiteral(r.properties)}}`).join(",\n"),
        `] AS row MATCH (a:${CYPHER_NODE_LABEL} {okbId: row.from}) MATCH (b:${CYPHER_NODE_LABEL} {okbId: row.to}) MERGE (a)-[r:${ident(type)}]->(b) SET r += row.props;`,
        "",
      );
    }
  }

  out.push(
    comment(`7. Move the database to version ${o.to.version}. Last, so a run that stopped earlier can be run again.`),
    `MATCH (r:${RELEASE_LABEL} {ontology: ${literal(o.from.ontology)}}) SET r.version = ${literal(o.to.version)}, r.ontology = ${literal(o.to.ontology)};`,
    "",
  );
  return { text: out.join("\n"), summary };
}
