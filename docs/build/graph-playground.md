# Graph playground

A graph playground is a graph database on your own computer, loaded with your KB. You can see how classes and instances connect and ask your own questions while you model. Nothing is hosted, and nothing leaves your machine. okb writes the files, and you run the database.

This page loads the espresso KB into [Neo4j](https://neo4j.com/), a graph database. The files come from [`okb export`](export.md). To load a team's real database instead, see [Load a KB into a graph database](load-a-graph-database.md). That's a different job, and the playground isn't for it.

## What you need

- okb, installed as in [Quickstart](../getting-started/quickstart.md).
- A KB folder. This page uses the one in `packages/okb/examples/espresso/`. To use your own, run the commands from your KB's folder.
- Neo4j Community Edition. On a Mac, or on Linux with Homebrew, run `brew install neo4j`. Homebrew installs the Java that Neo4j needs. Other systems: install Neo4j from the [Neo4j download page](https://neo4j.com/download/) and change the first two lines of the setup below to point at its `conf` folder.

## Load the KB and start the database

Run these commands from the KB's folder, in one go. They create a `playground/` folder next to your KB, so add `playground/` to `.gitignore`.

```bash
okb export --format neo4j-csv --out playground/csv
cd playground
cp -R "$(brew --prefix neo4j)/libexec/conf" conf
cat > conf/neo4j.conf <<CONF
server.directories.data=$PWD/data
server.directories.logs=$PWD/logs
server.directories.run=$PWD/run
server.directories.transaction.logs.root=$PWD/data/transactions
initial.dbms.default_database=okb
dbms.security.auth_enabled=false
server.bolt.listen_address=127.0.0.1:7699
server.bolt.advertised_address=127.0.0.1:7699
server.http.listen_address=127.0.0.1:7499
server.https.enabled=false
CONF
export NEO4J_CONF="$PWD/conf"
(cd csv && sh import.sh)
neo4j start
```

The first command writes the CSV files. The rest set up a private copy of Neo4j's settings, load the files and start the database. The import prints how many nodes and relationships it loaded. For espresso, that's 21 nodes and 25 relationships.

What the setup does:

- **It keeps everything in `playground/`.** The data, the logs and the settings all live there, so the playground can't touch another Neo4j on your machine. To remove it, stop the database and delete the folder.
- **It names the database `okb`.** That's the name `import.sh` loads into. Neo4j Community Edition runs one user database, so the settings make `okb` the default.
- **It uses ports 7499 and 7699.** Neo4j's usual ports are 7474 and 7687. These differ so the playground can run next to another Neo4j. Change them if they're taken.
- **It turns sign-in off.** The database listens on `127.0.0.1` only, so nothing outside your computer can reach it. Don't reuse these settings for a shared server.

The database takes about 15 seconds to be ready.

## Browse it

Open [http://localhost:7499/browser/](http://localhost:7499/browser/). If Neo4j Browser asks where to connect, enter `bolt://localhost:7699` and choose the database `okb`. There's no user or password. Then run a query. This one draws every drink and what it contains:

```cypher
MATCH (d:Drink)-[r:CONTAINS]->(i:Ingredient) RETURN d, r, i
```

Each drink is a node with its name and values. Its labels are its class and every class above it, so `(:PureEspresso:Espresso:Drink:EspressoDrink)` says "a kind of Espresso, which is a kind of Drink". This one lists the drinks that contain milk foam:

```cypher
MATCH (d:Drink)-[:CONTAINS]->(:Ingredient {name: "Milk foam"}) RETURN d.name ORDER BY d.name
```

It returns Vertex breve, Vertex cappuccino and Vertex macchiato. To see everything, `MATCH (n) RETURN n`. To run queries in a terminal, use `cypher-shell -a bolt://127.0.0.1:7699 -d okb`.

## Stop, restart and reload

Each time you open a new terminal, set the settings folder first. Then stop or start the database:

```bash
export NEO4J_CONF="$PWD/conf"   # from inside playground/
neo4j stop
neo4j start
```

The data stays in `playground/data`, so a restart keeps it. After your KB changes, load it again. The import only fills an empty database, so delete the old data first:

```bash
neo4j stop
rm -rf data
cd .. && okb export --format neo4j-csv --out playground/csv && cd playground
(cd csv && sh import.sh)
neo4j start
```

## What this doesn't do

- **It doesn't sync.** The playground is a copy from the moment you exported. Load it again to see changes.
- **It doesn't load a real database.** A team's shared or production database needs its own steps. See [Load a KB into a graph database](load-a-graph-database.md).
- **It leaves out schema classes by default.** Add `--with-schema` to the export to get the class graph too. See [Export](export.md).
- **It needs the CSV format.** `okb export` also writes an openCypher script, which suits a database that is already running. See [Export](export.md).
