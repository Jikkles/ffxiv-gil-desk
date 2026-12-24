/* A last look at index.html after a rebake, before anything is committed:
   - every <script> in the page and in every tab still parses
   - the Dashboard, Gathering, Currencies, Vendors, Submersibles, Workshop, Duties + Maps, Scrips, Flips and
     Retainers data, and the NPC price index, did not shrink
     by more than a quarter
     against the last commit (a source changing its format would show up as a collapse)
     node tools/check-bake.js
     node tools/check-bake.js --hold   hold back only the datasets that need a human: any that
        shrank, or whose builder warned or failed (tools/.cache/out/notes.json), go back to the
        last commit's, index.html is rebuilt, and the rest is checked again. What was held and
        why goes to tools/.cache/out/held.md, and held=true|false to $GITHUB_OUTPUT
   Exits 1 with the reasons if anything looks wrong. */
const { execFileSync } = require("child_process");
const fs = require("fs");
const vm = require("vm");
const { ROOT, cached, readJSON } = require("./lib/common");
const { INDEX, writeSrc, build } = require("./build");

/* the least of its old size a count may keep. Duties lists only what sells above a price floor,
   so it swings with the market (346 to 303 in a month with no patch); the rest barely move */
const SHRINK = 0.75, SHRINK_OF = { "duty items": 0.5 };
/* which dataset each count belongs to, and the files in src/data/ each dataset is */
const DATASET = {
  "currencies": "currencies", "currency offers": "currencies", "vendor items": "vendors", "vendor NPCs shown": "vendors",
  "submarine sectors": "submersibles", "sectors with loot": "submersibles", "workshop projects": "workshop", "workshop recipes": "workshop",
  "duty items": "duties", "maps and portals": "duties", "dashboard crafts": "dashboard", "scrip collectables": "scrips",
  "flip items": "flips", "gathered items": "gathering", "retainer drops": "retainers", "NPC-sold materials": "vendors",
};
const FILES = { vendors: ["vendors.json", "npc-prices.json"] };

/* the shell, and each tab document (one per line of BLOBS) */
function documents(text) {
  const docs = { shell: [] };
  for (const l of text.split("\n")) {
    const m = /^  "([\w-]+)": "/.exec(l);
    if (m) docs[m[1]] = JSON.parse(l.slice(l.indexOf('": "') + 3).replace(/,\r?$/, ""));
    else docs.shell.push(l);
  }
  docs.shell = docs.shell.join("\n");
  return docs;
}
const dataset = (docs, tab, name) => {
  const m = new RegExp("^const " + name + " = ([^\\r\\n]*);", "m").exec(docs[tab] || "");
  /* the Dashboard's is packed, with its unpacker in front, so run it rather than parse it */
  try { return m ? (/^[[{]/.test(m[1]) ? JSON.parse(m[1]) : vm.runInNewContext(m[1])) : null; }
  catch (e) { return null; }   // reported below as "none left"
};
function counts(docs) {
  const SUB = dataset(docs, "submersible", "SUB"), WS = dataset(docs, "workshop", "WS"), DUTY = dataset(docs, "duties", "DUTY");
  const CD = dataset(docs, "currencies", "CD"), VD = dataset(docs, "vendors", "VD");
  const DATA = dataset(docs, "all", "DATA");
  const GATHER = dataset(docs, "gathering", "GATHER");
  const T4 = dataset(docs, "materia", "T4"), FLIPS = dataset(docs, "flips", "FLIP_ITEMS"), RET = dataset(docs, "retainer", "VITEMS");
  const NPC = dataset(docs, "shell", "NPC_PRICES");
  return {
    "currencies": CD ? CD.currencies.length : 0,
    "currency offers": CD ? CD.currencies.reduce((s, c) => s + c.items.length, 0) : 0,
    "vendor items": VD ? VD.r.length : 0,
    "vendor NPCs shown": VD ? VD.r.filter(r => r[5] >= 0).length : 0,
    "submarine sectors": SUB ? SUB.sectors.length : 0,
    "sectors with loot": SUB ? SUB.sectors.filter(s => s.loot.length).length : 0,
    "workshop projects": WS ? WS.projects.length : 0,
    "workshop recipes": WS ? Object.keys(WS.recipes).length : 0,
    "duty items": DUTY ? DUTY.items.length : 0,
    "maps and portals": DUTY && DUTY.maps ? DUTY.maps.length : 0,
    "dashboard crafts": DATA ? DATA.finished.length : 0,
    "scrip collectables": T4 ? T4.collectibles.length : 0,
    "flip items": FLIPS ? FLIPS.length : 0,
    "gathered items": GATHER ? GATHER.length : 0,
    "retainer drops": RET ? RET.length : 0,
    "NPC-sold materials": NPC ? NPC.r.length : 0,
  };
}

const problems = [], shrunk = {};
let now = documents(fs.readFileSync(INDEX, "utf8"));

for (const [doc, html] of Object.entries(now)) {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m, n = 0;
  while ((m = re.exec(html))) {
    n++;
    /* tabs carry /*__ICON_INDEX__*\/-style slots the shell fills in when it loads them */
    const code = m[1].replace(/\/\*__[A-Z_]+__\*\//g, "0");
    try { new vm.Script(code, { filename: `${doc} script ${n}` }); }
    catch (e) { problems.push(`${doc}: script ${n} no longer parses — ${e.message}`); }
  }
}

const HOLD = process.argv.includes("--hold");
let before = null;
try { before = documents(execFileSync("git", ["show", "HEAD:index.html"], { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })); }
catch (e) { console.log("  (no committed index.html to compare against)"); }
const a = counts(now), b = before && counts(before);
for (const k of Object.keys(a)) {
  console.log(`  ${k.padEnd(18)} ${b ? String(b[k]).padStart(5) + " -> " : ""}${a[k]}`);
  const why = !a[k] ? `${k}: none left` : b && a[k] < b[k] * (SHRINK_OF[k] || SHRINK) ? `${k}: dropped from ${b[k]} to ${a[k]}` : null;
  if (!why) continue;
  if (HOLD && b && b[k]) (shrunk[DATASET[k]] = shrunk[DATASET[k]] || []).push(why);
  else problems.push(why);
}

/* ---- put back the datasets that need a human, and let the rest through ---- */
if (HOLD) {
  const held = {}, notesFile = cached("out/notes.json"), heldFile = cached("out/held.md");
  const notes = fs.existsSync(notesFile) ? readJSON(notesFile) : {};
  for (const why of [notes, shrunk]) for (const d in why) held[d] = (held[d] || []).concat(why[d]);
  fs.rmSync(heldFile, { force: true });
  if (Object.keys(held).length) {
    for (const d in held) for (const f of FILES[d] || [d + ".json"])
      writeSrc("data/" + f, execFileSync("git", ["show", "HEAD:src/data/" + f], { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
    fs.writeFileSync(INDEX, build());
    now = documents(fs.readFileSync(INDEX, "utf8"));
    const c = counts(now);
    for (const k in DATASET) if (held[DATASET[k]] && b && c[k] !== b[k]) problems.push(`${k}: could not be put back (${c[k]}, was ${b[k]})`);
    const text = Object.entries(held).map(([d, why]) => `${d}\n` + why.map(w => "  " + w).join("\n")).join("\n");
    fs.writeFileSync(heldFile, text + "\n");
    console.log("\nheld back, left as last committed:\n  " + text.replace(/\n/g, "\n  "));
  }
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `held=${Object.keys(held).length > 0}\n`);
}

if (problems.length) {
  console.log("\nCHECK FAILED:\n  " + problems.join("\n  "));
  process.exit(1);
}
console.log("check passed");
