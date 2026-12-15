// The three shipped Donchian set-ups on thousands of made-up charts, to level out the noise in their pass rates.
//
//   node --max-old-space-size=12288 research/stochastic_pass.mjs --boot            (reshuffled real days, ~1 minute)
//   node --max-old-space-size=12288 research/stochastic_pass.mjs --charts 2000     (random-walk charts, ~30 minutes)
//
// The person (2026-12-15): "can you run them all against thousands of stochastic charts to level out the noise
// differences" -- after 25K donchian_shipped passed 43.6% of the held-back months against the 50K's 56.4%.
//
// Every combine as the 60% loop scores it: a 90-day clock (open at 90 days = not passed), live equity, 1 tick of
// slippage a side and $0.75 a side, the books' own day caps (they cap the stop at the platform's daily limit), the
// 50% consistency rule gating the pass. data/mnq_1m_beta.bin, to Oct 30 2026.
//
// Two kinds of made-up chart, for two different questions:
// - --boot: REAL DAYS IN A NEW ORDER. Each made-up combine is 90 calendar days of a fixed template calendar, filled with
//   the book's real trading days drawn in blocks of 5 consecutive days from one pool (2025, 2026 to Jul 14, the
//   held-back Jul 15 - Oct 30, or all of it). The day's trades are moved onto the template day unchanged and the
//   combine goes through replayWindow, the rules engine itself. This keeps the edge (the real days) and levels out
//   which day a combine happened to start on. It cannot add days that never happened: a pool of 77 days stays 77 days.
//   Checked: drawing the pool's own consecutive runs (no shuffle) gives the calendar rate.
// - --charts N: RANDOM-WALK CHARTS. lib_levels placeboBars flips every 1-minute bar's direction at random: the real
//   volatility, gaps, sessions and time of day, with no direction left to find. Each book runs on each chart exactly as
//   on the real one. The average over N charts is what the account's rules and the book's sizing pass with NO edge;
//   where the real chart sits among them is the edge.

// RESULT (2026-12-15): all three beat 2,000 random-walk charts over 2025 - Oct 2026: 25K donchian_1250 50.8% (2 charts
// as high; no-edge average 27.0%), 50K donchian_shipped 41.7% (2; 23.1%), 25K donchian_shipped 39.5% (32; 27.0%). The
// 25K rules give about 4 points free over the 50K's with no edge. One period alone is noise: a no-edge book's 5-95% range
// in a single period is about 5-50%. Real days reshuffled (5,000 combines a pool), all 2025 - Oct 2026: 47.0 / 38.3 / 37.2
// (25K 1250 / 25K shipped / 50K shipped); 2025 only, before donchian_1250 was tuned: 45.0 / 41.9 / 42.5; held back only:
// 38.5 / 36.6 / 43.0. The 50K's 56.4 against 43.6 on the held-back calendar was mostly which day a combine started.

import fs from "node:fs";
import { loadBars } from "../src/data.mjs";
import { replayWindow, OUTCOME } from "../src/challenge.mjs";
import { rangeRun, gridStarts } from "../src/grid.mjs";
import { mulberry32 } from "../src/dayeval.mjs";
import { placeboBars } from "./lib_levels.mjs";
import * as L from "../mcp/lab.mjs";

const args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const { bars } = loadBars("data/mnq_1m_beta.bin");
const DAY = 86400000, D = (s) => Date.parse(s + "T00:00:00Z"), LAST = bars.ts[bars.count - 1], CLOCK = 90;
const BOOKS = [["25K donchian_shipped", "donchian_shipped", "1250"], ["25K donchian_1250", "donchian_1250", "1250"], ["50K donchian_shipped", "donchian_shipped", "3000"]];
const PERIODS = [["2025 H1", "2025-01-01", "2025-07-01"], ["2025 H2", "2025-07-01", "2026-01-01"], ["2026 Q1", "2026-01-01", "2026-04-01"], ["2026 Apr-Jul14", "2026-04-01", "2026-07-15"], ["held back", "2026-07-15", "2026-10-01"], ["all", "2025-01-01", "2026-10-01"]];
const cfgs = [];
for (const [tag, s, ev] of BOOKS) cfgs.push({ tag, cfg: await L.resolveConfig({ strategy: s, eval: ev, exec: { slippageTicks: 1 }, rules: { evaluateOn: "intraday", windowDays: CLOCK } }) });

// the loop's calendar measure: a combine started on every day of the period; one cut short by the end of the bars and
// still open is unknown and left out
function calendar(trades, R, a, z) {
  let p = 0, n = 0;
  for (const s of gridStarts(bars, 1, D(a), D(z))) {
    if (s + DAY > LAST) continue;
    const days = Math.min(CLOCK, Math.floor((LAST - s) / DAY)), r = replayWindow(trades, s, { ...R, windowDays: days });
    if (r.outcome === OUTCOME.PASS) { p++; n++; } else if (r.outcome === OUTCOME.FAIL || days >= CLOCK) n++;
  }
  return n ? (100 * p) / n : NaN;
}
const pct = (v, q) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : "  -  ");

// the real chart
const real = {};
for (const { tag, cfg } of cfgs) { const tr = rangeRun(bars, cfg, D("2025-01-01"), LAST); real[tag] = { trades: tr, rates: PERIODS.map(([, a, z]) => calendar(tr, cfg.rules, a, z)) }; }

if (args.includes("--boot")) {
  const DRAWS = Number(arg("--draws", 5000)), BLOCK = 5;
  // trading days: every session in the bars (no-trade days included, as they happened)
  const tdays = []; for (let i = 0; i < bars.count; i++) if (!tdays.length || bars.tday[i] !== tdays[tdays.length - 1]) tdays.push(bars.tday[i]);
  const POOLS = [["2025", "2025-01-01", "2026-01-01"], ["2026 to Jul 14", "2026-01-01", "2026-07-15"], ["held back Jul 15-Oct 30", "2026-07-15", "2026-10-31"], ["all 2025-Oct 2026", "2025-01-01", "2026-10-31"]];
  // the template: 90 calendar days of real sessions from Mon Jan 6 2025 (its weekends and holidays; 62 sessions)
  const s0 = D("2025-01-06") - DAY, tmpl = tdays.filter((d) => d * DAY >= s0 && d * DAY < s0 + (CLOCK + 2) * DAY);
  const out = { draws: DRAWS, block: BLOCK, template: tmpl.length, books: {} };
  console.log(`REAL DAYS IN A NEW ORDER: ${DRAWS} made-up 90-day combines per pool, blocks of ${BLOCK} days, template ${tmpl.length} sessions\n`);
  for (const { tag, cfg } of cfgs) {
    const byDay = new Map(); for (const t of real[tag].trades) { if (!byDay.has(t.tday)) byDay.set(t.tday, []); byDay.get(t.tday).push(t); }
    const one = (src) => { const list = []; src.forEach((d, j) => { const sh = (tmpl[j] - d) * DAY; for (const t of byDay.get(d) || []) list.push({ ...t, entryTime: t.entryTime + sh, exitTime: t.exitTime + sh, tday: tmpl[j] }); }); return replayWindow(list, s0, cfg.rules).outcome; };
    out.books[tag] = {};
    console.log(tag);
    for (const [pname, a, z] of POOLS) {
      const P = tdays.filter((d) => d * DAY >= D(a) && d * DAY < D(z));   // sessions dated in the pool's range
      const rnd = mulberry32(4242); let pass = 0, fail = 0;
      for (let k = 0; k < DRAWS; k++) {
        const src = []; while (src.length < tmpl.length) { const st = Math.floor(rnd() * P.length); for (let j = 0; j < BLOCK && src.length < tmpl.length; j++) src.push(P[(st + j) % P.length]); }
        const o = one(src); if (o === OUTCOME.PASS) pass++; else if (o === OUTCOME.FAIL) fail++;
      }
      // the check: the pool's own consecutive runs, unshuffled (only pools long enough for a whole template)
      let cp = 0, cn = 0; for (let st = 0; st + tmpl.length <= P.length; st++) { cn++; if (one(P.slice(st, st + tmpl.length)) === OUTCOME.PASS) cp++; }
      const r = { pool: pname, days: P.length, pass: (100 * pass) / DRAWS, fail: (100 * fail) / DRAWS, se: 100 * Math.sqrt((pass / DRAWS) * (1 - pass / DRAWS) / DRAWS), consecutive: cn ? (100 * cp) / cn : null };
      out.books[tag][pname] = r;
      console.log(`  ${pname.padEnd(24)} ${String(P.length).padStart(3)} days  pass ${f1(r.pass)}% (±${(1.96 * r.se).toFixed(1)} draw noise)  fail ${f1(r.fail)}%  open ${f1(100 - r.pass - r.fail)}%   unshuffled runs ${r.consecutive == null ? "-" : f1(r.consecutive) + "%"}`);
    }
    console.log(`  real calendar: ${PERIODS.map(([p], i) => `${p} ${f1(real[tag].rates[i])}`).join(" | ")}\n`);
  }
  fs.writeFileSync("research/stochastic_pass_boot.json", JSON.stringify(out, null, 1));
}

if (args.includes("--charts")) {
  const N = Number(arg("--charts", 2000)), t0 = Date.now(), rows = cfgs.map(() => []);
  const file = "research/stochastic_pass_charts.json";
  for (let seed = 1; seed <= N; seed++) {
    const pb = placeboBars(bars, 900000 + seed);
    cfgs.forEach(({ cfg }, b) => { const tr = rangeRun(pb, cfg, D("2025-01-01"), LAST); rows[b].push(PERIODS.map(([, a, z]) => calendar(tr, cfg.rules, a, z))); });
    if (seed % 100 === 0) { process.stderr.write(`  ${seed}/${N} charts, ${Math.round((Date.now() - t0) / 1000)}s\n`); fs.writeFileSync(file, JSON.stringify({ n: seed, periods: PERIODS.map((p) => p[0]), real: cfgs.map(({ tag }) => ({ tag, rates: real[tag].rates })), charts: rows }, null, 0)); }
  }
  fs.writeFileSync(file, JSON.stringify({ n: N, periods: PERIODS.map((p) => p[0]), real: cfgs.map(({ tag }) => ({ tag, rates: real[tag].rates })), charts: rows }, null, 0));
  console.log(`RANDOM-WALK CHARTS: ${N} charts (every 1-minute bar's direction flipped at random), each book run on each\n`);
  console.log(`${"".padEnd(22)}${PERIODS.map(([p]) => p.padStart(16)).join("")}`);
  cfgs.forEach(({ tag }, b) => {
    const col = (i) => rows[b].map((r) => r[i]).filter(Number.isFinite);
    console.log(`${tag.padEnd(22)}${PERIODS.map((_, i) => `${f1(real[tag].rates[i])} real`.padStart(16)).join("")}`);
    console.log(`${"  no-edge average".padEnd(22)}${PERIODS.map((_, i) => { const c = col(i); return `${f1(c.reduce((a, x) => a + x, 0) / c.length)}`.padStart(16); }).join("")}`);
    console.log(`${"  no-edge 5-95%".padEnd(22)}${PERIODS.map((_, i) => { const c = col(i); return `${f1(pct(c, 0.05))}-${f1(pct(c, 0.95))}`.padStart(16); }).join("")}`);
    console.log(`${"  charts >= real".padEnd(22)}${PERIODS.map((_, i) => { const c = col(i); return `${c.filter((x) => x >= real[tag].rates[i]).length}/${c.length}`.padStart(16); }).join("")}\n`);
  });
}
