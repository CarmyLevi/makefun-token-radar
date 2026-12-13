// Token Radar v6 entry for make.fun bounty token-radar-01 (Node 22, stdlib only).
//
// Reads the sealed snapshot (default /input/snapshot.json, or --input <file|dir>),
// fits the models in lib/model.ts on the snapshot's own data (a bagged
// Huber cubic size curve with sector and traded-chain peer offsets for
// launch value, a bagged peer-cohort ridge logistic regression for token
// odds, both validated on held-out slices and kept only where they beat
// the v5 estimators, 200 bootstrap refits for rank ranges; v6 keeps the
// v5 evidence-first presentation),
// ranks every candidate pre-token protocol by expected value, and writes
// to the output directory (default /output, or MAKEFUN_OUTPUT_DIR, or
// --output <dir>):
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
// Gate screenshot caps (RULES.txt, screenshots row): 3-4 PNG/JPEG images,
// each at most 512 KiB, long side at most 1440 px, short side at least
// 800 px. v3 shipped 1600x1000 captures and failed this row alone, so the
// entry now validates every screenshot locally and refuses to write a
// dossier the gate would reject.
const SHOT_MIN = 3;
const SHOT_LONG_MAX = 1440;
const SHOT_SHORT_MIN = 800;

/** Pixel size of a PNG (IHDR) or JPEG (first SOF marker); null when neither parses. */
function imageSize(buf: Buffer): { w: number; h: number } | null {
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length >= 24 && PNG_SIG.every((b, i) => buf[i] === b)) {
    // IHDR is the first chunk: width and height are big-endian u32 at 16/20.
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let at = 2;
    while (at + 4 <= buf.length) {
      if (buf[at] !== 0xff) return null;
      const marker = buf[at + 1]!;
      if (marker >= 0xc0 && marker <= 0xc3) {
        if (at + 9 > buf.length) return null;
        return { w: buf.readUInt16BE(at + 7), h: buf.readUInt16BE(at + 5) };
      }
      const segLen = buf.readUInt16BE(at + 2);
      if (segLen < 2) return null;
      at += 2 + segLen;
    }
  }
  return null;
}

/**
 * Validate one screenshot file against the gate caps. Returns a one-line
 * report ("1440x900, 123456 bytes") or exits with a clear refusal naming
 * the violated cap, so a bad capture fails locally instead of at the gate.
 */
function checkScreenshot(name: string, path: string): string {
  const bytes = statSync(path).size;
  if (bytes > SCREENSHOT_CAPS.max_bytes) {
    process.stderr.write(
      `token radar: screenshots/${name} is ${bytes} bytes: cap is ${SCREENSHOT_CAPS.max_bytes} (512 KiB)\n`,
    );
    process.exit(1);
  }
  const head = readFileSync(path).subarray(0, 65_536);
  const size = imageSize(head);
  if (size === null || size.w < 1 || size.h < 1) {
    process.stderr.write(`token radar: screenshots/${name}: not a whole PNG or JPEG (no readable dimensions)\n`);
    process.exit(1);
  }
  const long = Math.max(size.w, size.h);
  const short = Math.min(size.w, size.h);
  if (long > SHOT_LONG_MAX) {
    process.stderr.write(
      `token radar: screenshots/${name} is ${size.w}x${size.h}: long side ${long} exceeds cap ${SHOT_LONG_MAX}; re-capture at a ${SHOT_LONG_MAX}x900 viewport\n`,
    );
    process.exit(1);
  }
  if (short < SHOT_SHORT_MIN) {
    process.stderr.write(
      `token radar: screenshots/${name} is ${size.w}x${size.h}: short side ${short} is below minimum ${SHOT_SHORT_MIN}\n`,
    );
    process.exit(1);
  }
  return `${size.w}x${size.h}, ${bytes} bytes`;
}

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
// Validate the repository screenshots against the gate caps before copying:
// 3-4 images, each <= 512 KiB, long side <= 1440, short side >= 800.
const shotDir = join(here, 'screenshots');
const shotNames = existsSync(shotDir)
  ? readdirSync(shotDir)
      .sort()
      .filter((name) => !name.startsWith('.') && statSync(join(shotDir, name)).isFile())
  : [];
if (shotNames.length < SHOT_MIN || shotNames.length > SCREENSHOT_CAPS.max) {
  process.stderr.write(
    `token radar: screenshots/ holds ${shotNames.length} images: hand in ${SHOT_MIN}-${SCREENSHOT_CAPS.max} (board, detail, filtered)\n`,
  );
  process.exit(1);
}
const shotReport: string[] = [];
let shotTotalBytes = 0;
for (const name of shotNames) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: bad image name\n`);
    process.exit(1);
  }
  shotReport.push(`${name} ${checkScreenshot(name, join(shotDir, name))}`);
  shotTotalBytes += statSync(join(shotDir, name)).size;
}
const shots = copyFiles(shotDir, join(out, 'screenshots'));

const dossier = buildDossier(out, {
  text_max_bytes: TEXT_MAX_BYTES,
  screenshots: SCREENSHOT_CAPS,
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
});
writeFileSync(join(out, 'dossier.json'), dossier);
// Size discipline: the dossier is base64 images + capped source text, and
// ties break toward the smaller dossier — report the total and flag drift
// past the 900 KB working target (the gate cap is 1.5 MiB).
const DOSSIER_TARGET_BYTES = 900_000;
if (dossier.length > DOSSIER_TARGET_BYTES) {
  process.stderr.write(
    `token radar: dossier is ${dossier.length} bytes, past the ${DOSSIER_TARGET_BYTES}-byte working target (gate cap 1.5 MiB); consider leaner screenshots\n`,
  );
}

const card = radar.model_card;
const acc = card.accounting;
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows ranked\n` +
    `token radar: accounting ${acc.total} = ${acc.live} live + ${acc.excluded} excluded pre-token + ${acc.ranked} ranked\n` +
    `token radar: value model ${card.value.method}; size curve a=${card.value.a} b=${card.value.b} c=${card.value.c} d=${card.value.d} (n=${card.value.n_fit}), walk-forward median factor error x${card.value.wf.median_factor_error}, calibration x${card.value.wf.calibration_factor}\n` +
    `token radar: value hash split (fit ${card.value.hash_split.fit_n} / test ${card.value.hash_split.test_n}) median factor error x${card.value.hash_split.median_factor_error}, median ratio ${card.value.hash_split.median_ratio}; expanding-window WF x${card.value.wf_expanding.median_factor_error} over ${card.value.wf_expanding.test_n} rows; leave-one-out x${card.value.loo_factor_error}\n` +
    `token radar: farm verdicts FARM ${card.farm_summary.counts.FARM} / WATCH ${card.farm_summary.counts.WATCH} / WAIT ${card.farm_summary.counts.WAIT} / SKIP ${card.farm_summary.counts.SKIP} (cash cost $${card.farm_assumptions.cost_usd}, base capture 1/6000, hurdle $${card.farm_summary.hurdle_per_hour}/h, best base EV/hour $${card.farm_summary.best_per_hour})\n` +
    `token radar: odds holdout Brier hash ${card.odds.hash_split.brier} (AUC ${card.odds.hash_split.auc}) / time ${card.odds.time_split.brier} (AUC ${card.odds.time_split.auc}) / expanding WF ${card.odds.wf_expanding.brier} (AUC ${card.odds.wf_expanding.auc}, n=${card.odds.wf_expanding.holdout_n}) vs baselines ${card.odds.hash_split.baseline_brier} / ${card.odds.time_split.baseline_brier}\n` +
    `token radar: screenshots validated: ${shotReport.join('; ')} (total ${shotTotalBytes} bytes)\n` +
    `token radar: dossier.json ${dossier.length} bytes (target <= ${DOSSIER_TARGET_BYTES}, gate cap 1.5 MiB)\n` +
    `token radar: wrote board.json, data.js, dashboard (${dash.length} files), screenshots (${shots.length} images), dossier.json to ${out}\n`,
);
