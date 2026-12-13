// Token Radar v3 entry for make.fun bounty token-radar-01 (Node 22, stdlib only).
//
// Reads the sealed snapshot (default /input/snapshot.json, or --input <file|dir>),
// fits the v3 models in lib/model.ts on the snapshot's own data (a walk-forward
// validated size curve for launch value, a held-out validated logistic
// regression for token odds, 200 bootstrap refits for rank ranges), ranks
// every candidate pre-token protocol by expected value, and writes to the
// output directory (default /output, or MAKEFUN_OUTPUT_DIR, or --output <dir>):
//   board.json    the ranked board the gate checks
//   data.js       the same board for the dashboard page
//   dashboard/    copied from this repository (index.html, app.css, app.js)
//   screenshots/  copied from this repository (board, detail, filtered views)
//   dossier.json  buildDossier from vendor/makefun-board.ts, written last
//
// No network, no wall clock, no randomness: two runs write identical bytes.
// Local run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dash = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images: hand in 3 (board, detail, filtered)\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: bad image name\n`);
    process.exit(1);
  }
}

writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

const card = radar.model_card;
const acc = card.accounting;
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows ranked\n` +
    `token radar: accounting ${acc.total} = ${acc.live} live + ${acc.excluded} excluded pre-token + ${acc.ranked} ranked\n` +
    `token radar: value size curve a=${card.value.a} b=${card.value.b} (n=${card.value.n_fit}), walk-forward median factor error x${card.value.wf.median_factor_error}, calibration x${card.value.wf.calibration_factor}\n` +
    `token radar: value hash split (fit ${card.value.hash_split.fit_n} / test ${card.value.hash_split.test_n}) median factor error x${card.value.hash_split.median_factor_error}, median ratio ${card.value.hash_split.median_ratio}\n` +
    `token radar: farm verdicts FARM ${card.farm_summary.counts.FARM} / WATCH ${card.farm_summary.counts.WATCH} / WAIT ${card.farm_summary.counts.WAIT} / SKIP ${card.farm_summary.counts.SKIP} (cash cost $${card.farm_assumptions.cost_usd}, base capture 1/6000, hurdle $${card.farm_summary.hurdle_per_hour}/h, best base EV/hour $${card.farm_summary.best_per_hour})\n` +
    `token radar: odds holdout Brier hash ${card.odds.hash_split.brier} (AUC ${card.odds.hash_split.auc}) / time ${card.odds.time_split.brier} (AUC ${card.odds.time_split.auc}) vs baselines ${card.odds.hash_split.baseline_brier} / ${card.odds.time_split.baseline_brier}\n` +
    `token radar: wrote board.json, data.js, dashboard (${dash.length} files), screenshots (${shots.length} images), dossier.json to ${out}\n`,
);
