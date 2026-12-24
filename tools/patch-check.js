/* Is a patch due a rebake? The weekly GitHub job asks this before doing anything.
   A patch shows up as a new commit to ffxiv-datamining's csv/en folder (they are titled
   with the patch, e.g. "7.56"). Recipes, gathering nodes and shops are right from the first
   day, so the first weekly check after a patch rebakes those ("early"). Loot rates wait
   LOOT_DAYS from the patch itself, not from its latest hotfix, for players' records to build
   up. Then everything is rebaked on every weekly check until STOP_DAYS after the newest
   game data, so the rates keep improving for a month. Past that it does nothing.
     node tools/patch-check.js           print the answer
     node tools/patch-check.js --force   say yes to a full rebake regardless
   Under GitHub Actions it also writes rebake=true|false, early=true|false, patch and days
   to $GITHUB_OUTPUT. */
const fs = require("fs");
const { latestGameData } = require("./lib/common");

const LOOT_DAYS = 10;
const STOP_DAYS = 38;

function decide({ when, since }, now, force) {
  const days = Math.floor((now - when) / 86400000), age = Math.floor((now - since) / 86400000);
  const rebake = force || days <= STOP_DAYS;
  return { days, age, rebake, early: rebake && !force && age < LOOT_DAYS };
}
module.exports = { decide };

if (require.main === module) (async () => {
  const data = await latestGameData(), force = process.argv.includes("--force");
  const { days, age, rebake, early } = decide(data, Date.now(), force);

  console.log(`latest game data: "${data.patch}", ${data.when.toISOString().slice(0, 10)} (${days} day(s) ago; the patch itself ${age})`);
  console.log(!rebake ? `rebake: no — the ${STOP_DAYS}-day window has passed`
    : force ? "rebake: yes (forced)"
    : early ? `rebake: yes, all but the loot tabs — those wait until day ${LOOT_DAYS} for records`
    : `rebake: yes — inside the ${STOP_DAYS}-day window`);

  if (process.env.GITHUB_OUTPUT)
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `rebake=${rebake}\nearly=${early}\npatch=${data.patch}\ndays=${days}\n`);
})().catch(e => { console.error(e.message); process.exit(1); });
