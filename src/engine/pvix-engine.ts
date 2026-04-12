import type { MarketSnapshot, MarketFactors, PVIXResult } from "./types.js";
import { FACTOR_WEIGHTS, classifyRegime } from "./types.js";

// Compute pVIX from current snapshots + historical data
export function computePVIX(
  currentSnapshots: MarketSnapshot[],
  historicalSnapshots: Map<string, MarketSnapshot[]>, // symbol -> sorted by timestamp
): PVIXResult {
  const now = Math.floor(Date.now() / 1000);
  const marketFactors: (MarketFactors & { oiWeight: number })[] = [];
  const totalOi = currentSnapshots.reduce((s, m) => s + m.openInterestUsd, 0);

  for (const snap of currentSnapshots) {
    const history = historicalSnapshots.get(snap.symbol) ?? [];
    const oiWeight = totalOi > 0 ? snap.openInterestUsd / totalOi : 0;

    const f1 = computeF1Funding(snap, history);
    const f2 = computeF2OiAccel(snap, history);
    const f3 = computeF3Basis(snap, history);
    const f4 = computeF4Liquidation(snap, history);
    const f5 = computeF5RealizedVol(history);

    const pvix =
      FACTOR_WEIGHTS.funding * f1 +
      FACTOR_WEIGHTS.oiAccel * f2 +
      FACTOR_WEIGHTS.basis * f3 +
      FACTOR_WEIGHTS.liquidation * f4 +
      FACTOR_WEIGHTS.realizedVol * f5;

    marketFactors.push({
      symbol: snap.symbol,
      f1Funding: round2(f1),
      f2OiAccel: round2(f2),
      f3Basis: round2(f3),
      f4Liquidation: round2(f4),
      f5RealizedVol: round2(f5),
      pvix: round2(pvix),
      oiWeight: round4(oiWeight),
    });
  }

  // OI-weighted composite
  const composite = marketFactors.reduce((s, m) => s + m.pvix * m.oiWeight, 0);

  return {
    timestamp: now,
    composite: round2(composite),
    regime: classifyRegime(composite),
    markets: marketFactors,
  };
}

// F1: Funding rate intensity
// Percentile rank of |current funding| against 30-day history
function computeF1Funding(snap: MarketSnapshot, history: MarketSnapshot[]): number {
  const current = Math.abs(snap.fundingRate);

  if (history.length < 2) {
    // No history: absolute scale — 100% annualized = score 100
    return clamp(current, 0, 100);
  }

  const historicalValues = history.map((h) => Math.abs(h.fundingRate));
  return percentileRank(current, historicalValues) * 100;
}

// F2: OI acceleration
// How much OI changed vs 24h ago, normalized by z-score
// Uses timestamp-based lookback (works with any data interval)
function computeF2OiAccel(snap: MarketSnapshot, history: MarketSnapshot[]): number {
  if (history.length < 2) return 25;

  const now = snap.timestamp;
  const h24ago = findClosest(history, now - 86400);
  if (!h24ago || h24ago.openInterestUsd === 0) return 25;

  const lookbackSec = now - h24ago.timestamp;
  if (lookbackSec <= 0) return 25;

  const changePct =
    Math.abs(snap.openInterestUsd - h24ago.openInterestUsd) / h24ago.openInterestUsd * 100;

  // Compute z-score of current change against historical rolling changes
  if (history.length >= 10) {
    const changes: number[] = [];
    for (let i = 1; i < history.length; i++) {
      const prev = findClosest(history.slice(0, i), history[i].timestamp - lookbackSec);
      if (prev && prev.openInterestUsd > 0) {
        changes.push(
          Math.abs(history[i].openInterestUsd - prev.openInterestUsd) / prev.openInterestUsd * 100,
        );
      }
    }
    if (changes.length > 2) {
      const z = zScore(changePct, changes);
      return clamp(50 + z * 15, 0, 100);
    }
  }

  // Fallback: 15% change = 100
  return clamp(changePct / 15 * 100, 0, 100);
}

// F3: Basis stress (mark vs oracle divergence)
function computeF3Basis(snap: MarketSnapshot, history: MarketSnapshot[]): number {
  if (snap.oraclePrice === 0) return 25;

  const basisBps = Math.abs((snap.markPrice - snap.oraclePrice) / snap.oraclePrice * 10000);

  if (history.length < 2) {
    return clamp(basisBps / 2, 0, 100); // 200bps = 100
  }

  const historicalBasis = history
    .filter((h) => h.oraclePrice > 0)
    .map((h) => Math.abs((h.markPrice - h.oraclePrice) / h.oraclePrice * 10000));

  return percentileRank(basisBps, historicalBasis) * 100;
}

// F4: Liquidation spike
// Rate of change in cumulative liquidation fees
// Uses timestamp-based lookback (works with any data interval)
function computeF4Liquidation(snap: MarketSnapshot, history: MarketSnapshot[]): number {
  if (history.length < 2) return 25;

  const now = snap.timestamp;
  const h24ago = findClosest(history, now - 86400);
  if (!h24ago) return 25;

  const lookbackSec = now - h24ago.timestamp;
  if (lookbackSec <= 0) return 25;

  const liqDelta = snap.totalLiquidationFee - h24ago.totalLiquidationFee;
  if (liqDelta <= 0) return 0;

  // Compute historical deltas for percentile rank using same lookback period
  const deltas: number[] = [];
  for (let i = 1; i < history.length; i++) {
    const prev = findClosest(history.slice(0, i), history[i].timestamp - lookbackSec);
    if (prev) {
      const delta = history[i].totalLiquidationFee - prev.totalLiquidationFee;
      if (delta > 0) deltas.push(delta);
    }
  }

  if (deltas.length > 0) {
    return percentileRank(liqDelta, deltas) * 100;
  }

  // Fallback: $1M in 24h = score 100
  return clamp(liqDelta / 1_000_000 * 100, 0, 100);
}

// F5: Realized volatility from oracle prices
// Dynamically detects the data interval from timestamps
function computeF5RealizedVol(history: MarketSnapshot[]): number {
  if (history.length < 10) return 25;

  // Use up to the last 100 data points for a meaningful sample
  const lookback = Math.min(history.length, 100);
  const recent = history.slice(-lookback);

  // Compute average interval in seconds to determine annualization factor
  const totalSpan = recent[recent.length - 1].timestamp - recent[0].timestamp;
  if (totalSpan <= 0) return 25;
  const avgIntervalSec = totalSpan / (recent.length - 1);
  // Periods per year = seconds_per_year / avg_interval
  const periodsPerYear = 31_536_000 / avgIntervalSec;

  const returns: number[] = [];
  for (let i = 1; i < recent.length; i++) {
    if (recent[i - 1].oraclePrice > 0) {
      const ret = (recent[i].oraclePrice - recent[i - 1].oraclePrice) / recent[i - 1].oraclePrice;
      returns.push(ret);
    }
  }

  if (returns.length < 5) return 25;

  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const variance = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (returns.length - 1);

  // Annualize: sqrt(variance * periodsPerYear) * 100 for percentage
  const annualVol = Math.sqrt(variance * periodsPerYear) * 100;

  // 50% annual vol = score 50, 100%+ = score 100
  return clamp(annualVol, 0, 100);
}

// --- Helpers ---

// Find the snapshot with timestamp closest to the target
function findClosest(history: MarketSnapshot[], targetTs: number): MarketSnapshot | null {
  if (history.length === 0) return null;
  let best = history[0];
  let bestDiff = Math.abs(best.timestamp - targetTs);
  for (let i = 1; i < history.length; i++) {
    const diff = Math.abs(history[i].timestamp - targetTs);
    if (diff < bestDiff) {
      best = history[i];
      bestDiff = diff;
    }
  }
  return best;
}

function percentileRank(value: number, data: number[]): number {
  if (data.length === 0) return 0.5;
  const below = data.filter((d) => d < value).length;
  return below / data.length;
}

function zScore(value: number, data: number[]): number {
  const mean = data.reduce((s, v) => s + v, 0) / data.length;
  const std = Math.sqrt(data.reduce((s, v) => s + (v - mean) ** 2, 0) / data.length);
  if (std === 0) return 0;
  return (value - mean) / std;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}
