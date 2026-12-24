/* One command after a patch:
     node tools/rebake.js              download fresh data, rebuild, write into src/data and index.html
     node tools/rebake.js --offline    rebuild from what is already in tools/.cache
     node tools/rebake.js --reprice    also re-ask Universalis for the Duties price check
     node tools/rebake.js --early      leave Submersibles, Duties and Retainers as they are: right
                                       after a patch their loot records are too thin to trust
     node tools/rebake.js --keep-going a builder that fails leaves its tab as it is instead of
                                       stopping the rest (the weekly job does this)
   Then open index.html, check the Dashboard, Currencies, Vendors, Submersibles, Workshop,
   Duties, Scrips, Flips and Retainers tabs, and commit.
   What each builder warned about goes to tools/.cache/out/notes.json, which
   check-bake.js --hold reads to hold back only the tabs that need a human. */
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { OUT, writeJSON } = require("./lib/common");

const args = process.argv.slice(2), has = a => args.includes(a);
const offline = has("--offline") ? ["--offline"] : [], reprice = has("--reprice") ? ["--reprice"] : [];

/* [script, dataset, the files it leaves in out/, extra arguments, does it need loot records] */
const STEPS = [
  ["build-subs.js", "submersibles", ["SUB.json"], [], true],
  ["build-workshop.js", "workshop", ["WS.json"], []],
  ["build-currencies.js", "currencies", ["CURRENCIES.json"], []],   // before Duties and Scrips, which read its shops
  ["build-vendors.js", "vendors", ["VENDORS.json", "NPC_PRICES.json"], []],
  ["build-duties.js", "duties", ["DUTY.json"], reprice, true],
  ["build-crafts.js", "dashboard", ["DASHBOARD.json"], offline],
  ["build-scrips.js", "scrips", ["SCRIPS.json"], []],
  ["build-gathering.js", "gathering", ["GATHERING.json"], []],
  ["build-flips.js", "flips", ["FLIPS.json"], reprice],
  ["build-retainers.js", "retainers", ["RETAINERS.json"], reprice, true],   // last: it reads the others to say where else a drop comes from
];
/* sectors waiting on SubmarineTracker's breakpoints sort themselves out; every other note needs a human */
const NEEDS_HUMAN = l => /WARNING|note:/.test(l) && !/no breakpoints in SubmarineTracker yet/.test(l);

const say = (script, extra) => console.log(`\n> ${script} ${extra.join(" ")}`.trimEnd());
const run = (script, extra = []) => {
  say(script, extra);
  execFileSync(process.execPath, [path.join(__dirname, script), ...extra], { stdio: "inherit" });
};
/* runs a builder, showing its output as it comes and keeping it to read afterwards */
const build = (script, extra) => new Promise(done => {
  say(script, extra);
  const p = spawn(process.execPath, [path.join(__dirname, script), ...extra], { stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  for (const s of ["stdout", "stderr"]) { p[s].setEncoding("utf8"); p[s].on("data", d => { text += d; process[s].write(d); }); }
  p.on("close", code => done({ code, lines: text.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean) }));
});

(async () => {
  if (!has("--offline")) run("fetch-data.js");
  const notes = {};
  let partial = false;
  /* an old run's output must never pass for this one's */
  for (const [, , files] of STEPS) for (const f of files) fs.rmSync(path.join(OUT, f), { force: true });
  for (const [script, dataset, files, extra, loot] of STEPS) {
    if (loot && has("--early")) { console.log(`\n> ${script} skipped: too soon for loot records`); partial = true; continue; }
    const { code, lines } = await build(script, extra);
    if (code !== 0) {
      if (!has("--keep-going")) throw new Error(script + " failed");
      for (const f of files) fs.rmSync(path.join(OUT, f), { force: true });
      notes[dataset] = [`${script} failed: ${lines.find(l => /Error/.test(l)) || lines[lines.length - 1] || "exit code " + code}`];
      partial = true;
      continue;
    }
    const flagged = lines.filter(NEEDS_HUMAN);
    if (flagged.length) notes[dataset] = flagged;
  }
  writeJSON(path.join(OUT, "notes.json"), notes);
  run("apply.js", partial ? ["--partial"] : []);
  console.log("\nDone. Review the tabs, then `git diff --stat` and commit.");
})().catch(e => {
  console.error("\n" + e.message + "\nRebake stopped: src/ and index.html were not changed unless apply.js ran.");
  process.exit(1);
});
