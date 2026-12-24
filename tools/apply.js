/* Writes the rebuilt data into src/data/, then rebuilds index.html:
   - the CD, VD, SUB, WS, DUTY, T4, FLIP_ITEMS and VITEMS datasets of the Currencies, Vendors,
     Submersibles, Workshop, Duties + Maps, Scrips, Flips, Retainers and Gathering tabs, and the DATA recipe
     catalogue of the Dashboard
   - NPC_PRICES, the NPC price index the shell hands to every crafting tab
   - ICON_INDEX and ITEM_INDEX: any item those tabs show, and any marketable item at all (the
     Undercuts tab can meet any of them on a retainer), that the desk has no icon or searchable
     name for yet is added; icons already in the index are left alone, names are re-read from
     Item.csv so a renamed item, or one an old bake named after its shop, is put right
   - RECIPE_INDEX: rebuilt whole from Teamcraft's recipes, so new crafts get their
     simulator link
   Nothing else in src/ is touched.
     node tools/apply.js --partial   a dataset with no output (skipped, or its builder failed)
                                     keeps what src/data/ already has, instead of being an error */
const fs = require("fs");
const { cached, need, readJSON, items, marketable, decodeIndex, encodeIndex } = require("./lib/common");
const { INDEX, readSrc, writeSrc, build } = require("./build");
const { formatJSON, minifyJSON } = require("./lib/json-text");

const I = items();
const report = [];
const partial = process.argv.includes("--partial");
const built = file => !partial || fs.existsSync(cached("out/" + file));
const output = (file, none) => built(file) ? readJSON(need("out/" + file)) : none;

/* ---- each tab's data ---- */
for (const [tab, name, file, dataName] of [["currencies", "CD", "CURRENCIES.json"], ["vendors", "VD", "VENDORS.json"],
  ["submersibles", "SUB", "SUB.json"], ["workshop", "WS", "WS.json"], ["duties", "DUTY", "DUTY.json"],
  ["dashboard", "DATA", "DASHBOARD.json"],
  ["scrips", "T4", "SCRIPS.json"], ["flips", "FLIP_ITEMS", "FLIPS.json"], ["gathering", "GATHER", "GATHERING.json"], ["retainer", "VITEMS", "RETAINERS.json", "retainers"]]) {
  const data = `data/${dataName || tab}.json`;
  const html = readSrc(`tabs/${tab}.html`);
  if (![`json`, `pack`].some(kind => html.includes(`const ${name} = /*@${kind} ${data}*/null;`)))
    throw new Error(`src/tabs/${tab}.html has no "const ${name} = /*@json ${data}*/null;" (or /*@pack …*/) line to fill`);
  if (!built(file)) { report.push(`${tab.padEnd(12)} ${name.padEnd(5)} left as it was`); continue; }
  /* read as text, not parsed and re-written: the Dashboard catalogue's key order is part of the file */
  const text = fs.readFileSync(need("out/" + file), "utf8");
  JSON.parse(text);
  const json = text.replace(/<\//g, "<\\/");
  const before = minifyJSON(readSrc(data)).length;
  writeSrc(data, formatJSON(json));
  report.push(`${tab.padEnd(12)} ${name.padEnd(5)} ${(before / 1024).toFixed(0)} KB -> ${(json.length / 1024).toFixed(0)} KB`);
}

/* ---- the NPC price index, which the shell hands to every crafting tab ---- */
if (built("NPC_PRICES.json")) {
  if (!readSrc("index.html").includes("const NPC_PRICES = /*@json data/npc-prices.json*/null;"))
    throw new Error('src/index.html has no "const NPC_PRICES = /*@json data/npc-prices.json*/null;" line to fill');
  const text = fs.readFileSync(need("out/NPC_PRICES.json"), "utf8");
  JSON.parse(text);
  const json = text.replace(/<\//g, "<\\/");
  const before = minifyJSON(readSrc("data/npc-prices.json")).length;
  writeSrc("data/npc-prices.json", formatJSON(json));
  report.push(`${"shell".padEnd(12)} ${"NPC_PRICES"} ${(before / 1024).toFixed(0)} KB -> ${(json.length / 1024).toFixed(0)} KB`);
}

/* ---- icons and search names for everything those tabs show ---- */
const SUB = output("SUB.json", { names: {} }), WS = output("WS.json", { names: {} }), DUTY = output("DUTY.json", { items: [] });
const CUR = output("CURRENCIES.json", { items: {}, currencies: [] }), VEN = output("VENDORS.json", { r: [] });
const DASH = output("DASHBOARD.json", { finished: [], names: {} });
const SCRIPS = output("SCRIPS.json", { materia: [], collectibles: [] }), FLIPS = output("FLIPS.json", []), RET = output("RETAINERS.json", []);
const GATHER = output("GATHERING.json", []);
const treeIds = n => [n.id, ...(n.ings || []).flatMap(treeIds)];
const shown = new Set([
  ...Object.keys(CUR.items).map(Number),
  ...CUR.currencies.map(c => c.id),
  ...VEN.r.map(r => r[0]),
  ...Object.keys(SUB.names).map(Number),
  ...Object.keys(WS.names).map(Number),
  ...DUTY.items.map(x => x.i),
  ...DUTY.items.flatMap(x => x.src.filter(s => s.curId).map(s => s.curId)),
  ...(DUTY.maps || []).flatMap(m => [...m.maps, ...m.loot.map(l => l[0])]),
  ...DASH.finished.map(f => f.id),
  ...Object.keys(DASH.names).map(Number),
  ...SCRIPS.materia.map(m => m.id),
  ...SCRIPS.collectibles.flatMap(c => treeIds(c.tree)),
  ...FLIPS.map(f => f.id),
  ...RET.map(r => r.i),
  ...GATHER.map(g => g.i),
  ...Object.keys(I).map(Number).filter(id => marketable(I, id)),
]);
const icons = decodeIndex(readSrc("data/icon-index.txt")), names = decodeIndex(readSrc("data/item-index.txt"));
const teamcraftIcons = readJSON(need("item-icons.json"));
let addIcons = 0, addNames = 0, fixNames = 0;
for (const id of shown) {
  if (!icons.has(id)) {
    const m = /(\d{6})(?:_hr1)?\.tex/.exec(teamcraftIcons[id] || "");
    const ic = m ? +m[1] : (I[id] && I[id].ic) || 0;
    if (ic) { icons.set(id, ic.toString(36)); addIcons++; }
  }
  if (!names.has(id) && I[id]) { names.set(id, I[id].n); addNames++; }
}
/* every name comes from Item.csv, entries from older bakes included: some of those were the
   shop or category an item came from rather than the item, which the Undercuts tab then showed */
for (const id of names.keys()) if (I[id] && names.get(id) !== I[id].n) { names.set(id, I[id].n); fixNames++; }
writeSrc("data/icon-index.txt", encodeIndex(icons));
writeSrc("data/item-index.txt", encodeIndex(names));
report.push(`ICON_INDEX   +${addIcons} (${icons.size} items)`,
  `ITEM_INDEX   +${addNames}, ${fixNames} renamed (${names.size} items)`);

/* ---- recipe ids for the Teamcraft simulator links: lowest recipe id per item ---- */
const recipes = new Map();
for (const r of readJSON(need("recipes.json"))) {
  if (typeof r.id !== "number" && !/^\d+$/.test(String(r.id))) continue;
  const id = +r.id, have = recipes.get(r.result);
  if (have == null || id < have) recipes.set(r.result, id);
}
const oldRecipes = decodeIndex(readSrc("data/recipe-index.txt"));
const enc = new Map([...recipes].map(([item, rid]) => [item, rid.toString(36)]));
writeSrc("data/recipe-index.txt", encodeIndex(enc));
report.push(`RECIPE_INDEX ${oldRecipes.size} -> ${enc.size} items`);

fs.writeFileSync(INDEX, build());
console.log("src/data/ updated and index.html rebuilt:\n  " + report.join("\n  "));
