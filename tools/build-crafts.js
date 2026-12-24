/* Rebuilds the recipe catalogue behind the Dashboard from Teamcraft's recipes and the game's
   Item table. It was first baked by a one-off script that was not kept, so this reproduces its
   rules and carries the hand-made parts of that bake forward:
     Dashboard  every marketable item a personal (not Free Company) recipe makes
   Each row also says which crafter makes it and at what level (the Class and level filters),
   whether any recipe can make it HQ, and whether it is an ingredient of some recipe (the
   Precrafts filter, which took over from the old Precrafts tab).
   What carries forward from the catalogue already in src/data/:
   - every row's order, so a rebake only shows what actually changed
   - the Dashboard's HQ or NQ choice for each item. About 430 HQ-able materials were set to
     sell NQ, which game data cannot reproduce, so only new items get the default (HQ when
     any recipe can make it HQ)
   - which recipe a row is costed on, where an item has several and the chosen one still exists
   The "new" badge: an item whose id is past every id the old catalogue knew is new to the
   game, and is tagged with the patch; tags from any earlier patch are dropped.
     node tools/build-crafts.js             tag with the latest patch (PATCH env, or GitHub)
     node tools/build-crafts.js --offline   no lookup: new items stay untagged, old tags stay
   Writes out/DASHBOARD.json as one-line JSON text; apply.js lays it out in src/data/. */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { OUT, ROOT, need, readJSON, items, marketable, latestGameData, basePatch, samePatch } = require("./lib/common");

const JOBS = { 8: "CRP", 9: "BSM", 10: "ARM", 11: "GSM", 12: "LTW", 13: "WVR", 14: "ALC", 15: "CUL" };

/* the desk's own category words, so a new row's tag matches every other tab */
function loadCatLabel() {
  const src = fs.readFileSync(path.join(ROOT, "src/shared/data-layer.js"), "utf8");
  const a = src.indexOf("const CAT_GENERAL"), b = src.indexOf("function catSlug");
  if (a < 0 || b < a) throw new Error("src/shared/data-layer.js: could not find catLabel (CAT_GENERAL ... catSlug)");
  const box = {};
  vm.runInNewContext(src.slice(a, b) + "\nthis.catLabel = catLabel;", box);
  return box.catLabel;
}

(async () => {
  const offline = process.argv.includes("--offline");
  let patch = process.env.PATCH || null;
  if (!patch && !offline) {
    try { patch = (await latestGameData()).patch; }
    catch (e) { console.log(`  note: could not look up the patch (${e.message}), so no "new" badges change`); }
  }
  /* the badge reads "new <patch>", so only a patch number will do, and a hotfix (8.0h1)
     counts as the patch it fixes: a commit titled anything else (latestGameData falls back
     to "new game data") leaves the badges alone */
  if (patch && !basePatch(patch)) {
    console.log(`  "${patch}" is not a patch number, so no "new" badges change`);
    patch = null;
  }
  if (patch) patch = basePatch(patch);

  const I = items();
  const catLabel = loadCatLabel();
  const all = readJSON(need("recipes.json"));
  const personal = all.filter(r => /^\d+$/.test(String(r.id)) && JOBS[r.job]);
  const byResult = new Map();
  for (const r of personal) { if (!byResult.has(r.result)) byResult.set(r.result, []); byResult.get(r.result).push(r); }
  /* ingredients of any recipe, the Free Company's included: workshop parts are precrafts too */
  const usedAsIngredient = new Set();
  for (const r of all) for (const i of r.ingredients || []) usedAsIngredient.add(i.id);

  const dashFile = path.join(ROOT, "src/data/dashboard.json");
  const dashText0 = fs.readFileSync(dashFile, "utf8"), oldDash = JSON.parse(dashText0);
  /* parsing puts numeric keys in ascending order, so the names map's own order is read off the text */
  const oldNameOrder = [...dashText0.slice(dashText0.lastIndexOf('"names"')).matchAll(/"(\d+)"\s*:/g)].map(m => +m[1]);
  /* past the newest item from before this patch: ones an earlier rebake already tagged with it do
     not count, or an item Teamcraft adds a week late with a lower id would miss its badge */
  const knownMax = Math.max(...oldDash.finished.filter(f => !(patch && samePatch(f.patch, patch))).map(f => f.id));
  const nameOf = id => (I[id] && I[id].n) || oldDash.names[id] || null;
  const maxRlvl = id => Math.max(...byResult.get(id).map(r => r.rlvl || r.lvl || 0));
  const byLevelThenId = (a, b) => maxRlvl(b) - maxRlvl(a) || b - a;

  const sells = [...byResult.keys()].filter(id => marketable(I, id));
  const sellSet = new Set(sells);
  const oldFinished = new Map(oldDash.finished.map(f => [f.id, f]));
  const added = sells.filter(id => !oldFinished.has(id)).sort(byLevelThenId);
  const dropped = oldDash.finished.filter(f => !sellSet.has(f.id));
  const order = [
    ...added.map(id => [id, byResult.get(id).some(r => r.hq) ? "hq" : "nq"]),
    ...oldDash.finished.filter(f => sellSet.has(f.id)).map(f => [f.id, f.q]),
  ];

  const sameRecipe = (r, baked) => r.yields === baked.yields && r.ingredients.length === baked.ingredients.length
    && r.ingredients.every((ing, k) => ing.id === baked.ingredients[k].id && ing.amount === baked.ingredients[k].amount);
  let repicked = 0, tagged = 0, untagged = 0;
  const finished = [], recipes = [];
  for (const [id, q] of order) {
    const options = byResult.get(id), baked = oldDash.recipes[id], old = oldFinished.get(id);
    let r = baked && options.find(o => sameRecipe(o, baked));
    if (!r) { r = options[options.length - 1]; if (baked) repicked++; }
    const ui = I[id].ui, kind = catLabel(ui).toLowerCase();
    const f = { id, name: I[id].n, kind, group: kind, q, note: ui, job: JOBS[r.job], lvl: r.lvl };
    const jobs = [...new Set(options.map(o => o.job))].sort((a, b) => a - b).map(j => JOBS[j]);
    if (jobs.length > 1) f.jobs = jobs;
    if (!options.some(o => o.hq)) f.nohq = 1;
    if (usedAsIngredient.has(id)) f.pre = 1;
    let tag = old && old.patch;
    if (patch) {
      if (tag && !samePatch(tag, patch)) { tag = null; untagged++; }
      if (!old && id > knownMax) { tag = patch; tagged++; }
    }
    if (tag) f.patch = tag;
    finished.push(f);
    recipes.push([id, { name: f.name, yields: r.yields, ingredients: r.ingredients.map(i => ({ id: i.id, amount: i.amount })) }]);
  }

  const wanted = new Set();
  for (const [, r] of recipes) for (const i of r.ingredients) wanted.add(i.id);
  const nameIds = [...oldNameOrder.filter(id => wanted.has(id)),
    ...[...wanted].filter(id => !(id in oldDash.names)).sort((a, b) => a - b)];
  const unnamed = nameIds.filter(id => !nameOf(id));
  if (unnamed.length) console.log(`  WARNING: ${unnamed.length} ingredient(s) have no name in Item.csv: ${unnamed.slice(0, 5).join(", ")}`);

  /* written as text so the recipe and name maps keep the catalogue's order: an object
     would put numeric keys back in ascending order and turn the rebake diff into noise */
  const J = JSON.stringify;
  const dashText = "{" + J("finished") + ":" + J(finished) + ","
    + J("recipes") + ":{" + recipes.map(([id, r]) => J(String(id)) + ":" + J(r)).join(",") + "},"
    + J("names") + ":{" + nameIds.filter(nameOf).map(id => J(String(id)) + ":" + J(nameOf(id))).join(",") + "}}";
  JSON.parse(dashText);
  fs.writeFileSync(path.join(OUT, "DASHBOARD.json"), dashText);

  const list = ids => ids.slice(0, 8).map(id => `${nameOf(id)} (${id})`).join(", ") + (ids.length > 8 ? `, and ${ids.length - 8} more` : "");
  console.log(`  Dashboard  ${oldDash.finished.length} -> ${finished.length} items, ${finished.filter(f => f.pre).length} of them precrafts`
    + (added.length ? `\n    added: ${list(added)}` : "")
    + (dropped.length ? `\n    dropped (no longer a marketable craft): ${list(dropped.map(f => f.id))}` : "")
    + (repicked ? `\n    ${repicked} item(s) re-costed on another recipe: the baked one no longer exists` : "")
    + (patch ? `\n    patch ${patch}: ${tagged} tagged new, ${untagged} earlier "new" tag(s) dropped` : ""));
})().catch(e => { console.error(e.message); process.exit(1); });
