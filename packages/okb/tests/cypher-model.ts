/**
 * A small in-memory graph that runs the statements `okb export --format cypher` writes (a full load and a
 * `--since` change set), so a test can compare "release A, then the change set" with "release B" without a database.
 * It understands exactly the statement shapes okb writes and throws on any other, so a new shape can't slip by untested.
 */
export interface Model {
  nodes: Map<string, { labels: Set<string>; props: Record<string, unknown> }>;
  rels: Map<string, Record<string, unknown>>;
  releases: Map<string, string>;
}

export const emptyModel = (): Model => ({ nodes: new Map(), rels: new Map(), releases: new Map() });

class Reader {
  i = 0;
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
  ws() {
    while (/\s/.test(this.s[this.i] ?? "")) this.i++;
  }
  eat(t: string) {
    this.ws();
    if (!this.s.startsWith(t, this.i)) throw new Error(`expected ${t} at ${this.s.slice(this.i, this.i + 30)}`);
    this.i += t.length;
  }
  peek(t: string) {
    this.ws();
    return this.s.startsWith(t, this.i);
  }
  value(): unknown {
    this.ws();
    const ch = this.s[this.i];
    if (ch === '"') {
      let j = this.i + 1;
      while (this.s[j] !== '"') j += this.s[j] === "\\" ? 2 : 1;
      const v = JSON.parse(this.s.slice(this.i, j + 1));
      this.i = j + 1;
      return v;
    }
    if (ch === "[") {
      this.eat("[");
      const out: unknown[] = [];
      while (!this.peek("]")) {
        out.push(this.value());
        if (this.peek(",")) this.eat(",");
      }
      this.eat("]");
      return out;
    }
    if (ch === "{") return this.map();
    const m = /^(true|false|null|-?\d+(\.\d+)?([eE][+-]?\d+)?)/.exec(this.s.slice(this.i));
    if (!m) throw new Error(`can't read a value at ${this.s.slice(this.i, this.i + 30)}`);
    this.i += m[0].length;
    return m[0] === "null" ? null : m[0] === "true" ? true : m[0] === "false" ? false : Number(m[0]);
  }
  key(): string {
    this.ws();
    if (this.s[this.i] === "`") {
      let j = this.i + 1;
      let k = "";
      for (;;) {
        if (this.s[j] === "`" && this.s[j + 1] === "`") (k += "`"), (j += 2);
        else if (this.s[j] === "`") break;
        else k += this.s[j++];
      }
      this.i = j + 1;
      return k;
    }
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.s.slice(this.i))!;
    this.i += m[0].length;
    return m[0];
  }
  map(): Record<string, unknown> {
    this.eat("{");
    const out: Record<string, unknown> = {};
    while (!this.peek("}")) {
      const k = this.key();
      this.eat(":");
      out[k] = this.value();
      if (this.peek(",")) this.eat(",");
    }
    this.eat("}");
    return out;
  }
}

/** The statements of a script: comment lines and blank lines dropped, a statement ends at a line ending in `;`. */
export function statements(script: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  for (const line of script.split("\n")) {
    if (!cur.length && (line.trim() === "" || line.startsWith("//"))) continue;
    cur.push(line);
    if (line.endsWith(";")) {
      out.push(cur.join("\n"));
      cur = [];
    }
  }
  if (cur.length) throw new Error("the script ends inside a statement");
  return out;
}

const rk = (from: string, type: string, to: string) => `${from}\0${type}\0${to}`;
const unident = (s: string) => (s.startsWith("`") ? s.slice(1, -1).replace(/``/g, "`") : s);

/** Run a script against the model. A failing guard throws before anything changes. */
export function run(m: Model, script: string): void {
  for (const st of statements(script)) step(m, st);
}

function step(m: Model, st: string): void {
  let x: RegExpExecArray | null;
  if (st.startsWith("CREATE CONSTRAINT")) return;
  if ((x = /^OPTIONAL MATCH \(r:OkbRelease \{ontology: ("(?:[^"\\]|\\.)*")\}\)\nWITH r, CASE WHEN r\.version = ("(?:[^"\\]|\\.)*") THEN 1 ELSE 0 END AS atStartingVersion\nRETURN 1 \/ atStartingVersion AS atStartingVersion;$/.exec(st))) {
    if (m.releases.get(JSON.parse(x[1])) !== JSON.parse(x[2])) throw new Error("/ by zero (guard)");
    return;
  }
  if ((x = /^MERGE \(r:OkbRelease \{ontology: ("(?:[^"\\]|\\.)*")\}\) SET r\.version = ("(?:[^"\\]|\\.)*");$/.exec(st))) {
    m.releases.set(JSON.parse(x[1]), JSON.parse(x[2]));
    return;
  }
  if ((x = /^MATCH \(r:OkbRelease \{ontology: ("(?:[^"\\]|\\.)*")\}\) SET r\.version = ("(?:[^"\\]|\\.)*"), r\.ontology = ("(?:[^"\\]|\\.)*");$/.exec(st))) {
    const v = m.releases.get(JSON.parse(x[1]));
    if (v !== undefined) {
      m.releases.delete(JSON.parse(x[1]));
      m.releases.set(JSON.parse(x[3]), JSON.parse(x[2]));
    }
    return;
  }
  if (st.startsWith("UNWIND [")) {
    const r = new Reader(st.slice("UNWIND ".length));
    const rows = r.value() as any[];
    const rest = st.slice("UNWIND ".length + r.i).trim();
    if ((x = /^AS row MERGE \(n:OkbNode \{okbId: row\.okbId\}\) SET n (=|\+=) row((?:, n:[^,;]+)?);$/.exec(rest))) {
      const labels = x[2] ? x[2].slice(", n:".length).split(":").map(unident) : [];
      for (const row of rows) {
        const id = row.okbId as string;
        const cur = m.nodes.get(id) ?? { labels: new Set(["OkbNode"]), props: {} };
        cur.props = x[1] === "=" ? { ...row } : { ...cur.props, ...row };
        for (const l of labels) cur.labels.add(l);
        m.nodes.set(id, cur);
      }
      return;
    }
    if ((x = /^AS row MATCH \(a:OkbNode \{okbId: row\.from\}\) MATCH \(b:OkbNode \{okbId: row\.to\}\) MERGE \(a\)-\[r:([^\]]+)\]->\(b\) SET r (=|\+=) row\.props;$/.exec(rest))) {
      const type = unident(x[1]);
      for (const row of rows) {
        if (!m.nodes.has(row.from) || !m.nodes.has(row.to)) continue; // MATCH finds nothing, so nothing is created
        const k = rk(row.from, type, row.to);
        m.rels.set(k, x[2] === "=" ? { ...row.props } : { ...(m.rels.get(k) ?? {}), ...row.props });
      }
      return;
    }
    if ((x = /^AS row MATCH \(a:OkbNode \{okbId: row\.from\}\)-\[r:([^\]]+)\]->\(b:OkbNode \{okbId: row\.to\}\) DELETE r;$/.exec(rest))) {
      for (const row of rows) m.rels.delete(rk(row.from, unident(x[1]), row.to));
      return;
    }
    if (/^AS id MATCH \(n:OkbNode \{okbId: id\}\) DETACH DELETE n;$/.test(rest)) {
      for (const id of rows as string[]) {
        m.nodes.delete(id);
        for (const k of [...m.rels.keys()]) {
          const [a, , b] = k.split("\0");
          if (a === id || b === id) m.rels.delete(k);
        }
      }
      return;
    }
  }
  if ((x = /^MATCH \(n:OkbNode \{okbId: ("(?:[^"\\]|\\.)*")\}\) REMOVE (.+);$/.exec(st))) {
    const n = m.nodes.get(JSON.parse(x[1]));
    if (!n) return;
    for (const item of x[2].split(", ")) {
      if (item.startsWith("n:")) n.labels.delete(unident(item.slice(2)));
      else if (item.startsWith("n.")) delete n.props[unident(item.slice(2))];
      else throw new Error(`unknown REMOVE item ${item}`);
    }
    return;
  }
  if ((x = /^MATCH \(:OkbNode \{okbId: ("(?:[^"\\]|\\.)*")\}\)-\[r:([^\]]+)\]->\(:OkbNode \{okbId: ("(?:[^"\\]|\\.)*")\}\) REMOVE (.+);$/.exec(st))) {
    const props = m.rels.get(rk(JSON.parse(x[1]), unident(x[2]), JSON.parse(x[3])));
    if (!props) return;
    for (const item of x[4].split(", ")) delete props[unident(item.slice(2))];
    return;
  }
  throw new Error(`the model doesn't know this statement:\n${st.slice(0, 200)}`);
}

/** The graph as plain, sorted data, for deepEqual. The release node is compared separately by the caller when it matters. */
export function snapshot(m: Model) {
  const sort = (o: Record<string, unknown>) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
  return {
    nodes: [...m.nodes].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, n]) => ({ id, labels: [...n.labels].sort(), props: sort(n.props) })),
    rels: [...m.rels].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, p]) => ({ key: k.split("\0"), props: sort(p) })),
    releases: [...m.releases].sort(),
  };
}
