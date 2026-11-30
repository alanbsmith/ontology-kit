import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
// Through the package's own name, as another program would import it.
import * as api from "@ontology-kit/mcp";
import { createServer, EVIDENCE_MODES, loadForServing, OkbMcpError, SNAPSHOT_URI } from "@ontology-kit/mcp";
import { LUMEN } from "./helpers.ts";

test("the public API is exactly what the README documents", () => {
  assert.deepEqual(Object.keys(api).sort(), ["EVIDENCE_MODES", "OkbMcpError", "SNAPSHOT_URI", "createServer", "loadForServing"]);
  assert.equal(SNAPSHOT_URI, "eval-kit://snapshot");
});

test("the public API loads an ontology and serves it, with a snapshot report", async () => {
  assert.deepEqual(EVIDENCE_MODES, ["full", "locator", "none"]);
  const server = createServer(loadForServing(LUMEN).ontology, { evidence: "none", snapshot: { id: "lumen-demo", version: "1" } });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  try {
    const { contents } = await client.readResource({ uri: SNAPSHOT_URI });
    assert.deepEqual(JSON.parse((contents[0] as { text: string }).text), { id: "lumen-demo", version: "1" });
    assert.ok((await client.listTools()).tools.length >= 5);
    // The server reports this package's version, not a string of its own.
    const { version } = (await import("../package.json", { with: { type: "json" } })).default;
    assert.equal(client.getServerVersion()?.version, version);
  } finally {
    await client.close();
  }
});

test("a snapshot with an empty id or version is refused", () => {
  assert.throws(() => createServer(loadForServing(LUMEN).ontology, { snapshot: { id: "", version: "1" } }), OkbMcpError);
});
