// Wine and Food: exported by okb (meta-KB 2.8.1)
// Every node carries the OkbNode label and okbId, and MERGE matches on them, so you can run this script again without clearing the database. Neptune has no constraints: drop the first statement there.
// 2 class-level relationship value(s) point at classes (e.g. RedWine GOES_WELL_WITH RedMeat), not instances, so they're only exported with --with-schema.
// Inverse relationships are stored once: produces = MAKER followed backwards.

CREATE CONSTRAINT okb_id_unique IF NOT EXISTS FOR (n:OkbNode) REQUIRE n.okbId IS UNIQUE;

UNWIND [
  {okbId: "i.beaujolais-region-jz521c", name: "Beaujolais region"}
] AS row MERGE (n:OkbNode {okbId: row.okbId}) SET n = row, n:WineRegion;

UNWIND [
  {okbId: "i.chardonnay-grape-jwb195", name: "Chardonnay grape"},
  {okbId: "i.gamay-kfjm22", name: "Gamay"},
  {okbId: "i.merlot-grape-egah0e", name: "Merlot grape"},
  {okbId: "i.riesling-grape-139wgt", name: "Riesling grape"}
] AS row MERGE (n:OkbNode {okbId: row.okbId}) SET n = row, n:WineGrape;

UNWIND [
  {okbId: "i.chateau-morgon-beaujolais-ygb1b8", name: "Chateau Morgon Beaujolais", tanninLevel: "low", body: "light", color: "red", flavor: "delicate", sugar: "dry"}
] AS row MERGE (n:OkbNode {okbId: row.okbId}) SET n = row, n:Beaujolais:RedWine:Wine;

UNWIND [
  {okbId: "i.chateau-morgon-ypqfhf", name: "Chateau Morgon", location: "Beaujolais, France"},
  {okbId: "i.sterling-vineyards-agkt52", name: "Sterling Vineyards", location: "Napa Valley, California"}
] AS row MERGE (n:OkbNode {okbId: row.okbId}) SET n = row, n:Winery;

UNWIND [
  {okbId: "i.sterling-vineyards-merlot-8nm0jf", name: "Sterling Vineyards Merlot", tanninLevel: "moderate", body: "medium", color: "red", flavor: "moderate", sugar: "dry"}
] AS row MERGE (n:OkbNode {okbId: row.okbId}) SET n = row, n:Merlot:RedWine:Wine;

UNWIND [
  {from: "i.sterling-vineyards-merlot-8nm0jf", to: "i.merlot-grape-egah0e", props: {inheritedFrom: "Merlot"}},
  {from: "i.chateau-morgon-beaujolais-ygb1b8", to: "i.gamay-kfjm22", props: {}}
] AS row MATCH (a:OkbNode {okbId: row.from}) MATCH (b:OkbNode {okbId: row.to}) MERGE (a)-[r:GRAPE]->(b) SET r = row.props;

UNWIND [
  {from: "i.chateau-morgon-beaujolais-ygb1b8", to: "i.chateau-morgon-ypqfhf", props: {}},
  {from: "i.sterling-vineyards-merlot-8nm0jf", to: "i.sterling-vineyards-agkt52", props: {}}
] AS row MATCH (a:OkbNode {okbId: row.from}) MATCH (b:OkbNode {okbId: row.to}) MERGE (a)-[r:MAKER]->(b) SET r = row.props;

UNWIND [
  {from: "i.chateau-morgon-beaujolais-ygb1b8", to: "i.beaujolais-region-jz521c", props: {}}
] AS row MATCH (a:OkbNode {okbId: row.from}) MATCH (b:OkbNode {okbId: row.to}) MERGE (a)-[r:REGION]->(b) SET r = row.props;
