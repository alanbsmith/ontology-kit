# Load a KB into a graph database

This page takes a KB from `okb release` to a loaded graph database, and then keeps the database up to date as the KB changes. It uses the espresso KB and [Neo4j](https://neo4j.com/), and then shows the Amazon Neptune bulk loader as a second target. okb writes the files. You write and run the loader, and okb never connects to a database.

Want a throwaway database on your laptop to explore instead? Use the [Graph playground](graph-playground.md). This page is for a database your team keeps.

Does your program only need answers, such as the instances of a class or what a slot gives for one thing? Skip the database. Call the reader's [query layer](../FORMAT.md#the-query-layer-library-api), or run `okb query` from the command line (see [Review and iterate](review.md)). Both read the okb files directly.

## What you need

- okb, installed as in [Quickstart](../getting-started/quickstart.md), and git.
- A running Neo4j and its `cypher-shell`. Any recent version works. The page's steps were run against Neo4j 2026.07.1.
- Optional, for the bulk import: `neo4j-admin`, which comes with Neo4j.

## Release the KB

A loader should start from a numbered release, so you can say which version a database holds. Copy the espresso example, put it under git and release it:

```bash
cp -R packages/okb/examples/espresso espresso-kb
cd espresso-kb
git init
git add -A
git commit -m "Start from the espresso example"
okb release 1.0.0
git add -A
git commit -m "Release 1.0.0"
git tag v1.0.0
```

```text
Released 1.0.0: 31 classes, 9 slots, 16 instances and 1 sources.
Wrote manifest.json, RELEASES.md and releases/1.0.0/. Commit them, and tag the commit if you want a git ref for 1.0.0.
```

The tag is what lets a change set find this release later. Your own KB works the same way: run the commands from its folder. See [Cut a release](maintaining.md#cut-a-release).

## Pick an export

All three exports hold the same data: the same nodes, labels, `okbId` ids, properties and relationships. They differ in how a database reads them. Read [Export](export.md) for what a node and a relationship carry.

| Export                 | You get                                          | Load it with                                    | It fits                                              |
| ---------------------- | ------------------------------------------------ | ----------------------------------------------- | ---------------------------------------------------- |
| `--format cypher`      | One `.cypher` script                             | `cypher-shell -f`, or any openCypher query tool | A running database, small or medium KBs, change sets |
| `--format neo4j-csv`   | `nodes.csv`, `relationships.csv` and `import.sh` | `neo4j-admin database import`                   | A large KB loaded into a new, empty Neo4j database   |
| `--format neptune-csv` | `nodes.csv` and `relationships.csv`              | The Neptune bulk loader, from Amazon S3         | Amazon Neptune                                       |

The Cypher script is the only one that can run again safely and the only one that makes change sets, so most teams start there. The CSV files are faster for a large KB. For espresso, which has 21 nodes and 25 relationships, any of them takes a second or two.

## Load it into Neo4j

### With a Cypher script

Write the script, then run it against your database. This loader is short enough to copy. Save it as `load.sh` in the KB's folder:

```bash
#!/bin/sh
# Load the KB in this folder into a running Neo4j.
# Usage: sh load.sh [address]   (default bolt://localhost:7687)
set -e
ADDRESS="${1:-bolt://localhost:7687}"
okb export --format cypher --out build/okb.cypher
cypher-shell -a "$ADDRESS" -f build/okb.cypher
cypher-shell -a "$ADDRESS" "MATCH (n:OkbNode) RETURN count(n) AS nodes"
```

Run it with `sh load.sh`. If your database needs a user and password, add `-u` and `-p` to both `cypher-shell` lines, or set them in the environment variables `NEO4J_USERNAME` and `NEO4J_PASSWORD`. The last line prints the count:

```text
nodes
21
```

The script is **idempotent**: it merges nodes on `okbId` and relationships on their type and ends, so running `load.sh` again gives the same graph. It doesn't delete anything, so a node you removed from the KB stays in the database until you apply a change set (below) or clear the old import with `MATCH (n:OkbNode) DETACH DELETE n;`.

The script ends with a statement that records the release the database holds:

```cypher
MERGE (r:OkbRelease {ontology: "Espresso drinks"}) SET r.version = "1.0.0";
```

That `(:OkbRelease)` node is what a change set checks before it runs.

### With the bulk import

For a large KB, Neo4j's own importer is much faster. It only fills a new database, so stop Neo4j, or use a database name that doesn't exist yet. The [Graph playground](graph-playground.md#load-the-kb-and-start-the-database) shows the whole setup in a folder of its own. In short:

```bash
okb export --format neo4j-csv --out build/neo4j
cd build/neo4j
sh import.sh
```

`import.sh` holds the `neo4j-admin database import full okb ...` command, which loads a database named `okb`. Start Neo4j and use that database. The import prints what it loaded:

```text
Imported:
  21 nodes
  25 relationships
  90 properties
```

Two things the Cypher script did that the importer doesn't. Run both once in `cypher-shell -d okb`:

```cypher
CREATE CONSTRAINT okb_id_unique IF NOT EXISTS FOR (n:OkbNode) REQUIRE n.okbId IS UNIQUE;
MERGE (r:OkbRelease {ontology: "Espresso drinks"}) SET r.version = "1.0.0";
```

The first is the uniqueness constraint, which also indexes `okbId`. The second records the release version. Put in your KB's own name and version. Without the second statement, a change set has nothing to check and refuses to run.

## Load it into Amazon Neptune

Neptune reads its own CSV format from Amazon S3. Write the files, copy them up and start the loader from a host inside the cluster's VPC:

```bash
okb export --format neptune-csv --out build/neptune
aws s3 cp build/neptune s3://YOUR-BUCKET/okb/ --recursive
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

Replace the bucket, cluster endpoint, role and region with yours. The bucket must be in the cluster's region, and the role must be able to read it. [Export](export.md#neptune-the-opencypher-bulk-loader) explains the columns, and Amazon's _Bulk loader_ pages cover the rest.

Neptune has no uniqueness constraint, so skip that statement. It does take openCypher queries, so record the version the same way, through the cluster's openCypher endpoint (the `/openCypher` path on port 8182, or a Neptune notebook):

```cypher
MERGE (r:OkbRelease {ontology: "Espresso drinks"}) SET r.version = "1.0.0"
```

## Check it loaded

Ask the database a question the KB can answer. Which drinks contain milk foam?

```cypher
MATCH (d:Drink)-[:CONTAINS]->(:Ingredient {name: "Milk foam"})
RETURN d.name ORDER BY d.name
```

```text
d.name
"Vertex breve"
"Vertex cappuccino"
"Vertex macchiato"
```

Count the relationships too. `MATCH ()-[r]->() RETURN count(r)` returns 25 for espresso. If the numbers are off, check which export you loaded and whether you used `--with-schema`.

## Apply a change set

Your KB changes, and you cut a new release. Reloading everything works, but it doesn't remove what you deleted, and it overwrites properties other systems added to your nodes. A **change set** is a Cypher script that takes a database from one release to the next and touches only what changed.

Add a drink, release it and write the change set:

```bash
okb instance add "Vertex iced latte" --of Latte "contains=Double shot,Steamed whole milk"
okb release 1.1.0
git add -A
git commit -m "Release 1.1.0"
git tag v1.1.0
okb export --format cypher --since 1.0.0 --out build/1.0.0-to-1.1.0.cypher
```

```text
Released 1.1.0 (was 1.0.0): 31 classes, 9 slots, 17 instances and 1 sources.
Since 1.0.0: 1 node(s) added, 0 removed, 0 changed; 0 edge type(s) renamed.
Wrote build/1.0.0-to-1.1.0.cypher: a change set (cypher). Nodes: 1 added, 0 changed, 0 removed. Relationships: 2 added, 0 changed, 0 removed.
```

`--since` takes a release folder name (`1.0.0`) or a git ref (`v1.0.0`) of a commit that `okb release` made. The KB you run it in must be at its latest release, so the script's end version is true. If you loaded with `--with-schema` or `--no-inherited`, pass the same flags here.

Apply it the same way as any script:

```bash
cypher-shell -f build/1.0.0-to-1.1.0.cypher
```

The script is built to be safe:

1. **A guard runs first.** It checks that the database's `(:OkbRelease)` node holds `1.0.0`, and divides by zero if not. The run stops before anything changes, with `22012: data exception - division by zero` (the `/ by zero` error) from `cypher-shell`, and the comment above the statement says what that means.
2. Next come the changes: deleted relationships and nodes, removed properties and labels, then added and changed nodes and relationships. Changed nodes use `SET +=`, so properties other systems added stay.
3. **The version moves last.** It becomes `1.1.0` only when everything before it worked. A run that failed half-way still passes the guard, so you can run it again. A run that finished is refused if you run it twice, because the database is already at `1.1.0`.

After the run, the espresso database holds 22 nodes and 27 relationships, and `MATCH (r:OkbRelease) RETURN r.version` returns `"1.1.0"`. Run the check query again to see the new drink.

To go from 1.0.0 to a later release, apply each change set in order (`1.0.0` to `1.1.0`, then `1.1.0` to `1.2.0`), or load the new release in full.

The change set reads what each release's export holds, not the okb files, so a changed inherited value or rule verification shows up in it too. A database loaded from the bulk CSV and then given the version statement takes a change set the same way.

## Read the KB files from your own program

The loader above calls `okb export`, which reads the KB through okb, so it is safe. A script, an app or a loader of your own that opens `nodes.jsonl`, `edges.jsonl` and `okb.json` directly has one risk to handle: okb may be saving while you read.

A save writes three files one after another, so for a moment they can be a mix of old and new, such as a node whose edge isn't there yet. In a test where one process saved in a loop and another read, 5% of 20 thousand reads saw a mix. If okb is killed in the middle, the mix can stay until the next okb command that writes finishes the save. okb's own commands handle this for you. Your program has to as well.

### The easy way: use the reader package

`@ontology-kit/reader` is the library okb itself uses. `Ontology.load` waits for the lock, finishes an interrupted save and rereads if a save started while it read:

```js
import { Ontology } from "@ontology-kit/reader";

const kb = Ontology.load("espresso-kb");
console.log(kb.nodes.length, "nodes");
```

This is the best choice when your program is in Node. One caution: because it finishes an interrupted save, `Ontology.load` can write to the folder, so it needs a folder you can write to.

### The safe way for any language: read a release

A numbered release can't be mid-save. `okb release` copies the three files into `releases/<version>/`, and git keeps the committed copy as it was. Read the tagged copy and no save can touch it:

```bash
git show v1.0.0:releases/1.0.0/nodes.jsonl
git show v1.0.0:releases/1.0.0/edges.jsonl
git show v1.0.0:releases/1.0.0/okb.json
```

Use this for a loader that runs in CI or on a server. It also tells you which version you loaded.

### The hard way: read the files and watch for a save

If you must read the live folder, know what okb leaves there. All three are git-ignored.

| File              | What it means                                                                                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.okb.lock`       | An okb command that changes the folder is running. The file holds its process id. A crashed command can leave it behind, and okb takes it over once its process is gone.                             |
| `.okb.saving.tmp` | A save started. It renames `nodes.jsonl.tmp`, `edges.jsonl.tmp` and `okb.json.tmp` over the real files, in that order, and deletes this marker last. Any `.tmp` files left are the rest of the save. |

While either file exists, the three files may be a mix, so don't read them. Wait a moment and look again, or stop with an error. Don't finish the save yourself by renaming the `.tmp` files. That is okb's job, because it needs the lock and checks the files first. A program that must not write to the folder should only wait or fail.

A loader in Node can wait like this:

```js
import { existsSync } from "node:fs";
import { join } from "node:path";

function saving(dir) {
  return existsSync(join(dir, ".okb.lock")) || existsSync(join(dir, ".okb.saving.tmp"));
}

async function waitForQuiet(dir, seconds = 10) {
  for (let i = 0; i < seconds * 10 && saving(dir); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (saving(dir)) throw new Error(`${dir} is being saved. Try again, or run an okb command there.`);
}
```

Call `waitForQuiet` before you read. A marker with no running command stays until an okb command that changes the folder finishes the save, so `waitForQuiet` will give up in that case. Run any okb command in the folder, such as `okb status`, which finishes the save, or read a release instead.

This narrows the risk but doesn't remove it: a save can start the instant after your check. **Don't read the files again and again until two reads match.** A save that stops between two renames, or one from an older okb that wrote no marker, leaves a mix that two reads can both give you. If you need a guarantee, use the reader package or read a release.

## What was checked

This page's steps were run, not only written. The espresso release, the Cypher export, the change set and its wrong-version guard ran against a real Neo4j 2026.07.1 on a local port. The bulk import (`neo4j-admin database import`) loaded the 1.0.0 CSV files, and the version statement and change set applied to that database gave 22 nodes, 27 relationships and version `1.1.0`.

Two things were not run. The Neptune steps follow Amazon's documented file format and loader request but were never loaded into a Neptune cluster, and the change set was not applied to Neptune or Memgraph.

## What to read next

- [Export](export.md) lists every option and what each node and relationship carries.
- [Graph playground](graph-playground.md) sets up a private Neo4j on your computer to browse and query.
- [Maintain a KB with a team](maintaining.md) covers releases and what a reviewer checks.
