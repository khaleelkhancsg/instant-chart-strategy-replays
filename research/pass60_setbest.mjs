// After a batch: each account and book's best trial so far (by its worst selection period, then its mean) becomes the
// base the next batch builds on (research/pass60_best.json).
import fs from "node:fs";
const ci = process.argv.indexOf("--suffix"), SUFFIX = ci > 0 ? process.argv[ci + 1] : process.argv.includes("--noclock") ? "_noclock" : "";
const all = fs.readFileSync(`research/pass60_trials${SUFFIX}.jsonl`, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l)), best = {};
for (const r of all) { const k = `${r.ev}|${r.base}`, b = best[k]; if (!b || r.worst > b.worst || (r.worst === b.worst && r.mean > b.mean)) best[k] = r; }
const out = Object.fromEntries(Object.entries(best).map(([k, r]) => [k, { params: r.params || {}, exec: r.exec || {}, filter: r.filter || {}, rules: r.rules || {}, ...(r.studies ? { studies: r.studies } : {}), ...(r.policy ? { policy: r.policy } : {}), ...(r.risk ? { risk: r.risk } : {}), ...(r.levelExit ? { levelExit: r.levelExit } : {}), from: r.name, worst: r.worst }]));
fs.writeFileSync(`research/pass60_best${SUFFIX}.json`, JSON.stringify(out, null, 1));
for (const [k, v] of Object.entries(out)) console.log(k.padEnd(24), String(v.worst).padStart(5), v.from);
