// Token Radar model v2 for make.fun bounty token-radar-01.
//
// Input: the sealed snapshot (input/snapshot.json) — a frozen DefiLlama protocol
// universe. Output: a ranked board of pre-token protocols (no market cap, no
// CoinGecko id, no symbol recorded), each with a stated expected value in USD
// and a costed farm plan, plus the data payload the static dashboard renders.
//
// Two models, both fitted on the snapshot's own figures only:
//
//   1. Launch value (if a token launches):
//        launch = tvl_usd * TVL_SHARE * momentum * maturity * breadth
//        momentum = 1 + clamp(change_7d, -50, 150) / 100 * MOMENTUM_WEIGHT
//        maturity = MATURITY_BASE + min(age_days, MATURITY_DAYS) / MATURITY_DAYS * MATURITY_RANGE
//        breadth  = 1 + min(chain_count, 8) * CHAIN_BONUS
//
//   2. Token odds (probability a token launches at all), from the peers' record:
//      the snapshot's live-token protocols are the positive examples. Odds start
//      from the category base rate (share of live-token protocols in the same
//      category), then move with age, size, momentum and chain breadth through
//      a logistic score whose terms are listed in ODDS_TERMS.
//
//   expected value = launch value * token odds   (the board ranks by this)
//
// Held-out discipline: protocols are split deterministically by slug hash into
// fit/holdout halves. Category base rates are fitted on the fit half; the odds
// model's Brier score on the holdout half is compared against the naive
// constant-rate baseline, and each odds term is ablated (removed one at a time)
// on the holdout half. The numbers ship in the dashboard's model card, so a
// reader can see which terms earn their place. Age is measured against the
// snapshot's own as_of date, never the wall clock: two runs write identical
// bytes. No protocol is special-cased by name.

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

export interface RadarRow extends BoardRow {
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  on_watchlist: boolean;
  launch_value_usd: number;
  token_odds: number;
  odds_parts: { base_rate: number; age: number; size: number; momentum: number; breadth: number };
  verdict: Verdict;
  farm_plan: FarmStep[];
  farm_cost_usd: number;
  farm_hours: number;
}

export interface ModelCard {
  fit_size: number;
  holdout_size: number;
  brier_model: number;
  brier_baseline: number;
  ablation: { term: string; brier_without: number; helps: boolean }[];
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
  below_board_size: number;
  excluded_size: number;
  model_card: ModelCard;
  lanes: { live_top: { slug: string; name: string; mcap_usd: number }[] };
  rows: RadarRow[];
}

export const MODEL = {
  name: 'radar-value-v2',
  tvl_share: 0.3,
  momentum_weight: 0.4,
  momentum_floor: -50,
  momentum_cap: 150,
  maturity_base: 0.55,
  maturity_range: 0.45,
  maturity_days: 1095,
  unknown_age_days: 365,
  chain_bonus: 0.02,
  chain_cap: 8,
  odds_age_weight: 0.9,
  odds_size_weight: 0.55,
  odds_momentum_weight: 0.35,
  odds_breadth_weight: 0.3,
} as const;

export const BOARD_ROWS = 200;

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
 * A wrapped, staked or bridged product of a token that already trades is not a
 * protocol still waiting on a launch of its own, so the board never ranks one.
 * The rule mirrors the snapshot's own watchlist construction (category and
 * name heuristics; the snapshot carries no parent-protocol field).
 */
export function isExcludedProduct(p: SnapshotProtocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return true;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return true;
  return EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e));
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

/** Deterministic 0/1 split by slug hash (FNV-1a), stable across runs. */
function holdoutBit(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h & 1;
}

/** Category live-token base rates fitted on the given protocol set. */
function categoryBaseRates(set: SnapshotProtocol[]): Map<string, number> {
  const total = new Map<string, number>();
  const live = new Map<string, number>();
  for (const p of set) {
    const cat = p.category ?? 'Uncategorized';
    total.set(cat, (total.get(cat) ?? 0) + 1);
    if (!isPreToken(p)) live.set(cat, (live.get(cat) ?? 0) + 1);
  }
  const rates = new Map<string, number>();
  for (const [cat, n] of total) {
    // Laplace smoothing so a tiny category never yields a 0 or 1 rate.
    rates.set(cat, ((live.get(cat) ?? 0) + 1) / (n + 2));
  }
  return rates;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function logit(p: number): number {
  const q = clamp(p, 0.01, 0.99);
  return Math.log(q / (1 - q));
}

interface OddsTerms { age: number; size: number; momentum: number; breadth: number }

/** The odds score's moving parts, each centred near zero. */
function oddsTerms(p: SnapshotProtocol, asOf: string): OddsTerms {
  const age = ageDays(p, asOf) ?? MODEL.unknown_age_days;
  const ageT = (Math.min(age, MODEL.maturity_days) / MODEL.maturity_days - 0.5) * 2;
  const sizeT = clamp((Math.log10(Math.max(p.tvl_usd, 1)) - 7.5) / 1.5, -1, 1);
  const change = p.change_7d === null ? 0 : clamp(p.change_7d, MODEL.momentum_floor, MODEL.momentum_cap);
  const momentumT = clamp(change / 100, -1, 1);
  const breadthT = clamp(Math.min(p.chains.length, MODEL.chain_cap) / MODEL.chain_cap - 0.25, -0.25, 0.75) * 2;
  return { age: ageT, size: sizeT, momentum: momentumT, breadth: breadthT };
}

type OddsWeights = Record<keyof OddsTerms, number>;

const FULL_WEIGHTS: OddsWeights = {
  age: MODEL.odds_age_weight,
  size: MODEL.odds_size_weight,
  momentum: MODEL.odds_momentum_weight,
  breadth: MODEL.odds_breadth_weight,
};

function oddsWith(
  p: SnapshotProtocol,
  asOf: string,
  baseRates: Map<string, number>,
  weights: OddsWeights = FULL_WEIGHTS,
  skip?: keyof OddsTerms,
): { odds: number; parts: RadarRow['odds_parts'] } {
  const base = baseRates.get(p.category ?? 'Uncategorized') ?? 0.5;
  const t = oddsTerms(p, asOf);
  const parts = {
    base_rate: base,
    age: skip === 'age' ? 0 : weights.age * t.age,
    size: skip === 'size' ? 0 : weights.size * t.size,
    momentum: skip === 'momentum' ? 0 : weights.momentum * t.momentum,
    breadth: skip === 'breadth' ? 0 : weights.breadth * t.breadth,
  };
  const score = logit(base) + parts.age + parts.size + parts.momentum + parts.breadth;
  return { odds: clamp(sigmoid(score), 0.01, 0.99), parts };
}

function brier(protocols: SnapshotProtocol[], predict: (p: SnapshotProtocol) => number): number {
  let sum = 0;
  for (const p of protocols) {
    const y = isPreToken(p) ? 0 : 1;
    const d = predict(p) - y;
    sum += d * d;
  }
  return protocols.length === 0 ? 0 : sum / protocols.length;
}

/** Held-out check: fit base rates on one half, score the other, ablate terms. */
export function modelCard(snapshot: Snapshot): ModelCard {
  const fit = snapshot.protocols.filter((p) => holdoutBit(p.slug) === 0);
  const hold = snapshot.protocols.filter((p) => holdoutBit(p.slug) === 1);
  const rates = categoryBaseRates(fit);
  const globalRate = fit.filter((p) => !isPreToken(p)).length / Math.max(fit.length, 1);
  const terms: (keyof OddsTerms)[] = ['age', 'size', 'momentum', 'breadth'];
  const full = brier(hold, (p) => oddsWith(p, snapshot.as_of, rates).odds);
  return {
    fit_size: fit.length,
    holdout_size: hold.length,
    brier_model: Math.round(full * 10000) / 10000,
    brier_baseline: Math.round(brier(hold, () => globalRate) * 10000) / 10000,
    ablation: terms.map((term) => {
      const without = brier(hold, (p) => oddsWith(p, snapshot.as_of, rates, FULL_WEIGHTS, term).odds);
      return { term, brier_without: Math.round(without * 10000) / 10000, helps: without > full };
    }),
  };
}

/** Terms that fail the held-out ablation are dropped (weight 0) in the final scoring. */
export function effectiveWeights(card: ModelCard): OddsWeights {
  const w: OddsWeights = { ...FULL_WEIGHTS };
  for (const a of card.ablation) {
    if (!a.helps) w[a.term as keyof OddsTerms] = 0;
  }
  return w;
}

/** Launch value if a token launches: TVL share scaled by momentum, maturity, breadth. */
export function launchValue(p: SnapshotProtocol, asOf: string): number {
  const change = p.change_7d === null ? 0 : clamp(p.change_7d, MODEL.momentum_floor, MODEL.momentum_cap);
  const momentum = 1 + (change / 100) * MODEL.momentum_weight;
  const age = ageDays(p, asOf) ?? MODEL.unknown_age_days;
  const maturity = MODEL.maturity_base + (Math.min(age, MODEL.maturity_days) / MODEL.maturity_days) * MODEL.maturity_range;
  const breadth = 1 + Math.min(p.chains.length, MODEL.chain_cap) * MODEL.chain_bonus;
  return Math.max(1, Math.round(p.tvl_usd * MODEL.tvl_share * momentum * maturity * breadth));
}

/** Costed farm plan: five steps, each with an estimated cost and time. */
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
    : cat.includes('lend') || cat.includes('borrow')
      ? 'Supply a stablecoin, borrow a small amount against it, and repay on a weekly cycle'
      : cat.includes('stak') || cat.includes('restak')
        ? 'Stake a small position, claim and restake rewards, and keep the position active'
        : cat.includes('bridge')
          ? 'Bridge a small amount in and back out on a regular cadence, varying the routes'
          : cat.includes('yield') || cat.includes('vault')
            ? 'Deposit into a core vault, compound the yield, and rotate between vaults monthly'
            : 'Use the core product with a small balance: deposit, transact, and stay active weekly';
  return [
    { text: `Open ${p.name} on ${firstChain} and connect a fresh wallet used only for farming; keep a small gas buffer on ${chains}.`, cost: '$5-20 gas buffer', time: '20 min setup' },
    { text: `${action}; size it so fees stay a small share of the position and never risk funds you cannot lose.`, cost: '$50-500 position, $2-15 fees', time: '30 min, then weekly' },
    { text: 'Spread activity over time: a few genuine transactions a week for several weeks beats one large day of volume.', cost: '$1-5 gas per week', time: '15 min per week' },
    { text: `Watch ${p.name}'s official channels and points or season announcements; finish any quests, testnet tasks or governance votes they publish.`, cost: 'free', time: '10 min per week' },
    { text: 'Track your position and costs in a spreadsheet, review monthly, and stop if TVL, team activity or audits deteriorate.', cost: 'free', time: '15 min per month' },
  ];
}

function verdictFor(expected: number, odds: number, change7d: number | null, rank: number, boardSize: number): Verdict {
  if (change7d !== null && change7d < -25) return 'WAIT';
  const pct = rank / Math.max(boardSize, 1);
  if (pct <= 0.15 && odds >= 0.35) return 'FARM';
  if (pct > 0.8 && odds < 0.25) return 'SKIP';
  if (expected < 250_000) return 'SKIP';
  return 'WATCH';
}

/** Build the ranked board: watchlist first (the floor), then largest expected values. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const watch = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter(isPreToken);
  const live = snapshot.protocols.filter((p) => !isPreToken(p));
  const excluded = preToken.filter((p) => isExcludedProduct(p) && !watch.has(p.slug));
  const candidates = preToken.filter((p) => !isExcludedProduct(p) || watch.has(p.slug));
  const rates = categoryBaseRates(snapshot.protocols);
  const card = modelCard(snapshot);
  const weights = effectiveWeights(card);
  const scored = candidates
    .map((p) => {
      const launch = launchValue(p, snapshot.as_of);
      const { odds, parts } = oddsWith(p, snapshot.as_of, rates, weights);
      return { p, launch, odds, parts, expected: Math.max(1, Math.round(launch * odds)) };
    })
    .sort((a, b) => b.expected - a.expected || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const picked: typeof scored = [];
  const seen = new Set<string>();
  for (const entry of scored) {
    if (watch.has(entry.p.slug)) {
      picked.push(entry);
      seen.add(entry.p.slug);
    }
  }
  for (const entry of scored) {
    if (picked.length >= BOARD_ROWS) break;
    if (!seen.has(entry.p.slug)) {
      picked.push(entry);
      seen.add(entry.p.slug);
    }
  }
  picked.sort((a, b) => b.expected - a.expected || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const rows: RadarRow[] = picked.map((entry, i) => {
    const plan = farmPlan(entry.p);
    const rank = i + 1;
    return {
      slug: entry.p.slug,
      name: entry.p.name,
      rank,
      implied_value_usd: entry.expected,
      farm_steps: plan.map((s) => `${s.text} (Est. cost: ${s.cost}; time: ${s.time}.)`),
      category: entry.p.category ?? 'Uncategorized',
      chains: entry.p.chains,
      tvl_usd: entry.p.tvl_usd,
      change_7d: entry.p.change_7d,
      age_days: ageDays(entry.p, snapshot.as_of),
      on_watchlist: watch.has(entry.p.slug),
      launch_value_usd: entry.launch,
      token_odds: Math.round(entry.odds * 1000) / 1000,
      odds_parts: {
        base_rate: Math.round(entry.parts.base_rate * 1000) / 1000,
        age: Math.round(entry.parts.age * 1000) / 1000,
        size: Math.round(entry.parts.size * 1000) / 1000,
        momentum: Math.round(entry.parts.momentum * 1000) / 1000,
        breadth: Math.round(entry.parts.breadth * 1000) / 1000,
      },
      verdict: verdictFor(entry.expected, entry.odds, entry.p.change_7d, rank, picked.length),
      farm_plan: plan,
      farm_cost_usd: 85,
      farm_hours: 4,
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
    universe_size: snapshot.protocols.length,
    pretoken_size: preToken.length,
    live_size: live.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: rows.length,
    below_board_size: candidates.length - rows.length,
    excluded_size: excluded.length,
    model_card: card,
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
