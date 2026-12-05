// Token Radar model for make.fun bounty token-radar-01.
//
// Input: the sealed snapshot (input/snapshot.json) — a frozen DefiLlama protocol
// universe. Output: a ranked board of pre-token protocols (no market cap, no
// CoinGecko id, no symbol recorded), each with a stated implied value in USD and
// a concrete farm plan, plus the data payload the static dashboard renders.
//
// Implied value is a transparent heuristic over the snapshot's own figures only:
//
//   implied = tvl_usd * TVL_SHARE * momentum * maturity * breadth
//
//   momentum = 1 + clamp(change_7d, -50, 150) / 100 * MOMENTUM_WEIGHT
//   maturity = MATURITY_BASE + min(age_days, MATURITY_DAYS) / MATURITY_DAYS * MATURITY_RANGE
//   breadth  = 1 + min(chain_count, 8) * CHAIN_BONUS
//
// Age is measured against the snapshot's own as_of date, never the wall clock,
// so two runs over the same snapshot write byte-identical output. No protocol
// is special-cased by name: one function scores every row.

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

export interface RadarRow extends BoardRow {
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  on_watchlist: boolean;
}

export interface Radar {
  as_of: string;
  source: string;
  floor_usd: number;
  model: typeof MODEL;
  universe_size: number;
  pretoken_size: number;
  watchlist_size: number;
  rows: RadarRow[];
}

export const MODEL = {
  name: 'radar-value-v1',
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
} as const;

/** Board size target: every watchlist protocol plus the largest pre-token ones. */
export const BOARD_ROWS = 200;

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!raw || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist arrays are required');
  }
  return raw;
}

/** A protocol is pre-token when the snapshot records no token for it. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whole days between listed_at and the snapshot date; null when unlisted. */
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

/** The one scoring function. Deterministic in the snapshot's figures alone. */
export function impliedValue(p: SnapshotProtocol, asOf: string): number {
  const change = p.change_7d === null ? 0 : clamp(p.change_7d, MODEL.momentum_floor, MODEL.momentum_cap);
  const momentum = 1 + (change / 100) * MODEL.momentum_weight;
  const age = ageDays(p, asOf) ?? MODEL.unknown_age_days;
  const maturity = MODEL.maturity_base + (Math.min(age, MODEL.maturity_days) / MODEL.maturity_days) * MODEL.maturity_range;
  const breadth = 1 + Math.min(p.chains.length, MODEL.chain_cap) * MODEL.chain_bonus;
  return Math.max(1, Math.round(p.tvl_usd * MODEL.tvl_share * momentum * maturity * breadth));
}

/** Category-aware farm plan: five concrete steps built from the row's own fields. */
export function farmSteps(p: SnapshotProtocol): string[] {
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
    `Open ${p.name} on ${firstChain} and connect a fresh wallet you use only for farming; keep a small gas buffer on ${chains}.`,
    `${action}; size it so fees stay a small share of the position and never risk funds you cannot lose.`,
    `Spread activity over time: a few genuine transactions a week for several weeks beats one large day of volume.`,
    `Watch ${p.name}'s official channels and points or season announcements; finish any quests, testnet tasks or governance votes they publish.`,
    `Track your position and costs in a spreadsheet, review monthly, and stop if TVL, team activity or audits deteriorate.`,
  ];
}

/** Build the ranked board: watchlist first (the floor), then largest pre-token protocols. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watch = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter(isPreToken);
  const scored = preToken
    .map((p) => ({ p, value: impliedValue(p, snapshot.as_of) }))
    .sort((a, b) => b.value - a.value || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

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
  picked.sort((a, b) => b.value - a.value || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const rows: RadarRow[] = picked.map((entry, i) => ({
    slug: entry.p.slug,
    name: entry.p.name,
    rank: i + 1,
    implied_value_usd: entry.value,
    farm_steps: farmSteps(entry.p),
    category: entry.p.category ?? 'Uncategorized',
    chains: entry.p.chains,
    tvl_usd: entry.p.tvl_usd,
    change_7d: entry.p.change_7d,
    age_days: ageDays(entry.p, snapshot.as_of),
    on_watchlist: watch.has(entry.p.slug),
  }));

  const board: BoardRow[] = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));

  const radar: Radar = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: MODEL,
    universe_size: snapshot.protocols.length,
    pretoken_size: preToken.length,
    watchlist_size: snapshot.watchlist.length,
    rows,
  };
  void bySlug;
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
