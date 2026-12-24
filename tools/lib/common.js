/* Shared helpers for the rebake tools: paths, the download cache, the game's CSV
   sheets, and the item indexes baked into src/data/. */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const CACHE = path.join(ROOT, "tools", ".cache");
const OUT = path.join(CACHE, "out");
fs.mkdirSync(OUT, { recursive: true });

const cached = name => path.join(CACHE, name);
const readJSON = file => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJSON = (file, data) => fs.writeFileSync(file, JSON.stringify(data));
const need = name => {
  const f = cached(name);
  if (!fs.existsSync(f)) throw new Error(`${name} is not downloaded yet — run "node tools/fetch-data.js" first`);
  return f;
};

/* ---- the datamining CSVs: row 0 is the header, quoted fields may hold commas and newlines ---- */
function parseCSV(text) {
  const out = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f.replace(/\r$/, "")); out.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f.length || row.length) { row.push(f); out.push(row); }
  return out;
}
function sheet(name) {
  const all = parseCSV(fs.readFileSync(need(name + ".csv"), "utf8"));
  const head = all[0];
  return all.slice(1).filter(r => r.length > 1).map(r => { const o = {}; head.forEach((h, i) => o[h] = r[i]); return o; });
}

/* ---- every item, reduced to what the builders read; rebuilt when Item.csv changes ----
   n name, pl NPC sell price, ui UI category, sc market board search category (0 =
   not marketable), ut untradable, ic icon */
function items() {
  const src = need("Item.csv"), dst = cached("items_min.json");
  if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs > fs.statSync(src).mtimeMs) return readJSON(dst);
  const ui = {}; for (const r of sheet("ItemUICategory")) ui[r["#"]] = r.Name;
  const m = {};
  for (const r of sheet("Item")) {
    if (!r.Name) continue;
    m[r["#"]] = { n: r.Name, pl: +r.PriceLow, ui: ui[r.ItemUICategory] || "", sc: +r.ItemSearchCategory, ut: r.IsUntradable === "True", ic: +r.Icon };
  }
  writeJSON(dst, m);
  return m;
}
const marketable = (I, id) => !!(I[id] && I[id].sc > 0 && !I[id].ut);

/* ---- the "base36 id-delta value" encoding shared by ICON_INDEX, ITEM_INDEX, RECIPE_INDEX ---- */
function decodeIndex(text) {
  const m = new Map(); let id = 0;
  for (const l of text.split("\n")) { const sp = l.indexOf(" "); if (sp < 0) continue; id += parseInt(l.slice(0, sp), 36); m.set(id, l.slice(sp + 1)); }
  return m;
}
function encodeIndex(m) {
  let prev = 0;
  return [...m.keys()].sort((a, b) => a - b).map(id => { const s = (id - prev).toString(36) + " " + m.get(id); prev = id; return s; }).join("\n");
}

/* ---- the patch the game data is on ----
   A patch shows up as a new commit to ffxiv-datamining's csv/en folder, titled with the
   patch ("7.56 (#117)"), and each of its hotfixes as another ("7.56h1"). Housekeeping commits
   ("update submodules", "TC 7.25") are passed over: they are not a patch.
     patch  the newest title, hotfix and all; kept to plain characters, since it ends up in a
            commit message, an issue and a badge on the page
     when   when that newest commit landed
     since  when the patch it belongs to first landed, so a hotfix does not restart the clock */
const PATCH_RE = /^(\d+\.\d+)[a-z]?(h\d+)?\b/;
/* "7.56h1" -> "7.56"; null for anything that is not a patch number */
const basePatch = title => { const m = PATCH_RE.exec(title || ""); return m ? m[1] : null; };
/* "7.5" and "7.50" are one patch */
const samePatch = (a, b) => basePatch(a) !== null && basePatch(b) !== null && +basePatch(a) === +basePatch(b);
function readPatches(commits) {
  if (!commits.length) throw new Error("ffxiv-datamining has no commits under csv/en — has the folder moved?");
  const title = c => c.commit.message.split("\n")[0].replace(/\s*\(#\d+\)/g, "").replace(/[^\w .-]/g, "").trim();
  const date = c => new Date(c.commit.committer.date);
  const latest = commits.find(c => basePatch(title(c))) || commits[0], patch = title(latest) || "new game data";
  const first = commits.filter(c => samePatch(title(c), patch)).pop() || latest;
  return { patch, when: date(latest), since: date(first) };
}
async function latestGameData() {
  const headers = { "User-Agent": "ffxiv-gil-desk-rebake", Accept: "application/vnd.github+json" };
  if (process.env.GH_TOKEN) headers.Authorization = "Bearer " + process.env.GH_TOKEN;
  const r = await fetch("https://api.github.com/repos/xivapi/ffxiv-datamining/commits?path=csv/en&per_page=40", { headers });
  if (!r.ok) throw new Error("GitHub API " + r.status + " asking for the latest game data commit");
  return readPatches(await r.json());
}

/* ---- a price check against Universalis ----
   The average sale price of each item across a region or data centre (NQ, else HQ), or null
   when it has none. Cached per item in tools/.cache/prices2-<scope>.json, so builders asking
   about different items share one file without wiping each other: an item is asked about again
   once its price is a day old, or an hour old with --reprice on the command line (so two
   builders in one rebake do not both ask). */
async function regionPrices(scope, ids) {
  const file = cached(`prices2-${scope}.json`);
  let seen = {};
  try { if (fs.existsSync(file)) seen = readJSON(file); } catch (e) { seen = {}; }
  const maxAge = process.argv.includes("--reprice") ? 3600000 : 86400000, now = Date.now();
  const todo = ids.filter(id => !(seen[id] && now - seen[id][1] < maxAge));
  const out = {};
  const region = /^(Europe|North-America|Japan|Oceania)$/.test(scope);
  for (let i = 0; i < todo.length; i += 100) {
    const batch = todo.slice(i, i + 100);
    for (let a = 0; a < 5; a++) {
      try {
        const r = await fetch(`https://universalis.app/api/v2/aggregated/${scope}/${batch.join(",")}`);
        if (!r.ok) throw new Error("HTTP " + r.status);
        const j = await r.json();
        for (const row of j.results || []) {
          const pick = q => q && q.averageSalePrice && q.averageSalePrice[region ? "region" : "dc"] ? q.averageSalePrice[region ? "region" : "dc"].price : null;
          out[row.itemId] = pick(row.nq) ?? pick(row.hq);
        }
        for (const id of batch) { if (!(id in out)) out[id] = null; seen[id] = [out[id], now]; }
        break;
      } catch (e) {
        if (a === 4) throw new Error("Universalis " + scope + ": " + e.message);
        await new Promise(res => setTimeout(res, 3000 * (a + 1)));
      }
    }
    process.stdout.write(`\r  pricing on ${scope}: ${Math.min(i + 100, todo.length)}/${todo.length}`);
    await new Promise(res => setTimeout(res, 400));
  }
  if (todo.length) process.stdout.write("\n");
  writeJSON(file, seen);
  const res = {};
  for (const id of ids) res[id] = seen[id] ? seen[id][0] : null;
  return res;
}

module.exports = { ROOT, CACHE, OUT, cached, need, readJSON, writeJSON, sheet, items, marketable, decodeIndex, encodeIndex, latestGameData, readPatches, basePatch, samePatch, regionPrices };
