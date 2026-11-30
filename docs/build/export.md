# Export

Your ontology lives in three plain JSON files, which suit okb and git. A graph database or an app wants something else: nodes with labels and properties, ready to load. `okb export` writes your **data** that way, as JSON, as an openCypher script for Neo4j, Neptune or Memgraph, or as CSV files for the Neo4j and Neptune bulk loaders. okb only writes files. It never connects to a database. The files in your folder don't change.

If your reader is an agent, not a database or an app, [serve the KB](serve.md) instead. The ontology file format itself is in [File format](../FORMAT.md). This page covers the export. Either way, model the _meaning_ first (see _Model the domain, not the database_ in [Method](../METHOD.md)).

## Run an export

This is the coffee menu from [Review and iterate](review.md), with one instance, House Latte. Run `okb export` with no options to print JSON:

```bash
okb export
```

```json
{
  "format": "okb-export/2",
  "ontology": "Coffee Shop",
  "metaKbVersion": "2.6.1",
  "nodes": [
    {
      "id": "i.house-latte-x7q2mw",
      "labels": ["Latte", "Espresso", "Drink"],
      "properties": {
        "okbId": "i.house-latte-x7q2mw",
        "name": "House Latte",
        "size": "medium"
      }
    }
  ],
  "relationships": [],
  "notes": []
}
```

The real output spreads `labels` over several lines. Here it is shortened. To load it into a graph database, write an openCypher script instead:

```bash
okb export --format cypher --out coffee.cypher
cat coffee.cypher
```

```text
Wrote coffee.cypher: 1 nodes, 0 relationships (cypher).
// Coffee Shop: exported by okb (meta-KB 2.8.1)
// Every node carries the OkbNode label and okbId, and MERGE matches on them, so you can run this script again without clearing the database. Neptune has no constraints: drop the first statement there.

CREATE CONSTRAINT okb_id_unique IF NOT EXISTS FOR (n:OkbNode) REQUIRE n.okbId IS UNIQUE;

UNWIND [
  {okbId: "i.house-latte-x7q2mw", name: "House Latte", size: "medium"}
] AS row MERGE (n:OkbNode {okbId: row.okbId}) SET n = row, n:Latte:Espresso:Drink;
```

House Latte is one node with three class labels (its class, the class above it and the class above that), plus `OkbNode`, which every node gets. That's how a graph database says "a kind of". The first statement is a uniqueness constraint on `okbId`, which also gives each lookup an index. The nodes and relationships follow in `UNWIND` batches of up to 500 rows, one batch series per label set and per relationship type.

## Options

```bash
okb export --format cypher --out wine.cypher        # openCypher script (Neo4j, Memgraph, Neptune) you can load again
okb export --format cypher --style simple --out wine.cypher  # one CREATE per node and edge, for reading or an empty database
okb export --format neo4j-csv --out wine-neo4j       # nodes.csv, relationships.csv and import.sh for neo4j-admin database import
okb export --format neptune-csv --out wine-neptune   # nodes.csv and relationships.csv for the Neptune bulk loader
okb export --out wine.json                          # {nodes: [{id, labels, properties}], relationships: [{type, from, to, properties}]}
okb export --with-schema --out wine-full.json       # also the class graph: (:OkbClass) nodes, IS_A, INSTANCE_OF, class-level values
okb export --no-inherited ...                       # don't copy fixed class values onto instances
okb export --no-rules ...                           # data only: leave out rules, quotes and sources
okb export --include-unverified ...                 # also rules that haven't passed verification yet
```

With `--with-schema`, the coffee menu's export grows from 1 node to 6 nodes and 5 relationships, because the five classes come along with their `IS_A` links. The full list of options is in the [CLI reference](../CLI.md#cmd-export).

## What you get

- Each **instance** becomes a node labeled with its class and every ancestor, most specific first: `(:Beaujolais:RedWine:Wine)`. Labels are flat, so multiple labels are how a graph database expresses is-a.
- **Property values**, including fixed values inherited from classes (`color: "red"` from RedWine), become node properties. Every node gets `okbId` and `name`.
- **Relationships** between instances are exported as-is. Class-level links to an instance (every Merlot's grape is _Merlot grape_) are copied onto each member with an `inheritedFrom` property. Class-level links to a class (RedWine goes well with RedMeat) exist only in the schema, so they're exported with `--with-schema`.
- **Rules** come along by default, so an app reading the export gets the guidance with the data. Each verified domain rule becomes an `(:OkbRule {statement, modality, authored, verification, governsClasses, governsSlots, governsInstances, <qualifier slots>})` node that `CITES` its quote, `(:OkbSourceLocation {quote, locator, sourceLink, ...})`, which is `PART_OF` its document, `(:OkbSource)`. `governsClasses` holds class names, so `MATCH (r:OkbRule) WHERE "Button" IN r.governsClasses` works against instance labels without the schema. A rule also gets `GOVERNS` edges to the instances it's about, and to `(:OkbClass)` nodes with `--with-schema`. Its qualifier values are properties named by their slots, `REFINES` edges (with `adds`) join exported rules, and `FULFILLS` edges run from instances to exported rules.
- **Only verified rules are exported.** A rule that's unverified, OVERREACH but not yet approved, or UNSUPPORTED is left out, and so is any link whose `rule` property points at it, because that rule is the link's only justification. The export's `notes` say how many were held back. `--include-unverified` exports them with their `verification` status (`UNVERIFIED` when there's none yet), for review tools rather than apps.
- **Every `rule` property points at an exported `OkbRule` node.** With `--no-rules` the property is removed from links, since the id would point at nothing.

The coffee ontology has no rules, so its export has none. Rules come from [extracting them from documents](../EXTRACTION-PIPELINE.md), which also explains why only verified ones leave the toolkit.

## Bulk-load CSV

For a large ontology, a database's own bulk loader is much faster than running a script. `--format neo4j-csv` and `--format neptune-csv` write the node and relationship files those loaders read. `--out` names a folder, which okb creates. All three formats agree on labels, ids and property names: every node has the `OkbNode` label, its class labels and an `okbId` property, and a relationship's ends are `okbId` values.

### Neo4j: `neo4j-admin database import`

```bash
okb export --format neo4j-csv --out wine-neo4j
cd wine-neo4j
sh import.sh
```

The folder holds `nodes.csv` (header `okbId:ID,:LABEL,name:string,...`), `relationships.csv` (`:START_ID,:END_ID,:TYPE,...`, left out when there are no relationships) and `import.sh`, which holds the command. okb doesn't run it. It is the same as typing:

```bash
neo4j-admin database import full okb \
  --nodes="$PWD/nodes.csv" \
  --relationships="$PWD/relationships.csv" \
  --array-delimiter=';' \
  --multiline-fields=true
```

- **It loads a new database** (here named `okb`), with the server stopped or with that database not yet created. Add `--overwrite-destination` to replace an existing one. To add to a running database, use `neo4j-admin database import incremental` or the Cypher script instead.
- **The array delimiter is whatever okb found safe.** Labels and list values share one delimiter. okb uses `;`, then `|`, then a control character, whichever doesn't appear in any label or list item, and writes it into `import.sh`. Use the command in the file rather than the one above.
- **Property types come from the values**: `string`, `long`, `double`, `boolean`, and `[]` for a property that holds a list anywhere. A column that holds whole numbers and decimals becomes `double`, so `2` loads as `2.0`. A column that mixes other types becomes `string`.
- **Constraints aren't imported.** After the import, create the uniqueness constraint the Cypher script would have: `CREATE CONSTRAINT okb_id_unique IF NOT EXISTS FOR (n:OkbNode) REQUIRE n.okbId IS UNIQUE;`

### Neptune: the openCypher bulk loader

```bash
okb export --format neptune-csv --out wine-neptune
aws s3 cp wine-neptune s3://YOUR-BUCKET/okb/ --recursive
```

The folder holds `nodes.csv` (`:ID,:LABEL,okbId:String,name:String,...`) and `relationships.csv` (`:ID,:START_ID,:END_ID,:TYPE,...`). Labels are separated by `;`, and each relationship gets an `:ID` made from its type and ends (`MAKER:i.a:i.b`), which the loader needs by default and which also makes a repeated relationship load once. Then start the load from a host inside the cluster's VPC:

```bash
curl -X POST https://YOUR-CLUSTER-ENDPOINT:8182/loader \
  -H 'Content-Type: application/json' \
  -d '{
    "source": "s3://YOUR-BUCKET/okb/",
    "format": "opencypher",
    "iamRoleArn": "arn:aws:iam::ACCOUNT:role/NeptuneLoadFromS3",
    "region": "us-east-1",
    "userProvidedEdgeIds": "TRUE"
  }'
```

The bucket must be in the cluster's region, and the role must be able to read it. See Amazon's _Bulk loader_ and _openCypher data format_ pages for the rest. **Lists are the one difference**: Neptune's CSV format has no list columns, so a list value is written as JSON text in a `String` column (`["a","b"]`) and the export says which properties. Neptune has no uniqueness constraint, so rely on the loader's merge of repeated ids.

The Neptune files were checked against Amazon's documented header names and types, not loaded into a real Neptune cluster.

### What both CSV formats do the same

- **Quoting follows RFC 4180.** A value with a comma, a quote or a line break is quoted, and a quote inside it is doubled. Both loaders read multi-line values (Neo4j needs `--multiline-fields=true`, which `import.sh` sets).
- **An empty field means no value.** An absent property, an empty list and an empty string all load as no property. The Cypher script keeps an empty string.
- **Repeated relationships merge**, as in the Cypher script: two with the same type and ends load once, and the last one's properties win.
- **Fewer properties than columns is fine.** Each file's header is the union of the properties its rows use, so a node that lacks one leaves the field empty.

## Update a database between releases

Reloading everything works, but it drops nothing you deleted and it overwrites what other systems attached to your nodes. When your KB has [numbered releases](maintaining.md#cut-a-release), okb can write only what changed. A **change set** is an openCypher script that takes a database loaded from release A to release B.

```bash
okb export --format cypher --since 1.0.0 --out wine-1.1.0.cypher
cypher-shell -f wine-1.1.0.cypher
```

`--since` takes a release in `releases/` (`1.0.0`), a folder, or a git ref (`v1.0.0`) of a commit made by `okb release`. The folder you run it in must be at its latest release, so the script's end version is true: run `okb release` first. Use the same flags (`--with-schema`, `--no-inherited` and so on) as the full export you loaded. The script's header repeats them.

The script runs in an order that is safe to stop and run again:

1. **Guard.** It checks that the database's `(:OkbRelease)` node holds the starting version and fails before anything changes if not (a database at another version, or one that never had the node).
2. Deletes removed relationships, then removes removed nodes with `DETACH DELETE`.
3. `REMOVE`s properties and labels that a changed node no longer has.
4. `MERGE`s added and changed nodes and relationships with `SET +=`, which updates the properties that changed and doesn't touch the ones it doesn't mention, so properties other systems added to a node stay.
5. Moves the `(:OkbRelease)` version to the new release. This is last, so a run that failed half-way still passes the guard when you run it again, and a run that finished is refused if you run it twice.

The guard is `RETURN 1 / 0` in disguise, so a wrong version shows up as a `/ by zero` error from `cypher-shell` (which stops at the first error by default). The comment above the statement says what it means. `DETACH DELETE` also removes any relationships other systems attached to a removed node.

### Which version the database holds

Every full Cypher export of a released KB ends with `MERGE (r:OkbRelease {ontology: "..."}) SET r.version = "..."`, so a database you load from it is already guarded. A KB with no release has no such statement. The CSV bulk loaders can't run it, so after a bulk load record the version yourself, once:

```cypher
MERGE (r:OkbRelease {ontology: "Wine and Food"}) SET r.version = "1.0.0";
```

The change set compares what the _export_ holds for each release, not the okb files, so a change to an inherited value or a rule's verification shows up in it too. It was checked against a real Neo4j 2026.07.1: a database loaded from 1.0.0 and then updated has the same nodes, labels, properties and relationships as one loaded from 1.1.0, and a run against the wrong version stops without changing anything. It was not run on Neptune or Memgraph.

For a step-by-step walk from `okb release` to a loaded database, see [Load a KB into a graph database](load-a-graph-database.md).

## The export format

The export format is `okb-export/2`. Version 1 had no rules, so every node in it was an instance.

## Load it

Run the `.cypher` script in your graph database's query tool, or pipe it to `cypher-shell`:

```bash
cypher-shell -f coffee.cypher
```

The default script is **idempotent** for what the export writes: loading it a second time, or after you change the ontology, gives the same graph with the new values and no clearing step. Nodes are `MERGE`d on `okbId` and relationships on their two ends and type, and two relationships with the same type and the same ends merge into one.

okb **owns the properties** on the `OkbNode` nodes and the relationships it writes. Each load runs `SET n = row`, which replaces every property on the node with the ones in the export, so:

- A property another system added to such a node is removed on the next load.
- A property you removed from the ontology disappears from the node.

okb doesn't delete what it no longer writes. A node, label or relationship that left the ontology stays in the database. To drop those, clear the earlier import first: `MATCH (n:OkbNode) DETACH DELETE n;`. If other systems add properties to these nodes, use the change set below, which leaves properties it doesn't mention alone.

`--style simple` writes one `CREATE` per node and one `MATCH ... CREATE` per relationship, with no constraint and no label on the lookups. It's easier to read, so use it for a small ontology or to teach what the export means. It isn't safe to load twice, because each load adds the nodes again, and it slows down quickly as the ontology grows, since each relationship scans every node. Neptune and other engines without constraint support need it or a copy of the default script without its first statement. Memgraph writes the constraint differently: `CREATE CONSTRAINT ON (n:OkbNode) ASSERT n.okbId IS UNIQUE;`.

### How long it takes

Measured with `cypher-shell -f` against a local Neo4j 2026.07.1 on an Apple silicon laptop, as wall-clock time for the whole command, so it includes about a second of `cypher-shell` startup. The 5,000-node knowledge base comes from the scale benchmark's generator (`packages/okb/scripts/bench-scale.ts`) with two relationship values per instance: 4,946 instance nodes and 9,889 relationships.

| Export                                  | Script           | Load into an empty database | Load again             |
| --------------------------------------- | ---------------- | --------------------------- | ---------------------- |
| Wine example (9 nodes, 5 relationships) | default          | about 1 s                   | about 1 s, same counts |
| 5,000-node KB                           | default          | 8 s                         | 3 to 5 s, same counts  |
| 5,000-node KB                           | `--style simple` | 85 s                        | not safe               |

One run each, so read them as rough. The 50,000-node case from the benchmark wasn't loaded.

The JSON export gives each node an `id`, its `labels` and its `properties`, and each relationship a `type`, `from`, `to` and `properties`, for an app or an importer of your own.
