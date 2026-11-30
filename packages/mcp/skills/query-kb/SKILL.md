---
name: query-kb
description: Answer questions from an okb knowledge base that an okb-mcp server serves, using its describe_ontology, find, get, traverse and list_rules tools, and quote the rule and source behind each answer. Use it whenever the okb-mcp tools are connected and someone asks what a KB says, which things match, how things relate, or what must hold. Not for building or changing a KB.
---

# Query a KB

**Version 0.2.0.** It matches the `@ontology-kit/mcp` version it ships with.

Answer questions from a knowledge base served by `okb-mcp`. The KB is the only source. Say what it says, show where it says it, and say plainly when it says nothing. The server only reads: nothing here changes the KB. To build or fix one, use the ontology skills that ship with okb.

## 1. Pick the tool

1. **`describe_ontology` first, once.** It lists what the KB covers, the class tree, the properties and relationships (with the exact names you will pass to other tools) and how many rules it holds. Keep it in mind; don't call it again.
2. **`find`, then `get`.** `find` finds candidates: `query` for words, `class` for the members of a class (subclasses included), `where` for values a thing has (`"*"` for any value), `allows` for values a class permits, `type` to narrow to classes, instances, properties, rules or sources. Use it for "which" and "list every" questions. Then `get` the one or two best matches for the full picture. A query is not an answer.
3. **`traverse` for links.** To follow one relationship from a starting point ("what is preferred over X", "what is built on Y"), name the relationship exactly as `describe_ontology` shows it. Add `direction: "in"` to read it backwards and `depth` (up to 3) to go further.
4. **`list_rules` for what must hold.** Filter by `about` (a class or instance), `modality` or `query`. A class includes the rules of its parent classes.

Names are forgiving (`Segmented Control`, `segmentedcontrol` and an id all work), and a name that matches nothing comes back with similar names.

## 2. Read what you get

- **Inverse relationships are one set of edges.** If `wrote` and `writtenBy` are inverses, "Ann wrote Tides" and "Tides is writtenBy Ann" are the same fact. Ask from whichever end you have, by either name, or with `direction: "in"`. Never conclude "no link" from one end alone.
- **Members inherit.** A class's fixed values and the rules that govern it apply to its subclasses and instances. A rule on `Overlay` covers `Modal`. When you answer for a member, check its parent classes with `get` or `list_rules`.
- **Filters mean different things.** `where` finds things that have a value. `allows` finds classes that permit one. A class that permits `size: large` has no `size` value until an instance sets one.
- **Read the modality.** MUST and MUST_NOT are requirements. SHOULD is a recommendation with exceptions. MAY is permission. Don't turn a SHOULD into "must", or the reverse.
- **Read the caveat.** A rule marked unverified, corrected, unsupported or overreach is weaker than one with no mark. Say so in your answer. Relationship links can carry a condition (`{condition: ...}`) and the rule behind them. Include the condition, because without it the answer overstates.

## 3. Answer with evidence

For each claim, give the rule's statement, its modality, and where it came from. What you can show depends on how the server was started (`--quotes`), so look at what the results contain and don't assume:

| You see                       | Say                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------- |
| A quote and a location        | Quote it, with the document, heading and line, such as “…” (Button › Accessibility, line 18). |
| Only `source: …` under a rule | The quote is the rule's own statement. Quote the statement and give that location.            |
| A location and no quote       | Give the rule's statement, and point to the document, heading and line.                       |
| Neither                       | Give the rule's statement and its modality, and say the source isn't shown to you.            |

Quote only text the tools returned, and never write a quote from memory. If `read_source` is among the tools (the server was started with `--read-source`), use it to read the cited section when the quote or the context matters: give it the document and heading or lines from a result. If it isn't there, don't look for it.

## 4. When the KB can't answer

- **Ambiguous name.** If a name matches several things (a class and a rule, say), `get` the likeliest, say which you chose, and mention the other.
- **Unknown name.** Read the suggestions the error gives, try one, and tell the person what you used. If nothing close exists, search with `find` and different words once or twice, not more.
- **No result.** Say "the KB doesn't cover this", name what you searched (tool, words, class) and, if useful, what it does cover nearby. Don't fill the gap from general knowledge. If you do add outside knowledge, label it as not from the KB.
- **No rule found** means the KB holds none, not that none exists. Say it that way. The server may also hold back unverified rules, so a missing rule is not proof that a source is silent.
- **Partial answer.** Give what the KB supports, and mark what it doesn't.
