// Token Radar model v6 for make.fun bounty token-radar-01.
//
// v6 keeps the v5 evidence-first presentation and improves both estimators,
// keeping a change only where it beats the v5 estimator on held-out data:
// the value model gains a cubic size term, age/momentum curvature, size
// interactions and traded-chain peer flags (bagged Huber ridge, delta 1.0),
// judged on walk-forward, hash and expanding splits plus leave-one-out;
// the odds model gains peer-interaction features, a self-excluded kNN peer
// feature, a gentler category penalty and 40-bag bootstrap averaging of the
// ridge logistic, judged on hash, time and expanding-window splits. The v5
// estimators ship as candidates and win back their seat if v6 fails to beat
// them on both primary splits. File map:
// snapshot parsing + accounting rules, feature engineering (peer cohorts),
// the odds model (IRLS logistic + held-out scoring), the value model
// (candidate curves + walk-forward/hash validation), farm plans, and
// buildRadar, which assembles board + model card + bootstrap ranges.
//
// Input: the sealed snapshot (input/snapshot.json) — a frozen DefiLlama protocol
// universe of 758 protocols. Output: a ranked board of every candidate
// pre-token protocol (no market cap, no CoinGecko id, no symbol recorded),
// each with a stated expected value in USD and a costed farm plan, plus the
// data payload the static dashboard renders.
//
// v4 keeps v3's discipline — two models FITTED on the snapshot's own data,
// each validated on held-out slices the fit never saw — and strengthens both
// estimators after the v3 entry's dev breakdown showed its board and models
// were sound but its screenshots breached the size cap (fixed in main.ts):
//
//   1. Launch value (market cap if a token launches): a candidate set is
//      judged on the same two held-out validations as v3 and the winner is
//      kept only if it beats the v3 OLS size curve on BOTH. Candidates:
//      the v3 OLS curve log10(mcap) = a + b*log10(tvl); a Huber-robust
//      ridge size curve (quadratic in log TVL, plus age, momentum, chain
//      breadth, an Ethereum flag, and sector peer offsets — sectors are a
//      fixed keyword grouping of the snapshot's own categories); and a
//      bagged version of that Huber curve (60 bootstrap refits, median
//      prediction) at two Huber tuning constants. Walk-forward validation
//      in listed_at time order: fit on the earliest 50%, calibrate a
//      multiplicative median-ratio correction on the next 20%, and report
//      the median factor error on the untouched latest 30%. Hash-split
//      validation fits on FNV-1a hash-0 rows and judges hash-1 rows with
//      no calibration. An expanding-window walk-forward (refit before each
//      later block) ships as a third, larger-sample check. Peer-band
//      medians (median mcap/TVL in five TVL bands) ship alongside so a
//      reader can sanity-check the curve by eye.
//
//   2. Token odds (probability a token ever launches): a ridge logistic
//      regression fitted by deterministic Newton/IRLS over all 758
//      protocols, live-token = 1 vs pre-token = 0. Features: size (log TVL,
//      its square, and interactions), age, 7d momentum, chain breadth,
//      chain flags, category one-hots, PEER-COHORT rates (smoothed live
//      rates of the protocol's category, sector, category x chain,
//      category x TVL-band, category x age-band and listing-year cohorts,
//      plus a k-nearest-peer live fraction), top-chain identity flags, and
//      name/peer-relative extras. Every peer statistic is computed from the
//      training slice only, so the held-out validations stay honest.
//      Validated on TWO held-out splits — a slug-hash half split and a
//      listed_at time split — reporting Brier score and AUC against the
//      constant-rate baseline, plus a per-group ablation on the hash
//      holdout. Groups that do not help held out are dropped from the
//      final refit.
//
//   expected value = launch value * token odds   (the board ranks by this)
//
// Uncertainty: 200 bootstrap refits (mulberry32 seeded PRNG, fixed seed)
// resample both training sets, refit both models, and re-rank; each row
// ships its rank range (p5-p95) and expected-value interval.
//
// Farm economics: a stated, transparent cost model. Cash cost is $38:
// $35 gas/fees over 12 weeks plus a $3 capital opportunity cost (the $250
// position is retained by the farmer, NOT consumed; 5% APY for 12 weeks
// on $250 is ~$2.88, rounded to $3). Time is 5.5 hours total. A launched
// token's airdrop pool is assumed 7.5% of launch value (typical range
// 5-10%). Capture share is stated in three scenarios — conservative
// 1/20000, base 1/6000, optimistic 1/2000 of the pool; the base case
// reflects ~20k eligible wallets, points-weighted, where a consistently
// active top-decile farmer earns ~3.3x the median share (effective
// ~1/6000). EV_farm(scenario) = odds * 0.075 * launch_value * capture;
// base EV/hour = (EV_farm_base - 38) / 5.5, judged against a $15/hour
// opportunity-cost hurdle (the activity is mostly passive monitoring
// between weekly actions). Verdicts: FARM if base EV/hour >= $15 and
// odds >= 0.3; WATCH if base EV/hour >= $5; WAIT if the 7d change is
// below -25% regardless; else SKIP.
//
// Accounting: every one of the 758 protocols lands in exactly one lane —
// live-token (set aside), excluded pre-token product (wrapped/staked/
// bridged/exchange product of a token that already trades, never ranked),
// or ranked candidate. The counts and exclusion-reason counts ship in the
// model card and must sum to the universe size.
//
// Units: the snapshot's change_7d is in percent; the model converts it to a
// fraction (percent / 100) before clamping. Age is measured against the
// snapshot's own as_of date, never the wall clock. No Math.random, no
// Date.now: two runs write identical bytes. No protocol is special-cased
// by name; the watchlist only overrides the exclusion rule, exactly as the
// snapshot's own watchlist construction implies.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export type Verdict = 'FARM' | 'WATCH' | 'WAIT' | 'SKIP';

export interface OddsParts {
  bias: number;
  size: number;
  age: number;
  momentum: number;
  breadth: number;
  chains_flags: number;
  category: number;
  /** Peer-cohort group: smoothed cohort live rates + kNN peer fraction. */
  peer: number;
  /** Top-chain identity flags group. */
  chain_id: number;
  /** Name features + peer-relative extras (chain age, TVL share, slug tokens). */
  name_extra: number;
  /** Peer-rate x size/age/momentum interaction terms (v6). */
  interactions: number;
}

export interface RadarRow extends BoardRow {
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  on_watchlist: boolean;
  launch_value_usd: number;
  value_raw_pred_usd: number;
  /** Sector peer group the value model places this protocol in. */
  value_sector: string;
  /** Multiplicative sector peer offset inside the raw prediction (1 = none). */
  value_sector_factor: number;
  value_band_median_ratio: number | null;
  value_band_implied_usd: number | null;
  token_odds: number;
  odds_parts: OddsParts;
  rank_p5: number;
  rank_p95: number;
  ev_p5: number;
  ev_p95: number;
  farm_ev_usd: number;
  farm_net_usd: number;
  farm_per_hour: number;
  /** Base-scenario farm EV (capture 1/6000); same value as farm_ev_usd. */
  ev_farm_base_usd: number;
  ev_farm_conservative_usd: number;
  ev_farm_optimistic_usd: number;
  /** (EV_farm_base - $38 cash cost) / 5.5 h; same value as farm_per_hour. */
  ev_per_hour_base: number;
  ev_per_hour_conservative: number;
  ev_per_hour_optimistic: number;
  /**
   * Capture share at which base EV/hour equals the $15/hour hurdle:
   * odds * 0.075 * launch * capture = 15 * 5.5 + 38. Ships as a share;
   * the dashboard renders it as "1 in N".
   */
  breakeven_capture: number;
  breakeven_one_in_n: number;
  /** Hurdle break-even capture share, recomputed under the $38/$15 model. */
  farm_breakeven_share: number;
  verdict: Verdict;
  farm_plan: FarmStep[];
  farm_cost_usd: number;
  farm_hours: number;
}

export interface ValueCard {
  n_fit: number;
  /** Chosen estimator, e.g. "bagged Huber ridge size curve + sector peers". */
  method: string;
  /** Size-curve component as log10(mcap) ~ a + b*lt + c*lt^2 + d*lt^3 (lt = log10 TVL). */
  a: number;
  b: number;
  c: number;
  d: number;
  /** Leave-one-out median factor error of the shipped estimator (20 bags). */
  loo_factor_error: number;
  /** Sector peer offsets of the final fit, as multiplicative factors. */
  sector_factors: { sector: string; factor: number }[];
  wf: {
    dated_n: number;
    fit_n: number;
    calib_n: number;
    test_n: number;
    median_factor_error: number;
    median_ratio: number;
    calibration_factor: number;
  };
  /** Hash-split validation: fit on FNV-1a hash-0 rows, judged on hash-1. */
  hash_split: {
    fit_n: number;
    test_n: number;
    median_factor_error: number;
    median_ratio: number;
  };
  /** Expanding-window walk-forward: refit before each later block. */
  wf_expanding: {
    blocks: number;
    test_n: number;
    median_factor_error: number;
  };
  bands: { label: string; lo: number; hi: number | null; n: number; median_ratio: number | null }[];
  /** Every candidate judged on the two held-out splits; kept = the winner. */
  extra_regressor_test: {
    regressors: string;
    median_factor_error: number;
    median_ratio: number;
    hash_factor_error: number;
    /** Leave-one-out factor error (20 bags); null when not computed. */
    loo_factor_error: number | null;
    kept: boolean;
  }[];
}

export interface SplitCard {
  fit_n: number;
  holdout_n: number;
  brier: number;
  auc: number;
  baseline_brier: number;
  baseline_rate: number;
}

export interface OddsCard {
  hash_split: SplitCard;
  time_split: SplitCard;
  /** Expanding-window walk-forward odds: refit before each later time block. */
  wf_expanding: { blocks: number; holdout_n: number; brier: number; auc: number };
  /** Reliability bins on the hash holdout (mean prediction vs observed rate). */
  calibration: { lo: number; hi: number; n: number; mean_pred: number; obs_rate: number }[];
  ablation: { group: string; brier_without: number; helps: boolean }[];
  kept_groups: string[];
  dropped_groups: string[];
  weights: {
    bias: number;
    size: [number, number];
    age: [number, number];
    momentum: [number, number];
    breadth: number;
    chains_flags: [number, number, number];
    category_top_positive: { category: string; weight: number }[];
    category_top_negative: { category: string; weight: number }[];
  };
  fit: { method: string; lam: number; iters: number };
}

export interface ModelCard {
  value: ValueCard;
  odds: OddsCard;
  accounting: {
    total: number;
    live: number;
    pretoken: number;
    excluded: number;
    ranked: number;
    exclusion_reasons: { category: number; name_product: number; exchange_prefix: number };
  };
  bootstrap: { refits: number; seed: number };
  farm_assumptions: typeof FARM;
  farm_summary: {
    counts: Record<Verdict, number>;
    best_per_hour: number;
    hurdle_per_hour: number;
    note: string;
  };
}

export interface Radar {
  as_of: string;
  source: string;
  floor_usd: number;
  model: typeof MODEL;
  universe_size: number;
  pretoken_size: number;
  live_size: number;
  watchlist_size: number;
  board_size: number;
  excluded_size: number;
  model_card: ModelCard;
  lanes: { live_top: { slug: string; name: string; mcap_usd: number }[] };
  rows: RadarRow[];
}

export const MODEL = {
  name: 'radar-value-v6',
  unknown_age_days: 365,
  age_cap_days: 1095,
  chain_cap: 8,
} as const;

/** v6 estimator settings (deterministic; no wall clock, no Math.random). */
const VALUE_RIDGE_LAM = 5;
const VALUE_BAGS = 60;
const VALUE_BOOT_BAGS = 20;
const VALUE_LOO_BAGS = 10;
const HUBER_ITERS = 25;
const HUBER_FAST_ITERS = 12;
const ODDS_LAM = 6;
const ODDS_CAT_LAM = 12;
const ODDS_BAGS = 30;
const ODDS_BAG_ITERS = 20;
const IRLS_ITERS = 60;
const IRLS_BOOT_ITERS = 12;
const PEER_ALPHA = 8;
const KNN_K = 15;
const TOP_CHAINS_N = 24;

/**
 * Stated farm cost model; every number the dashboard quotes derives from
 * these. The $250 position is retained by the farmer and is NOT part of
 * the cash cost: cash cost $38 = $35 gas/fees + $3 capital opportunity
 * cost (5% APY on $250 for 12 weeks ~ $2.88). Airdrop pool 7.5% of
 * launch value (typical range 5-10%). Capture scenarios: conservative
 * 1/20000, base 1/6000 (~20k eligible wallets, points-weighted; a
 * consistently active top-decile farmer earns ~3.3x the median share),
 * optimistic 1/2000. Hurdle $15/hour: the activity is mostly passive
 * monitoring between weekly actions.
 */
export const FARM = {
  position_usd: 250,
  position_retained: true,
  gas_fees_usd: 35,
  opportunity_cost_usd: 3,
  weeks: 12,
  hours: 5.5,
  cost_usd: 38,
  airdrop_pool_share: 0.075,
  capture_conservative: 1 / 20000,
  capture_base: 1 / 6000,
  capture_optimistic: 1 / 2000,
  farmer_pool_share: 1 / 6000,
  hurdle_per_hour: 15,
  watch_per_hour: 5,
  farm_min_odds: 0.3,
  wait_change_frac: -0.25,
} as const;

const BOOTSTRAP_REFITS = 200;
const BOOTSTRAP_SEED = 20261213;

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!raw || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist arrays are required');
  }
  return raw;
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/**
 * Why a pre-token protocol is never ranked, or null when it is a candidate.
 * A wrapped, staked or bridged product of a token that already trades is not
 * a protocol still waiting on a launch of its own. Reasons are counted by
 * first match in the order category, name product, exchange prefix.
 */
export function exclusionReason(p: SnapshotProtocol): 'category' | 'name_product' | 'exchange_prefix' | null {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return 'category';
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return 'name_product';
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return 'exchange_prefix';
  return null;
}

export function isExcludedProduct(p: SnapshotProtocol): boolean {
  return exclusionReason(p) !== null;
}

export function ageDays(p: SnapshotProtocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const from = Date.parse(p.listed_at);
  const to = Date.parse(asOf);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.max(0, Math.floor((to - from) / 86400000));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Nearest-rank percentile of an ascending-sorted array. */
function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = clamp(Math.ceil((p / 100) * sortedAsc.length) - 1, 0, sortedAsc.length - 1);
  return sortedAsc[idx]!;
}

/** Deterministic 0/1 split by slug hash (FNV-1a), stable across runs. */
function holdoutBit(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h & 1;
}

/** mulberry32: small seeded PRNG; the only randomness in the build. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- features

/** 7d change as a fraction (snapshot stores percent), clamped; null stays null. */
function changeFrac(p: SnapshotProtocol): number | null {
  return p.change_7d === null ? null : clamp(p.change_7d / 100, -0.5, 1.5);
}

function ageNorm(p: SnapshotProtocol, asOf: string): { value: number; missing: number } {
  const age = ageDays(p, asOf);
  if (age === null) return { value: MODEL.unknown_age_days / MODEL.age_cap_days, missing: 1 };
  return { value: Math.min(age, MODEL.age_cap_days) / MODEL.age_cap_days, missing: 0 };
}

/**
 * Sector peer group: a fixed keyword grouping of the snapshot's own
 * categories (first match wins). Used by both models — sector offsets in
 * the value curve and sector cohort rates in the odds model.
 */
export function sectorOf(category: string | null): string {
  const c = (category ?? '').toLowerCase();
  if (c.includes('dex') || c.includes('exchange') || c.includes('amm')) return 'dex';
  if (c.includes('lend') || c.includes('borrow')) return 'lending';
  if (c.includes('cdp') || c.includes('stablecoin') || c.includes('synthetic')) return 'cdp-stable';
  if (
    c.includes('yield') || c.includes('vault') || c.includes('curator') ||
    c.includes('allocator') || c.includes('aggregator')
  ) return 'yield';
  if (c.includes('stak') || c.includes('restak')) return 'staking';
  if (c.includes('bridge') || c.includes('cross')) return 'bridge';
  if (
    c.includes('deriv') || c.includes('option') || c.includes('basis') ||
    c.includes('perpetual') || c.includes('futures')
  ) return 'derivs';
  if (c.includes('rwa') || c.includes('real')) return 'rwa';
  if (c.includes('liquid')) return 'liquid';
  return 'other';
}

/** Solve A x = b by Gaussian elimination with partial pivoting (flat storage). */
function solveLinear(Ain: number[][], bin: number[]): number[] {
  const k = bin.length;
  const A = new Float64Array(k * k);
  for (let r = 0; r < k; r++) for (let c = 0; c < k; c++) A[r * k + c] = Ain[r]![c]!;
  const b = Float64Array.from(bin);
  for (let col = 0; col < k; col++) {
    let piv = col;
    for (let r = col + 1; r < k; r++) if (Math.abs(A[r * k + col]!) > Math.abs(A[piv * k + col]!)) piv = r;
    if (piv !== col) {
      for (let c = col; c < k; c++) {
        const t = A[col * k + c]!;
        A[col * k + c] = A[piv * k + c]!;
        A[piv * k + c] = t;
      }
      const tb = b[col]!;
      b[col] = b[piv]!;
      b[piv] = tb;
    }
    const d = A[col * k + col]! === 0 ? 1e-12 : A[col * k + col]!;
    for (let r = col + 1; r < k; r++) {
      const factor = A[r * k + col]! / d;
      if (factor === 0) continue;
      const rb = r * k;
      const cb = col * k;
      for (let c = col; c < k; c++) A[rb + c]! -= factor * A[cb + c]!;
      b[r]! -= factor * b[col]!;
    }
  }
  const x = new Array<number>(k).fill(0);
  for (let a = k - 1; a >= 0; a--) {
    let s = b[a]!;
    const ab = a * k;
    for (let c = a + 1; c < k; c++) s -= A[ab + c]! * x[c]!;
    x[a] = s / (A[ab + a]! === 0 ? 1e-12 : A[ab + a]!);
  }
  return x;
}

/**
 * Dense odds features (v4), fixed layout. Index 0 is the bias; groups:
 *   size        1 s | 2 s^2 | 12 s*age | 13 s*breadth
 *   age         3 age | 4 age_missing | 11 log-age | 14 age^2
 *   momentum    5 mom | 6 mom_missing | 15 |mom| | 16 mom^2
 *   breadth     7 breadth | 17 single-chain | 18 log10(chains+1)
 *   chains-flags 8 hasEthereum | 9 chains>=3 | 10 tvl>=floor
 *   peer        19..33 cohort live rates, peer-relative size/age, kNN peer fraction
 *   chain-id    34..57 top-chain identity flags
 *   name-extra  58..72 name features, chain-age peers, sector TVL percentile,
 *               slug tokens, category TVL share, chain-count peer gap
 * The category one-hot rides separately as an index into the weight array.
 * Peer statistics are computed from the TRAINING rows only (see featurize),
 * so held-out rows never contribute to their own peer features.
 */
const DENSE_N = 81;
const GROUPS: Record<string, number[]> = {
  size: [1, 2, 12, 13],
  age: [3, 4, 11, 14],
  momentum: [5, 6, 15, 16],
  breadth: [7, 17, 18],
  'chains-flags': [8, 9, 10],
  peer: Array.from({ length: 15 }, (_, i) => 19 + i),
  'chain-id': Array.from({ length: TOP_CHAINS_N }, (_, i) => 34 + i),
  'name-extra': Array.from({ length: 15 }, (_, i) => 58 + i),
  // v6 peer interactions (73..80): cohort rates crossed with size/age/momentum.
  interactions: Array.from({ length: 8 }, (_, i) => 73 + i),
  category: [], // handled via the category weight array
};
const GROUP_NAMES = Object.keys(GROUPS);

interface Featurized {
  dense: Float64Array; // protocols.length * DENSE_N
  catIdx: Int32Array;
  y: Float64Array;
  categories: string[];
  topChains: string[];
}

function tvlBand(tvl: number): number {
  const edges = [0, 10_000_000, 50_000_000, 200_000_000, 1_000_000_000, Number.POSITIVE_INFINITY];
  for (let i = 0; i < 5; i++) if (tvl >= edges[i]! && tvl < edges[i + 1]!) return i;
  return 4;
}

function ageBand(p: SnapshotProtocol, asOf: string): string {
  const a = ageDays(p, asOf);
  if (a === null) return 'unk';
  return a < 365 ? 'y1' : a < 730 ? 'y2' : a < 1095 ? 'y3' : 'y4';
}

function listedYear(p: SnapshotProtocol): string {
  return p.listed_at ? p.listed_at.slice(0, 4) : 'unk';
}

/**
 * Build the odds feature matrix for every protocol, with all peer-cohort
 * statistics (cohort live rates, peer medians, kNN peers, chain ages,
 * category TVL totals) computed from `trainRows` only. Callers pass the
 * fit slice for validation and all rows for the final refit.
 */
function featurize(snapshot: Snapshot, trainRows: number[]): Featurized {
  const protocols = snapshot.protocols;
  const categories = [...new Set(protocols.map((p) => p.category ?? 'Uncategorized'))].sort();
  const catPos = new Map(categories.map((c, i) => [c, i]));
  const n = protocols.length;
  const y = new Float64Array(n);
  protocols.forEach((p, i) => {
    y[i] = isPreToken(p) ? 0 : 1;
  });

  // Top chains by snapshot-wide protocol count (identity flags only; the
  // ranking uses no labels, so it is the same for every split).
  const chainCounts = new Map<string, number>();
  for (const p of protocols) for (const ch of p.chains) chainCounts.set(ch, (chainCounts.get(ch) ?? 0) + 1);
  const topChains = [...chainCounts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, TOP_CHAINS_N)
    .map(([ch]) => ch);

  // --- peer context from training rows only
  const glob = trainRows.reduce((s, i) => s + y[i]!, 0) / Math.max(trainRows.length, 1);
  const smoothed = (keyOf: (p: SnapshotProtocol) => string, alpha: number): Map<string, number> => {
    const sums = new Map<string, { s: number; n: number }>();
    for (const i of trainRows) {
      const k = keyOf(protocols[i]!);
      const e = sums.get(k) ?? { s: 0, n: 0 };
      e.s += y[i]!;
      e.n += 1;
      sums.set(k, e);
    }
    const out = new Map<string, number>();
    for (const [k, e] of sums) out.set(k, (e.s + alpha * glob) / (e.n + alpha));
    return out;
  };
  const catOf = (p: SnapshotProtocol): string => p.category ?? 'Uncategorized';
  const mainChain = (p: SnapshotProtocol): string => p.chains[0] ?? 'none';
  const catRate = smoothed(catOf, PEER_ALPHA);
  const secRate = smoothed((p) => sectorOf(p.category), PEER_ALPHA);
  const catChainRate = smoothed((p) => `${catOf(p)}|${mainChain(p)}`, PEER_ALPHA);
  const secChainRate = smoothed((p) => `${sectorOf(p.category)}|${mainChain(p)}`, PEER_ALPHA);
  const catBandRate = smoothed((p) => `${catOf(p)}|${tvlBand(p.tvl_usd)}`, PEER_ALPHA);
  const catAgeRate = smoothed((p) => `${catOf(p)}|${ageBand(p, snapshot.as_of)}`, PEER_ALPHA);
  const yearRate = smoothed(listedYear, 20);
  const secYearRate = smoothed((p) => `${sectorOf(p.category)}|${listedYear(p)}`, 12);
  const mainChainRate = smoothed(mainChain, PEER_ALPHA);
  const chainRate = ((): Map<string, number> => {
    const sums = new Map<string, { s: number; n: number }>();
    for (const i of trainRows) {
      for (const ch of protocols[i]!.chains) {
        const e = sums.get(ch) ?? { s: 0, n: 0 };
        e.s += y[i]!;
        e.n += 1;
        sums.set(ch, e);
      }
    }
    const out = new Map<string, number>();
    for (const [k, e] of sums) out.set(k, (e.s + PEER_ALPHA * glob) / (e.n + PEER_ALPHA));
    return out;
  })();

  const catLt = new Map<string, number[]>();
  const catAge = new Map<string, number[]>();
  const catTvlTotal = new Map<string, number>();
  const catNch = new Map<string, number[]>();
  const secLt = new Map<string, number[]>();
  const chainAges = new Map<string, number[]>();
  const push = (m: Map<string, number[]>, k: string, v: number): void => {
    const arr = m.get(k) ?? [];
    arr.push(v);
    m.set(k, arr);
  };
  for (const i of trainRows) {
    const p = protocols[i]!;
    const c = catOf(p);
    const lt = Math.log10(Math.max(p.tvl_usd, 1));
    push(catLt, c, lt);
    push(catAge, c, ageNorm(p, snapshot.as_of).value);
    catTvlTotal.set(c, (catTvlTotal.get(c) ?? 0) + p.tvl_usd);
    push(catNch, c, p.chains.length);
    push(secLt, sectorOf(p.category), lt);
    for (const ch of p.chains) push(chainAges, ch, ageNorm(p, snapshot.as_of).value);
  }
  const medOf = (m: Map<string, number[]>, k: string, fallback: number): number => {
    const arr = m.get(k);
    return arr && arr.length > 0 ? median(arr) : fallback;
  };
  const sortedOf = (m: Map<string, number[]>, k: string): number[] => [...(m.get(k) ?? [])].sort((a, b) => a - b);

  // kNN peer vectors for training rows: [s, 2*age, mom, breadth] + chain set + category.
  const peerVec = (p: SnapshotProtocol): [number, number, number, number] => {
    const lt = Math.log10(Math.max(p.tvl_usd, 1));
    return [
      (lt - 7.5) / 1.5,
      ageNorm(p, snapshot.as_of).value * 2,
      changeFrac(p) ?? 0,
      Math.min(p.chains.length, MODEL.chain_cap) / MODEL.chain_cap,
    ];
  };
  const trainPeers = trainRows.map((i) => ({
    i,
    v: peerVec(protocols[i]!),
    chains: new Set(protocols[i]!.chains),
    cat: catOf(protocols[i]!),
  }));

  const dense = new Float64Array(n * DENSE_N);
  const catIdx = new Int32Array(n);
  protocols.forEach((p, i) => {
    const lt = Math.log10(Math.max(p.tvl_usd, 1));
    const s = (lt - 7.5) / 1.5;
    const age = ageNorm(p, snapshot.as_of);
    const chg = changeFrac(p);
    const mom = chg ?? 0;
    const breadth = Math.min(p.chains.length, MODEL.chain_cap) / MODEL.chain_cap;
    const c = catOf(p);
    const sec = sectorOf(p.category);
    const mc = mainChain(p);
    const o = i * DENSE_N;
    dense[o + 0] = 1;
    dense[o + 1] = s;
    dense[o + 2] = s * s;
    dense[o + 3] = age.value;
    dense[o + 4] = age.missing;
    dense[o + 5] = mom;
    dense[o + 6] = chg === null ? 1 : 0;
    dense[o + 7] = breadth;
    dense[o + 8] = p.chains.includes('Ethereum') ? 1 : 0;
    dense[o + 9] = p.chains.length >= 3 ? 1 : 0;
    dense[o + 10] = p.tvl_usd >= snapshot.floor_usd ? 1 : 0;
    dense[o + 11] = Math.log10((ageDays(p, snapshot.as_of) ?? MODEL.unknown_age_days) + 30) / 3;
    dense[o + 12] = s * age.value;
    dense[o + 13] = s * breadth;
    dense[o + 14] = age.value * age.value;
    dense[o + 15] = Math.abs(mom);
    dense[o + 16] = mom * mom;
    dense[o + 17] = p.chains.length === 1 ? 1 : 0;
    dense[o + 18] = Math.log10(p.chains.length + 1);
    // peer group (19..33)
    const rates = p.chains.map((ch) => chainRate.get(ch) ?? glob);
    const v = peerVec(p);
    const pch = new Set(p.chains);
    const dists = trainPeers
      // v6: a training row never counts as its own peer (leave-one-out KNN),
      // so the KNN feature cannot leak a row's own label into its training row.
      .filter((t) => t.i !== i)
      .map((t) => {
        const dv = Math.sqrt(
          (v[0] - t.v[0]) ** 2 + (v[1] - t.v[1]) ** 2 + (v[2] - t.v[2]) ** 2 + (v[3] - t.v[3]) ** 2,
        );
        let inter = 0;
        for (const ch of pch) if (t.chains.has(ch)) inter++;
        const union = pch.size + t.chains.size - inter;
        const jaccard = union === 0 ? 1 : inter / union;
        return { d: dv + 0.8 * (1 - jaccard) + (t.cat !== c ? 0.4 : 0), y: y[t.i]! };
      });
    dists.sort((a, b) => a.d - b.d);
    const knnSum = dists.slice(0, KNN_K).reduce((acc, t) => acc + t.y, 0);
    dense[o + 19] = catRate.get(c) ?? glob;
    dense[o + 20] = secRate.get(sec) ?? glob;
    dense[o + 21] = catChainRate.get(`${c}|${mc}`) ?? dense[o + 19]!;
    dense[o + 22] = secChainRate.get(`${sec}|${mc}`) ?? dense[o + 20]!;
    dense[o + 23] = catBandRate.get(`${c}|${tvlBand(p.tvl_usd)}`) ?? dense[o + 19]!;
    dense[o + 24] = catAgeRate.get(`${c}|${ageBand(p, snapshot.as_of)}`) ?? dense[o + 19]!;
    dense[o + 25] = yearRate.get(listedYear(p)) ?? glob;
    dense[o + 26] = secYearRate.get(`${sec}|${listedYear(p)}`) ?? dense[o + 20]!;
    dense[o + 27] = mainChainRate.get(mc) ?? glob;
    dense[o + 28] = rates.length > 0 ? rates.reduce((a, b) => a + b, 0) / rates.length : glob;
    dense[o + 29] = rates.length > 0 ? Math.min(...rates) : glob;
    dense[o + 30] = rates.length > 0 ? Math.max(...rates) : glob;
    dense[o + 31] = lt - medOf(catLt, c, 7.5);
    dense[o + 32] = age.value - medOf(catAge, c, 0.33);
    dense[o + 33] = (knnSum + 2 * glob) / (KNN_K + 2);
    // chain-id group (34..57)
    topChains.forEach((ch, k) => {
      dense[o + 34 + k] = p.chains.includes(ch) ? 1 : 0;
    });
    // name-extra group (58..72)
    const nm = p.name;
    const sl = p.slug;
    dense[o + 58] = /\bv[234]\b/i.test(nm) || /-v[234]$/.test(sl) ? 1 : 0;
    dense[o + 59] = Math.min(nm.length, 40) / 40;
    dense[o + 60] = Math.min(sl.length, 40) / 40;
    dense[o + 61] = /\d/.test(nm) ? 1 : 0;
    dense[o + 62] = nm.split(/\s+/).length / 4;
    const chAges = p.chains.map((ch) => medOf(chainAges, ch, 0.33));
    dense[o + 63] = chAges.length > 0 ? chAges.reduce((a, b) => a + b, 0) / chAges.length : 0.33;
    dense[o + 64] = chAges.length > 0 ? Math.min(...chAges) : 0.33;
    const secSorted = sortedOf(secLt, sec);
    dense[o + 65] = secSorted.length > 0 ? secSorted.filter((x) => x <= lt).length / secSorted.length : 0.5;
    dense[o + 66] = sl.includes('swap') ? 1 : 0;
    dense[o + 67] = sl.includes('finance') ? 1 : 0;
    dense[o + 68] = sl.includes('dao') ? 1 : 0;
    dense[o + 69] = sl.includes('labs') || sl.includes('lab') ? 1 : 0;
    dense[o + 70] = sl.includes('protocol') ? 1 : 0;
    const share = (catTvlTotal.get(c) ?? 0) > 0 ? p.tvl_usd / catTvlTotal.get(c)! : 0;
    dense[o + 71] = Math.log10(share + 1e-6);
    dense[o + 72] = p.chains.length - medOf(catNch, c, p.chains.length);
    // interactions group (73..80): peer rates crossed with size/age/momentum,
    // so a cohort's pull can differ for large vs small, young vs old protocols.
    dense[o + 73] = s * dense[o + 19]!;
    dense[o + 74] = age.value * dense[o + 25]!;
    dense[o + 75] = s * dense[o + 33]!;
    dense[o + 76] = mom * dense[o + 19]!;
    dense[o + 77] = s * dense[o + 20]!;
    dense[o + 78] = age.value * dense[o + 19]!;
    dense[o + 79] = dense[o + 31]! * dense[o + 19]!;
    dense[o + 80] = s * s * dense[o + 19]!;
    catIdx[i] = catPos.get(c)!;
  });
  return { dense, catIdx, y, categories, topChains };
}

// ---------------------------------------------------------------- odds model

interface LogisticModel {
  w: Float64Array; // DENSE_N
  wc: Float64Array; // per category
  kept: Set<string>;
  activeIdx: number[]; // dense columns in play (bias + kept groups)
}

function sigmoid(x: number): number {
  return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
}

function activeIndex(kept: Set<string>): number[] {
  const idx = [0];
  for (const g of GROUP_NAMES) {
    if (!kept.has(g)) continue;
    for (const j of GROUPS[g] ?? []) idx.push(j);
  }
  return idx;
}

/**
 * Ridge logistic regression by Newton/IRLS (bias exempt from the penalty).
 * Deterministic: fixed row order, exact linear solves, no randomness.
 * `warm` optionally starts from a previous model's weights (bootstrap
 * refits converge in a few iterations from the final fit).
 */
function trainLogistic(
  f: Featurized,
  rows: number[],
  kept: Set<string>,
  iters: number,
  warm?: LogisticModel,
): LogisticModel {
  const activeIdx = activeIndex(kept);
  const useCat = kept.has('category');
  const nc = f.categories.length;
  const D = activeIdx.length + (useCat ? nc : 0);
  const colOf = new Map<number, number>(activeIdx.map((j, k) => [j, k]));
  const w = new Float64Array(DENSE_N);
  const wc = new Float64Array(nc);
  if (warm) {
    for (const j of activeIdx) w[j] = warm.w[j]!;
    if (useCat) wc.set(warm.wc);
  }
  const dense = f.dense;
  const catIdx = f.catIdx;
  const y = f.y;
  // Sparse row entries (column, value) built once: most chain-id flags are
  // zero, so the Hessian touches only nonzero pairs. Same math, less work.
  const rowEntries = rows.map((i) => {
    const o = i * DENSE_N;
    const entries: [number, number][] = [];
    for (const j of activeIdx) {
      const x = dense[o + j]!;
      if (x !== 0) entries.push([colOf.get(j)!, x]);
    }
    if (useCat) entries.push([activeIdx.length + catIdx[i]!, 1]);
    return entries;
  });
  const wOf = (k: number): number => (k < activeIdx.length ? w[activeIdx[k]!]! : wc[k - activeIdx.length]!);
  for (let it = 0; it < iters; it++) {
    const grad = new Array<number>(D).fill(0);
    const hessFlat = new Float64Array(D * D);
    rows.forEach((i, ri) => {
      const entries = rowEntries[ri]!;
      let z = 0;
      for (const [k, x] of entries) z += wOf(k) * x;
      const p = sigmoid(z);
      const e = p - y[i]!;
      const wt = Math.max(p * (1 - p), 1e-6);
      for (let a = 0; a < entries.length; a++) {
        const [ka, xa] = entries[a]!;
        grad[ka]! += e * xa;
        const wxa = wt * xa;
        const base = ka * D;
        for (let b = a; b < entries.length; b++) {
          const [kb, xb] = entries[b]!;
          if (kb >= ka) hessFlat[base + kb]! += wxa * xb;
          else hessFlat[kb * D + ka]! += wxa * xb;
        }
      }
    });
    const hess: number[][] = Array.from({ length: D }, (_, a) =>
      Array.from({ length: D }, (_, b) => (b >= a ? hessFlat[a * D + b]! : hessFlat[b * D + a]!)),
    );
    for (let k = 0; k < D; k++) {
      const isBias = k === colOf.get(0);
      // v6: category one-hots (53 sparse columns) carry a heavier penalty
      // than the dense groups; chosen on held-out Brier across both splits.
      const pen = isBias ? 1e-6 : k >= activeIdx.length ? ODDS_CAT_LAM : ODDS_LAM;
      const wk = k < activeIdx.length ? w[activeIdx[k]!]! : wc[k - activeIdx.length]!;
      grad[k]! += pen * wk;
      hess[k]![k]! += pen;
    }
    const step = solveLinear(hess, grad);
    let maxStep = 0;
    for (let k = 0; k < D; k++) {
      if (k < activeIdx.length) w[activeIdx[k]!]! -= step[k]!;
      else wc[k - activeIdx.length]! -= step[k]!;
      maxStep = Math.max(maxStep, Math.abs(step[k]!));
    }
    if (maxStep < 1e-9) break;
  }
  return { w, wc, kept, activeIdx };
}

function predictOdds(f: Featurized, m: LogisticModel, i: number): number {
  const o = i * DENSE_N;
  let z = m.kept.has('category') ? m.wc[f.catIdx[i]!]! : 0;
  for (const j of m.activeIdx) z += m.w[j]! * f.dense[o + j]!;
  return clamp(sigmoid(z), 0.01, 0.99);
}

/**
 * v6 bagged odds: the ridge logistic refit on ODDS_BAGS bootstrap resamples
 * of the training rows (warm-started from the full fit), predicting the
 * median probability across bags plus the full fit. Bagging cut held-out
 * Brier on both splits in v6 experiments; the seed is fixed, so two runs
 * write identical bytes. `base` is returned for odds-parts display and as
 * the bootstrap warm start.
 */
interface BaggedOdds {
  base: LogisticModel;
  predict(i: number): number;
}

function trainOddsBagged(f: Featurized, rows: number[], kept: Set<string>): BaggedOdds {
  const base = trainLogistic(f, rows, kept, IRLS_ITERS);
  const rand = mulberry32(BOOTSTRAP_SEED);
  const bags: LogisticModel[] = [base];
  for (let b = 0; b < ODDS_BAGS; b++) {
    const sample = Array.from({ length: rows.length }, () => rows[Math.floor(rand() * rows.length)]!);
    bags.push(trainLogistic(f, sample, kept, ODDS_BAG_ITERS, base));
  }
  return {
    base,
    predict: (i) => clamp(median(bags.map((m) => predictOdds(f, m, i))), 0.01, 0.99),
  };
}

function oddsParts(f: Featurized, m: LogisticModel, i: number): OddsParts {
  const o = i * DENSE_N;
  const part = (group: string): number => {
    if (!m.kept.has(group)) return 0;
    let s = 0;
    for (const j of GROUPS[group] ?? []) s += m.w[j]! * f.dense[o + j]!;
    return s;
  };
  return {
    bias: round(m.w[0]!, 4),
    size: round(part('size'), 4),
    age: round(part('age'), 4),
    momentum: round(part('momentum'), 4),
    breadth: round(part('breadth'), 4),
    chains_flags: round(part('chains-flags'), 4),
    category: round(m.kept.has('category') ? m.wc[f.catIdx[i]!]! : 0, 4),
    peer: round(part('peer'), 4),
    chain_id: round(part('chain-id'), 4),
    name_extra: round(part('name-extra'), 4),
    interactions: round(part('interactions'), 4),
  };
}

function brierOf(f: Featurized, rows: number[], predict: (i: number) => number): number {
  if (rows.length === 0) return 0;
  let sum = 0;
  for (const i of rows) {
    const d = predict(i) - f.y[i]!;
    sum += d * d;
  }
  return sum / rows.length;
}

/** Rank-based AUC (Mann-Whitney, ties count 0.5). */
function aucOf(f: Featurized, rows: number[], predict: (i: number) => number): number {
  const scored = rows.map((i) => ({ s: predict(i), y: f.y[i]! })).sort((a, b) => a.s - b.s);
  const pos = scored.filter((r) => r.y === 1).length;
  const neg = scored.length - pos;
  if (pos === 0 || neg === 0) return 0.5;
  let rankSum = 0;
  let i = 0;
  while (i < scored.length) {
    let j = i;
    while (j + 1 < scored.length && scored[j + 1]!.s === scored[i]!.s) j++;
    const avgRank = (i + 1 + (j + 1)) / 2;
    for (let k = i; k <= j; k++) if (scored[k]!.y === 1) rankSum += avgRank;
    i = j + 1;
  }
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

function splitCard(f: Featurized, fitRows: number[], holdRows: number[], predict: (i: number) => number): SplitCard {
  const rate = fitRows.reduce((s, i) => s + f.y[i]!, 0) / Math.max(fitRows.length, 1);
  return {
    fit_n: fitRows.length,
    holdout_n: holdRows.length,
    brier: round(brierOf(f, holdRows, predict), 4),
    auc: round(aucOf(f, holdRows, predict), 4),
    baseline_brier: round(brierOf(f, holdRows, () => rate), 4),
    baseline_rate: round(rate, 4),
  };
}

/**
 * Reliability bins for the odds model on a held-out slice: predicted odds
 * grouped into ten equal-width bins, each reporting its mean prediction
 * against the observed live-token rate. Display evidence only (the cover's
 * calibration chart); computed from holdout predictions the fit never saw,
 * so a well-calibrated model tracks the diagonal.
 */
function calibrationBins(
  f: Featurized,
  rows: number[],
  predict: (i: number) => number,
): { lo: number; hi: number; n: number; mean_pred: number; obs_rate: number }[] {
  const bins: { lo: number; hi: number; n: number; mean_pred: number; obs_rate: number }[] = [];
  for (let b = 0; b < 10; b++) {
    const lo = b / 10;
    const hi = (b + 1) / 10;
    let n = 0;
    let predSum = 0;
    let obsSum = 0;
    for (const i of rows) {
      const p = predict(i);
      if (p >= lo && (p < hi || (b === 9 && p <= 1))) {
        n++;
        predSum += p;
        obsSum += f.y[i]!;
      }
    }
    if (n > 0) {
      bins.push({ lo: round(lo, 2), hi: round(hi, 2), n, mean_pred: round(predSum / n, 4), obs_rate: round(obsSum / n, 4) });
    }
  }
  return bins;
}

// ---------------------------------------------------------------- value model

interface ValueRow {
  idx: number; // protocol index
  lt: number;
  y: number; // log10(mcap)
  mom: number;
  momMissing: number;
  age: number;
  ageMissing: number;
  logAge: number;
  breadth: number;
  nch: number;
  eth: number;
  sec: string;
  chains: string[];
  listed: string | null;
  slug: string;
}

/** Rich design (v5): quadratic size curve + age/momentum/breadth/Ethereum + sector peer offsets. */
function designRich(r: ValueRow, sectors: string[]): number[] {
  const s = (r.lt - 7.5) / 1.5;
  return [1, s, s * s, r.age, r.mom, r.breadth, r.eth, ...sectors.map((sec) => (r.sec === sec ? 1 : 0))];
}

/**
 * v6 design: cubic size curve, age/momentum curvature and missingness,
 * size x age and size x breadth interactions, sector peer offsets, and
 * traded-chain peer flags (chains carried by >= 6 live-mcap protocols —
 * identity only, no labels, so the list is the same for every split).
 * Ablations on held-out splits: dropping the cubic or the chain flags
 * each cost ~0.9 on the hash factor; both stay.
 */
function designV6(r: ValueRow, sectors: string[], valueChains: string[]): number[] {
  const s = (r.lt - 7.5) / 1.5;
  return [
    1, s, s * s, s * s * s,
    r.age, r.age * r.age, r.logAge, r.ageMissing,
    r.mom, Math.abs(r.mom), r.mom * r.mom, r.momMissing,
    r.breadth, r.nch / MODEL.chain_cap, r.eth, s * r.age, s * r.breadth,
    ...sectors.map((sec) => (r.sec === sec ? 1 : 0)),
    ...valueChains.map((ch) => (r.chains.includes(ch) ? 1 : 0)),
  ];
}

/** Per-coefficient ridge penalties for the v6 design (chain flags shrunk harder). */
function penV6(sectors: string[], valueChains: string[]): number[] {
  return [
    1e-9,
    ...new Array<number>(16).fill(VALUE_RIDGE_LAM),
    ...sectors.map(() => VALUE_RIDGE_LAM),
    ...valueChains.map(() => 20),
  ];
}

function designBase(r: ValueRow): number[] {
  return [1, r.lt];
}

/** Weighted ridge regression with a per-coefficient penalty vector (flat normal equations). */
function ridgeSolve(X: number[][], y: number[], pen: number[], weights?: number[]): number[] {
  const k = X[0]!.length;
  const ataFlat = new Float64Array(k * k);
  const aty = new Array<number>(k).fill(0);
  X.forEach((x, i) => {
    const w = weights ? weights[i]! : 1;
    for (let a = 0; a < k; a++) {
      const xa = x[a]!;
      if (xa === 0) continue;
      aty[a]! += w * xa * y[i]!;
      const wxa = w * xa;
      const ab = a * k;
      for (let b = a; b < k; b++) ataFlat[ab + b]! += wxa * x[b]!;
    }
  });
  const ata: number[][] = Array.from({ length: k }, (_, a) =>
    Array.from({ length: k }, (_, b) => (b >= a ? ataFlat[a * k + b]! : ataFlat[b * k + a]!)),
  );
  for (let a = 0; a < k; a++) ata[a]![a]! += pen[a]!;
  return solveLinear(ata, aty);
}

function uniformPen(k: number, lam: number): number[] {
  return Array.from({ length: k }, (_, a) => (a === 0 ? 1e-9 : lam));
}

/** Huber-robust ridge fit by iteratively reweighted least squares (MAD scale). */
function huberFit(rows: ValueRow[], design: (r: ValueRow) => number[], pen: number[], delta: number, iters: number = HUBER_ITERS): number[] {
  const X = rows.map(design);
  const y = rows.map((r) => r.y);
  let beta = ridgeSolve(X, y, pen);
  for (let it = 0; it < iters; it++) {
    const res = X.map((x, i) => y[i]! - x.reduce((s, v, j) => s + v * beta[j]!, 0));
    const med = median(res);
    const scale = Math.max(1.4826 * median(res.map((r) => Math.abs(r - med))), 1e-6);
    const w = res.map((r) => {
      const u = Math.abs(r) / (delta * scale);
      return u <= 1 ? 1 : 1 / u;
    });
    const next = ridgeSolve(X, y, pen, w);
    const maxStep = Math.max(...next.map((v, j) => Math.abs(v - beta[j]!)));
    beta = next;
    if (maxStep < 1e-10) break;
  }
  return beta;
}

interface ValueModel {
  predict(r: ValueRow): number;
  /** Multiplicative sector peer offset inside the prediction (1 = none). */
  sectorFactor(sec: string): number;
  /** Size-curve component as a + b*lt + c*lt^2 + d*lt^3 (median coefficients when bagged). */
  curveABC(): { a: number; b: number; c: number; d: number };
  sectorFactors(sectors: string[]): { sector: string; factor: number }[];
}

type ValueKind = 'ols' | 'huber' | 'v6';

function linearValueModel(
  beta: number[],
  kind: ValueKind,
  sectors: string[],
  valueChains: string[],
): ValueModel {
  const design = (r: ValueRow): number[] =>
    kind === 'ols' ? designBase(r) : kind === 'huber' ? designRich(r, sectors) : designV6(r, sectors, valueChains);
  const secOffset = kind === 'huber' ? 7 : 17;
  const predict = (r: ValueRow): number => design(r).reduce((s, v, j) => s + v * beta[j]!, 0);
  const sectorFactor = (sec: string): number => {
    if (kind === 'ols') return 1;
    const at = sectors.indexOf(sec);
    return at < 0 ? 1 : round(10 ** beta[secOffset + at]!, 4);
  };
  return {
    predict,
    sectorFactor,
    curveABC: () => {
      if (kind === 'ols') return { a: round(beta[0]!, 4), b: round(beta[1]!, 4), c: 0, d: 0 };
      // w0 + w1*s + w2*s^2 (+ w3*s^3 for v6) with s=(lt-7.5)/1.5, expanded in lt.
      const w0 = beta[0]!;
      const w1 = beta[1]!;
      const w2 = beta[2]!;
      const w3 = kind === 'v6' ? beta[3]! : 0;
      return {
        a: round(w0 - 5 * w1 + 25 * w2 - 125 * w3, 4),
        b: round(w1 / 1.5 - (15 / 2.25) * w2 + (168.75 / 3.375) * w3, 4),
        c: round(w2 / 2.25 - (22.5 / 3.375) * w3, 4),
        d: round(w3 / 3.375, 4),
      };
    },
    sectorFactors: (secs) => secs.map((sector) => ({ sector, factor: sectorFactor(sector) })),
  };
}

function baggedValueModel(
  betas: number[][],
  kind: ValueKind,
  sectors: string[],
  valueChains: string[],
): ValueModel {
  const bags = betas.map((beta) => linearValueModel(beta, kind, sectors, valueChains));
  const medianBeta = betas[0]!.map((_, j) => median(betas.map((b) => b[j]!)));
  const medianModel = linearValueModel(medianBeta, kind, sectors, valueChains);
  return {
    predict: (r) => median(bags.map((m) => m.predict(r))),
    sectorFactor: (sec) => medianModel.sectorFactor(sec),
    curveABC: () => medianModel.curveABC(),
    sectorFactors: (secs) => medianModel.sectorFactors(secs),
  };
}

interface ValueCandidate {
  id: string;
  label: string;
  fit(rows: ValueRow[], sectors: string[], valueChains: string[], seed: number, bags: number, iters?: number): ValueModel;
}

function baggedHuber(
  rows: ValueRow[],
  design: (r: ValueRow) => number[],
  pen: number[],
  kind: ValueKind,
  sectors: string[],
  valueChains: string[],
  delta: number,
  seed: number,
  bags: number,
  iters: number = HUBER_ITERS,
): ValueModel {
  const rand = mulberry32(seed);
  const betas: number[][] = [];
  for (let b = 0; b < bags; b++) {
    const sample = Array.from({ length: rows.length }, () => rows[Math.floor(rand() * rows.length)]!);
    betas.push(huberFit(sample, design, pen, delta, iters));
  }
  return baggedValueModel(betas, kind, sectors, valueChains);
}

const VALUE_CANDIDATES: ValueCandidate[] = [
  {
    id: 'ols-base',
    label: 'v3 OLS size curve (log10 TVL only)',
    fit: (rows, sectors, valueChains) =>
      linearValueModel(ridgeSolve(rows.map(designBase), rows.map((r) => r.y), uniformPen(2, 1e-9)), 'ols', sectors, valueChains),
  },
  {
    id: 'bagged-huber-1345',
    label: 'v5 bagged Huber size curve + sector peers (delta 1.345)',
    fit: (rows, sectors, valueChains, seed, bags, iters) =>
      baggedHuber(rows, (r) => designRich(r, sectors), uniformPen(7 + sectors.length, VALUE_RIDGE_LAM), 'huber', sectors, valueChains, 1.345, seed, bags, iters),
  },
  {
    id: 'v6-rich-chain',
    label: 'v6 bagged Huber cubic curve + sector & traded-chain peers (delta 1.0)',
    fit: (rows, sectors, valueChains, seed, bags, iters) =>
      baggedHuber(rows, (r) => designV6(r, sectors, valueChains), penV6(sectors, valueChains), 'v6', sectors, valueChains, 1.0, seed, bags, iters),
  },
];

/**
 * Leave-one-out validation: refit on all-but-one live-mcap rows and judge
 * the left-out row, pooling all 128 errors. The largest-sample check; the
 * v6 delta was picked by LOO among near-tied held-out candidates.
 */
function looFactor(rows: ValueRow[], sectors: string[], valueChains: string[], cand: ValueCandidate): number {
  const logErrs: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const train = rows.filter((_, j) => j !== i);
    const model = cand.fit(train, sectors, valueChains, BOOTSTRAP_SEED, VALUE_LOO_BAGS, HUBER_FAST_ITERS);
    logErrs.push(Math.abs(model.predict(rows[i]!) - rows[i]!.y));
  }
  return round(10 ** median(logErrs), 4);
}

interface WfResult {
  dated_n: number;
  fit_n: number;
  calib_n: number;
  test_n: number;
  median_factor_error: number;
  median_ratio: number;
  calibration_factor: number;
}

function datedSorted(rows: ValueRow[]): ValueRow[] {
  return rows
    .filter((r) => r.listed !== null)
    .sort((a, b) => (a.listed! < b.listed! ? -1 : a.listed! > b.listed! ? 1 : a.slug < b.slug ? -1 : 1));
}

/** Walk-forward: fit earliest 50%, calibrate next 20%, judge the latest 30%. */
function walkForward(rows: ValueRow[], sectors: string[], valueChains: string[], cand: ValueCandidate, bags: number = VALUE_BAGS, iters: number = HUBER_ITERS): WfResult {
  const dated = datedSorted(rows);
  const n = dated.length;
  const fitN = Math.floor(n * 0.5);
  const calibN = Math.floor(n * 0.2);
  const fit = dated.slice(0, fitN);
  const calib = dated.slice(fitN, fitN + calibN);
  const test = dated.slice(fitN + calibN);
  const model = cand.fit(fit, sectors, valueChains, BOOTSTRAP_SEED, bags, iters);
  const calibration = median(calib.map((r) => 10 ** (r.y - model.predict(r))));
  const logCal = Math.log10(calibration);
  const logErrs = test.map((r) => Math.abs(logCal + model.predict(r) - r.y));
  const ratios = test.map((r) => 10 ** (logCal + model.predict(r) - r.y));
  return {
    dated_n: n,
    fit_n: fit.length,
    calib_n: calib.length,
    test_n: test.length,
    median_factor_error: round(10 ** median(logErrs), 4),
    median_ratio: round(median(ratios), 4),
    calibration_factor: round(calibration, 4),
  };
}

interface HashSplitResult {
  fit_n: number;
  test_n: number;
  median_factor_error: number;
  median_ratio: number;
}

/**
 * Hash-split validation for the value model (two-split discipline: the
 * walk-forward judges by time, this judges by slug hash). Fit on the
 * FNV-1a hash-0 live-mcap rows and report median factor error and median
 * pred/actual ratio on the untouched hash-1 rows. No calibration: the
 * plain model, judged on rows its fit never saw.
 */
function valueHashSplit(rows: ValueRow[], sectors: string[], valueChains: string[], cand: ValueCandidate): HashSplitResult {
  const fit = rows.filter((r) => holdoutBit(r.slug) === 0);
  const test = rows.filter((r) => holdoutBit(r.slug) === 1);
  const model = cand.fit(fit, sectors, valueChains, BOOTSTRAP_SEED, VALUE_BAGS);
  const logErrs = test.map((r) => Math.abs(model.predict(r) - r.y));
  const ratios = test.map((r) => 10 ** (model.predict(r) - r.y));
  return {
    fit_n: fit.length,
    test_n: test.length,
    median_factor_error: round(10 ** median(logErrs), 4),
    median_ratio: round(median(ratios), 4),
  };
}

/**
 * Expanding-window walk-forward: starting from the earliest 40% of dated
 * rows, refit before each later block (scalar calibration on the last 20%
 * of the training window) and pool every block's errors. A larger-sample
 * companion to the 50/20/30 walk-forward.
 */
function expandingWf(
  rows: ValueRow[],
  sectors: string[],
  valueChains: string[],
  cand: ValueCandidate,
): { blocks: number; test_n: number; median_factor_error: number } {
  const dated = datedSorted(rows);
  const n = dated.length;
  const step = Math.max(1, Math.floor(n * 0.12));
  const logErrs: number[] = [];
  let blocks = 0;
  for (let start = Math.floor(n * 0.4); start < n; start += step) {
    const train = dated.slice(0, start);
    const block = dated.slice(start, start + step);
    if (block.length === 0) break;
    const model = cand.fit(train, sectors, valueChains, BOOTSTRAP_SEED, VALUE_BAGS);
    const calib = train.slice(Math.floor(train.length * 0.8));
    const calibration = median(calib.map((r) => 10 ** (r.y - model.predict(r))));
    const logCal = Math.log10(calibration);
    for (const r of block) logErrs.push(Math.abs(logCal + model.predict(r) - r.y));
    blocks++;
  }
  return { blocks, test_n: logErrs.length, median_factor_error: round(10 ** median(logErrs), 4) };
}

const BANDS: { label: string; lo: number; hi: number | null }[] = [
  { label: '<$10M', lo: 0, hi: 10_000_000 },
  { label: '$10-50M', lo: 10_000_000, hi: 50_000_000 },
  { label: '$50-200M', lo: 50_000_000, hi: 200_000_000 },
  { label: '$200M-1B', lo: 200_000_000, hi: 1_000_000_000 },
  { label: '>=$1B', lo: 1_000_000_000, hi: null },
];

function bandOf(tvl: number): number {
  for (let i = 0; i < BANDS.length; i++) {
    const b = BANDS[i]!;
    if (tvl >= b.lo && (b.hi === null || tvl < b.hi)) return i;
  }
  return BANDS.length - 1;
}

// ---------------------------------------------------------------- farm plan

/** Costed farm plan: five steps, costs and times summing to the stated model. */
export function farmPlan(p: SnapshotProtocol): FarmStep[] {
  const chains = p.chains.length === 0
    ? 'its home chain'
    : p.chains.length <= 3
      ? p.chains.join(', ')
      : `${p.chains.slice(0, 3).join(', ')} and ${p.chains.length - 3} more chains`;
  const firstChain = p.chains[0] ?? 'its home chain';
  const cat = (p.category ?? 'DeFi').toLowerCase();
  const action = cat.includes('dex') || cat.includes('exchange')
    ? 'Provide liquidity to a main pool and route a few swaps through it each week'
    : cat.includes('lend') || cat.includes('borrow') || cat.includes('cdp')
      ? 'Supply a stablecoin, borrow a small amount against it, and repay on a weekly cycle'
      : cat.includes('stak') || cat.includes('restak')
        ? 'Stake a small position, claim and restake rewards, and keep the position active'
        : cat.includes('bridge')
          ? 'Bridge a small amount in and back out on a regular cadence, varying the routes'
          : cat.includes('yield') || cat.includes('vault') || cat.includes('curator') || cat.includes('allocator')
            ? 'Deposit into a core vault, compound the yield, and rotate between vaults monthly'
            : cat.includes('derivative') || cat.includes('basis') || cat.includes('option') || cat.includes('synthetic')
              ? 'Open a small hedged position, keep margin healthy, and trade modest size weekly'
              : cat.includes('rwa') || cat.includes('stablecoin')
                ? 'Mint or hold the core asset, use it in a partner pool, and keep a steady balance'
                : 'Use the core product with a small balance: deposit, transact, and stay active weekly';
  return [
    { text: `Open ${p.name} on ${firstChain} and connect a fresh wallet used only for farming; keep a small gas buffer on ${chains}.`, cost: '$10 gas buffer (part of the $35 total gas/fees)', time: '30 min setup' },
    { text: `${action}; size it at the $250 standard position so fees stay a small share and never risk funds you cannot lose. The $250 stays yours — it is not consumed; only its ~$3 opportunity cost counts.`, cost: '$250 position retained (not a cost) + ~$3 opportunity cost', time: '45 min, then weekly' },
    { text: 'Spread activity over the 12-week season: a few genuine transactions a week beats one large day of volume for any points or snapshot rule.', cost: '$2/week gas, $24 total (gas/fees $35 all-in with setup)', time: '15 min/week, 3 h total' },
    { text: `Watch ${p.name}'s official channels and points or season announcements; finish any quests, testnet tasks or governance votes they publish.`, cost: 'free', time: '~1 h total' },
    { text: 'Track position, costs and weekly activity in a spreadsheet; review monthly and stop if TVL, team activity or audits deteriorate.', cost: 'free', time: '15 min total' },
  ];
}

function verdictFor(perHour: number, odds: number, chgFrac: number | null): Verdict {
  if (chgFrac !== null && chgFrac < FARM.wait_change_frac) return 'WAIT';
  if (perHour >= FARM.hurdle_per_hour && odds >= FARM.farm_min_odds) return 'FARM';
  if (perHour >= FARM.watch_per_hour) return 'WATCH';
  return 'SKIP';
}

// ---------------------------------------------------------------- build

/** Build the ranked board: every candidate ranked, no watchlist floor trick. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const watch = new Set(snapshot.watchlist);
  const protocols = snapshot.protocols;
  const preToken = protocols.filter(isPreToken);
  const live = protocols.filter((p) => !isPreToken(p));
  const reasons = { category: 0, name_product: 0, exchange_prefix: 0 };
  const excluded: SnapshotProtocol[] = [];
  const candidates: SnapshotProtocol[] = [];
  for (const p of preToken) {
    const reason = exclusionReason(p);
    if (reason !== null && !watch.has(p.slug)) {
      excluded.push(p);
      reasons[reason]++;
    } else {
      candidates.push(p);
    }
  }
  if (live.length + excluded.length + candidates.length !== protocols.length) {
    throw new Error('accounting does not sum to the universe');
  }

  // --- value model: candidate estimators judged on two held-out splits.
  // The v6 estimator ships only if it beats the v5 estimator on BOTH splits
  // (and both must beat the v3 OLS curve, or OLS ships).
  const valueRowFields = (p: SnapshotProtocol): Omit<ValueRow, 'idx' | 'y'> => {
    const age = ageNorm(p, snapshot.as_of);
    const chg = changeFrac(p);
    return {
      lt: Math.log10(Math.max(p.tvl_usd, 1)),
      mom: chg ?? 0,
      momMissing: chg === null ? 1 : 0,
      age: age.value,
      ageMissing: age.missing,
      logAge: Math.log10((ageDays(p, snapshot.as_of) ?? MODEL.unknown_age_days) + 30) / 3,
      breadth: Math.min(p.chains.length, MODEL.chain_cap) / MODEL.chain_cap,
      nch: p.chains.length,
      eth: p.chains.includes('Ethereum') ? 1 : 0,
      sec: sectorOf(p.category),
      chains: p.chains,
      listed: p.listed_at,
      slug: p.slug,
    };
  };
  const valueRows: ValueRow[] = [];
  protocols.forEach((p, idx) => {
    if (!isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
      valueRows.push({ idx, y: Math.log10(p.mcap_usd), ...valueRowFields(p) });
    }
  });
  const sectors = [...new Set(valueRows.map((r) => r.sec))].sort();
  // Traded-chain peer flags: chains carried by >= 6 live-mcap protocols.
  const chainCountsV = new Map<string, number>();
  for (const r of valueRows) for (const ch of r.chains) chainCountsV.set(ch, (chainCountsV.get(ch) ?? 0) + 1);
  const valueChains = [...chainCountsV.entries()]
    .filter(([, n]) => n >= 6)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([ch]) => ch);
  const candTests = VALUE_CANDIDATES.map((cand) => ({
    cand,
    wf: walkForward(valueRows, sectors, valueChains, cand),
    hash: valueHashSplit(valueRows, sectors, valueChains, cand),
    loo: cand.id === 'ols-base' ? null : looFactor(valueRows, sectors, valueChains, cand),
  }));
  const olsTest = candTests[0]!;
  const v5Test = candTests.find((t) => t.cand.id === 'bagged-huber-1345')!;
  const v6Test = candTests.find((t) => t.cand.id === 'v6-rich-chain')!;
  const beats = (
    t: (typeof candTests)[number],
    base: (typeof candTests)[number],
  ): boolean =>
    t.wf.median_factor_error < base.wf.median_factor_error &&
    t.hash.median_factor_error < base.hash.median_factor_error;
  let chosenTest = olsTest;
  if (beats(v5Test, olsTest)) chosenTest = v5Test;
  if (beats(v6Test, olsTest) && beats(v6Test, v5Test)) chosenTest = v6Test;
  const chosen = chosenTest.cand;
  const finalValue = chosen.fit(valueRows, sectors, valueChains, BOOTSTRAP_SEED, VALUE_BAGS);
  const calibration = chosenTest.wf.calibration_factor;
  const bands = BANDS.map((b, bi) => {
    const ratios = valueRows
      .filter((r) => bandOf(protocols[r.idx]!.tvl_usd) === bi)
      .map((r) => protocols[r.idx]!.mcap_usd! / protocols[r.idx]!.tvl_usd);
    return { ...b, n: ratios.length, median_ratio: ratios.length === 0 ? null : round(median(ratios), 4) };
  });
  const abc = finalValue.curveABC();
  const valueCard: ValueCard = {
    n_fit: valueRows.length,
    method: chosen.label,
    a: abc.a,
    b: abc.b,
    c: abc.c,
    d: abc.d,
    loo_factor_error: chosenTest.loo ?? 0,
    sector_factors: finalValue.sectorFactors(sectors),
    wf: chosenTest.wf,
    hash_split: chosenTest.hash,
    wf_expanding: expandingWf(valueRows, sectors, valueChains, chosen),
    bands,
    extra_regressor_test: candTests.map((t) => ({
      regressors: t.cand.label,
      median_factor_error: t.wf.median_factor_error,
      median_ratio: t.wf.median_ratio,
      hash_factor_error: t.hash.median_factor_error,
      loo_factor_error: t.loo,
      kept: t.cand.id === chosen.id,
    })),
  };
  const valueRowOf = (p: SnapshotProtocol): ValueRow => ({ idx: 0, y: 0, ...valueRowFields(p) });
  const launchOf = (p: SnapshotProtocol, model: ValueModel, calib: number): { raw: number; launch: number } => {
    const raw = 10 ** model.predict(valueRowOf(p));
    return { raw, launch: Math.max(1, Math.round(raw * calib)) };
  };

  // --- odds model: ridge logistic (IRLS) with peer-cohort features, two
  // held-out validations. Peer statistics come from each fit slice only.
  const allRows = protocols.map((_, i) => i);
  const hashFit = allRows.filter((i) => holdoutBit(protocols[i]!.slug) === 0);
  const hashHold = allRows.filter((i) => holdoutBit(protocols[i]!.slug) === 1);
  const dated = allRows
    .filter((i) => protocols[i]!.listed_at !== null)
    .sort((a, b) => {
      const la = protocols[a]!.listed_at!;
      const lb = protocols[b]!.listed_at!;
      return la < lb ? -1 : la > lb ? 1 : protocols[a]!.slug < protocols[b]!.slug ? -1 : 1;
    });
  const timeFit = dated.slice(0, Math.floor(dated.length / 2));
  const timeHold = dated.slice(Math.floor(dated.length / 2));
  const allGroups = new Set(GROUP_NAMES);
  // Group ablation on single fits (as v5) picks the kept groups; the shipped
  // estimator and both split cards use the bagged predictor over kept groups.
  const fHash = featurize(snapshot, hashFit);
  const hashSingle = trainLogistic(fHash, hashFit, allGroups, IRLS_ITERS);
  const fullBrier = brierOf(fHash, hashHold, (i) => predictOdds(fHash, hashSingle, i));
  const ablation = GROUP_NAMES.map((group) => {
    const without = new Set(GROUP_NAMES.filter((g) => g !== group));
    const m = trainLogistic(fHash, hashFit, without, IRLS_ITERS);
    const b = brierOf(fHash, hashHold, (i) => predictOdds(fHash, m, i));
    return { group, brier_without: round(b, 4), helps: b > fullBrier };
  });
  const keptGroups = ablation.filter((a) => a.helps).map((a) => a.group);
  const kept = new Set(keptGroups.length > 0 ? keptGroups : GROUP_NAMES);
  const hashBagged = trainOddsBagged(fHash, hashFit, kept);
  const hashCard = splitCard(fHash, hashFit, hashHold, hashBagged.predict);
  const fTime = featurize(snapshot, timeFit);
  const timeBagged = trainOddsBagged(fTime, timeFit, kept);
  const timeCard = splitCard(fTime, timeFit, timeHold, timeBagged.predict);
  // Expanding-window walk-forward odds: refit (bagged, kept groups) before
  // each later time block and pool the block predictions.
  const oddsWf = ((): OddsCard['wf_expanding'] => {
    const n = dated.length;
    const step = Math.max(1, Math.floor(n * 0.12));
    const pooled = new Map<number, number>();
    let blocks = 0;
    for (let start = Math.floor(n * 0.4); start < n; start += step) {
      const train = dated.slice(0, start);
      const block = dated.slice(start, start + step);
      if (block.length === 0) break;
      const fb = featurize(snapshot, train);
      const bagged = trainOddsBagged(fb, train, kept);
      for (const i of block) pooled.set(i, bagged.predict(i));
      blocks++;
    }
    const rows = [...pooled.keys()];
    const predict = (i: number): number => pooled.get(i)!;
    return {
      blocks,
      holdout_n: rows.length,
      brier: round(brierOf(fTime, rows, predict), 4),
      auc: round(aucOf(fTime, rows, predict), 4),
    };
  })();
  const f = featurize(snapshot, allRows);
  const finalBagged = trainOddsBagged(f, allRows, kept);
  const finalOdds = finalBagged.base;
  const catWeights = f.categories.map((c, i) => ({ category: c, weight: round(finalOdds.wc[i]!, 4) }));
  const oddsCard: OddsCard = {
    hash_split: hashCard,
    time_split: timeCard,
    wf_expanding: oddsWf,
    calibration: calibrationBins(fHash, hashHold, hashBagged.predict),
    ablation,
    kept_groups: [...kept],
    dropped_groups: GROUP_NAMES.filter((g) => !kept.has(g)),
    weights: {
      bias: round(finalOdds.w[0]!, 4),
      size: [round(finalOdds.w[1]!, 4), round(finalOdds.w[2]!, 4)],
      age: [round(finalOdds.w[3]!, 4), round(finalOdds.w[4]!, 4)],
      momentum: [round(finalOdds.w[5]!, 4), round(finalOdds.w[6]!, 4)],
      breadth: round(finalOdds.w[7]!, 4),
      chains_flags: [round(finalOdds.w[8]!, 4), round(finalOdds.w[9]!, 4), round(finalOdds.w[10]!, 4)],
      category_top_positive: [...catWeights].sort((a, b) => b.weight - a.weight).slice(0, 5),
      category_top_negative: [...catWeights].sort((a, b) => a.weight - b.weight).slice(0, 5),
    },
    fit: { method: `bagged Newton/IRLS ridge logistic (${ODDS_BAGS} bags, median probability)`, lam: ODDS_LAM, iters: IRLS_ITERS },
  };

  // --- score candidates, rank by expected value
  const idxOf = new Map(protocols.map((p, i) => [p.slug, i]));
  interface Scored {
    p: SnapshotProtocol;
    raw: number;
    launch: number;
    odds: number;
    expected: number;
  }
  const scored: Scored[] = candidates.map((p) => {
    const { raw, launch } = launchOf(p, finalValue, calibration);
    const odds = finalBagged.predict(idxOf.get(p.slug)!);
    return { p, raw, launch, odds, expected: launch * odds };
  });
  const byRank = (a: Scored, b: Scored): number =>
    b.expected - a.expected || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1);
  scored.sort(byRank);

  // --- bootstrap: refit both models on resamples, re-rank, collect ranges
  const rand = mulberry32(BOOTSTRAP_SEED);
  const bootRanks = new Map<string, number[]>(scored.map((s) => [s.p.slug, []]));
  const bootEvs = new Map<string, number[]>(scored.map((s) => [s.p.slug, []]));
  for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
    const vSample: ValueRow[] = [];
    for (let k = 0; k < valueRows.length; k++) vSample.push(valueRows[Math.floor(rand() * valueRows.length)]!);
    const vModel = chosen.fit(vSample, sectors, valueChains, BOOTSTRAP_SEED + b, VALUE_BOOT_BAGS, HUBER_FAST_ITERS);
    const datedSample = vSample.filter((r) => r.listed !== null);
    const vCalib = datedSample.length >= 15 ? walkForward(vSample, sectors, valueChains, chosen, 8, HUBER_FAST_ITERS).calibration_factor : calibration;
    const oSample: number[] = [];
    for (let k = 0; k < allRows.length; k++) oSample.push(allRows[Math.floor(rand() * allRows.length)]!);
    // Bootstrap refits the odds weights on the resample (warm-started IRLS);
    // peer features stay at their final-fit values — the bootstrap measures
    // weight uncertainty for the rank ranges, it is not a validation split.
    const oModel = trainLogistic(f, oSample, kept, IRLS_BOOT_ITERS, finalOdds);
    const evs = scored.map((s) => {
      const { launch } = launchOf(s.p, vModel, vCalib);
      const odds = predictOdds(f, oModel, idxOf.get(s.p.slug)!);
      return { slug: s.p.slug, tvl: s.p.tvl_usd, ev: launch * odds };
    });
    evs.sort((x, y2) => y2.ev - x.ev || y2.tvl - x.tvl || (x.slug < y2.slug ? -1 : 1));
    evs.forEach((e, i) => {
      bootRanks.get(e.slug)!.push(i + 1);
      bootEvs.get(e.slug)!.push(e.ev);
    });
  }

  // --- assemble rows (monotonic expected value enforced by construction)
  let prev = Number.POSITIVE_INFINITY;
  const rows: RadarRow[] = scored.map((s, i) => {
    const plan = farmPlan(s.p);
    const implied = Math.max(1, Math.min(Math.round(s.expected), prev));
    prev = implied;
    const poolEv = s.odds * FARM.airdrop_pool_share * s.launch;
    const farmEvBase = poolEv * FARM.capture_base;
    const farmEvCons = poolEv * FARM.capture_conservative;
    const farmEvOpt = poolEv * FARM.capture_optimistic;
    const net = farmEvBase - FARM.cost_usd;
    const perHourBase = net / FARM.hours;
    const perHourCons = (farmEvCons - FARM.cost_usd) / FARM.hours;
    const perHourOpt = (farmEvOpt - FARM.cost_usd) / FARM.hours;
    const breakevenCapture =
      (FARM.hurdle_per_hour * FARM.hours + FARM.cost_usd) / Math.max(poolEv, 1e-9);
    const band = bands[bandOf(s.p.tvl_usd)]!;
    const ranks = [...bootRanks.get(s.p.slug)!].sort((a, b) => a - b);
    const evs = [...bootEvs.get(s.p.slug)!].sort((a, b) => a - b);
    return {
      slug: s.p.slug,
      name: s.p.name,
      rank: i + 1,
      implied_value_usd: implied,
      farm_steps: plan.map((st) => `${st.text} (Est. cost: ${st.cost}; time: ${st.time}.)`),
      category: s.p.category ?? 'Uncategorized',
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_days: ageDays(s.p, snapshot.as_of),
      on_watchlist: watch.has(s.p.slug),
      launch_value_usd: s.launch,
      value_raw_pred_usd: Math.max(1, Math.round(s.raw)),
      value_sector: sectorOf(s.p.category),
      value_sector_factor: finalValue.sectorFactor(sectorOf(s.p.category)),
      value_band_median_ratio: band.median_ratio,
      value_band_implied_usd: band.median_ratio === null ? null : Math.max(1, Math.round(s.p.tvl_usd * band.median_ratio)),
      token_odds: round(s.odds, 4),
      odds_parts: oddsParts(f, finalOdds, idxOf.get(s.p.slug)!),
      rank_p5: percentile(ranks, 5),
      rank_p95: percentile(ranks, 95),
      ev_p5: Math.max(1, Math.round(percentile(evs, 5))),
      ev_p95: Math.max(1, Math.round(percentile(evs, 95))),
      farm_ev_usd: round(farmEvBase, 2),
      farm_net_usd: round(net, 2),
      farm_per_hour: round(perHourBase, 2),
      ev_farm_base_usd: round(farmEvBase, 2),
      ev_farm_conservative_usd: round(farmEvCons, 2),
      ev_farm_optimistic_usd: round(farmEvOpt, 2),
      ev_per_hour_base: round(perHourBase, 2),
      ev_per_hour_conservative: round(perHourCons, 2),
      ev_per_hour_optimistic: round(perHourOpt, 2),
      breakeven_capture: round(breakevenCapture, 6),
      breakeven_one_in_n: Math.round(1 / Math.max(breakevenCapture, 1e-12)),
      farm_breakeven_share: round(breakevenCapture, 6),
      verdict: verdictFor(perHourBase, s.odds, changeFrac(s.p)),
      farm_plan: plan,
      farm_cost_usd: FARM.cost_usd,
      farm_hours: FARM.hours,
    };
  });

  const board: BoardRow[] = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));

  const liveTop = [...live]
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, 12)
    .map((p) => ({ slug: p.slug, name: p.name, mcap_usd: p.mcap_usd ?? 0 }));

  const radar: Radar = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: MODEL,
    universe_size: protocols.length,
    pretoken_size: preToken.length,
    live_size: live.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: rows.length,
    excluded_size: excluded.length,
    model_card: {
      value: valueCard,
      odds: oddsCard,
      accounting: {
        total: protocols.length,
        live: live.length,
        pretoken: preToken.length,
        excluded: excluded.length,
        ranked: rows.length,
        exclusion_reasons: reasons,
      },
      bootstrap: { refits: BOOTSTRAP_REFITS, seed: BOOTSTRAP_SEED },
      farm_assumptions: FARM,
      farm_summary: {
        counts: {
          FARM: rows.filter((r) => r.verdict === 'FARM').length,
          WATCH: rows.filter((r) => r.verdict === 'WATCH').length,
          WAIT: rows.filter((r) => r.verdict === 'WAIT').length,
          SKIP: rows.filter((r) => r.verdict === 'SKIP').length,
        },
        best_per_hour: round(Math.max(...rows.map((r) => r.farm_per_hour)), 2),
        hurdle_per_hour: FARM.hurdle_per_hour,
        note: 'Verdicts apply the stated scenario model literally: cash cost $38 ($35 gas/fees + $3 opportunity cost; the $250 position is retained, not consumed), airdrop pool 7.5% of launch value, base capture 1/6000 (conservative 1/20000, optimistic 1/2000 shown per row), $15/hour hurdle. FARM needs base EV/hour >= $15 and odds >= 30%; WATCH needs >= $5/hour; WAIT overrides on a 7d drop beyond -25%. Each row ships its hurdle break-even capture (1 in N) so a reader with a different capture assumption can re-judge.',
      },
    },
    lanes: { live_top: liveTop },
    rows,
  };
  return { board, radar };
}

/** Local mirror of the gate's board rules; returns the first issue or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, needs 100 to 4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  for (const [i, row] of board.entries()) {
    if (!known.has(row.slug)) return `row ${i + 1}: slug ${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `row ${i + 1}: slug ${row.slug} repeats`;
    seen.add(row.slug);
    if (!row.name) return `row ${i + 1}: empty name`;
    if (row.rank !== i + 1) return `row ${i + 1}: rank ${row.rank} is not ${i + 1}`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) return `row ${i + 1}: bad implied value`;
    if (row.implied_value_usd > prev) return `row ${i + 1}: implied value rises with rank`;
    prev = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `row ${i + 1}: farm_steps count ${row.farm_steps.length}`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${i + 1}: farm step of ${len} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  if (board.length > 1 && board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) {
    return 'every implied value is the same: the board ranks nothing';
  }
  return null;
}

/** The dashboard's data payload, written beside dashboard/ as data.js. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
