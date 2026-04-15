import type { MarketSnapshot, AssetFactors, PVIXResult, Asset } from "./types.js";
import { FACTOR_WEIGHTS, classifyRegime, TRACKED_ASSETS, WARMUP_SAMPLES } from "./types.js";

// Aggregated per-asset snapshot (after collapsing across sources)
interface AssetSnapshot {
  asset: Asset;
  timestamp: number;
  oraclePrice: number;      // OI-weighted avg across sources
  markPrice: number;        // OI-weighted avg across sources
  fundingRate: number;      // OI-weighted avg across sources
  openInterestUsd: number;  // summed across sources
  volume24hUsd: number;     // summed across sources
  totalLiquidationFee: number; // summed across sources
}

// Aggregate per-asset across sources for a single timestamp
function aggregateBySource(snapshots: MarketSnapshot[]): AssetSnapshot[] {
  const byAssetTs = new Map<string, MarketSnapshot[]>();
  for (const s of snapshots) {
    const key = `${s.asset}:${s.timestamp}`;
    const arr = byAssetTs.get(key) ?? [];
    arr.push(s);
    byAssetTs.set(key, arr);
  }

  const result: AssetSnapshot[] = [];
  for (const [, group] of byAssetTs) {
    const totalOi = group.reduce((sum, s) => sum + s.openInterestUsd, 0);
    if (totalOi <= 0) {
      // Fallback: equal-weight the price/funding when no OI
      const n = group.length;
      result.push({
        asset: group[0].asset,
        timestamp: group[0].timestamp,
        oraclePrice: group.reduce((s, x) => s + x.oraclePrice, 0) / n,
        markPrice: group.reduce((s, x) => s + x.markPrice, 0) / n,
        fundingRate: group.reduce((s, x) => s + x.fundingRate, 0) / n,
        openInterestUsd: 0,
        volume24hUsd: group.reduce((s, x) => s + x.volume24hUsd, 0),
        totalLiquidationFee: group.reduce((s, x) => s + x.totalLiquidationFee, 0),
      });
      continue;
    }

    // OI-weighted aggregation for price/funding
    let wPrice = 0, wMark = 0, wFund = 0;
    for (const s of group) {
      const w = s.openInterestUsd / totalOi;
      wPrice += s.oraclePrice * w;
      wMark += s.markPrice * w;
      wFund += s.fundingRate * w;
    }

    result.push({
      asset: group[0].asset,
      timestamp: group[0].timestamp,
      oraclePrice: wPrice,
      markPrice: wMark,
      fundingRate: wFund,
      openInterestUsd: totalOi,
      volume24hUsd: group.reduce((s, x) => s + x.volume24hUsd, 0),
      totalLiquidationFee: group.reduce((s, x) => s + x.totalLiquidationFee, 0),
    });
  }

  return result;
}

// Compute pVIX from current snapshots + historical raw snapshots (per-source)
export function computePVIX(
  currentSnapshots: MarketSnapshot[],
  historicalSnapshotsByAsset: Map<Asset, MarketSnapshot[]>,
): PVIXResult {
  const now = Math.floor(Date.now() / 1000);
  const currentAgg = aggregateBySource(currentSnapshots);
  const totalOi = currentAgg.reduce((s, a) => s + a.openInterestUsd, 0);

  const assetFactors: Array<AssetFactors & { oiWeight: number }> = [];

  for (const asset of TRACKED_ASSETS) {
    const curAgg = currentAgg.find((a) => a.asset === asset);
    if (!curAgg) continue;

    const rawHistory = historicalSnapshotsByAsset.get(asset) ?? [];
    const aggHistory = aggregateBySource(rawHistory).sort((a, b) => a.timestamp - b.timestamp);

    const oiWeight = totalOi > 0 ? curAgg.openInterestUsd / totalOi : 0;

    const f1 = computeF1Funding(curAgg, aggHistory);
    const f2 = computeF2OiAccel(curAgg, aggHistory);
    const f3 = computeF3Basis(curAgg, aggHistory);
    const f4 = computeF4Liquidation(curAgg, aggHistory);
    const f5 = computeF5RealizedVol(aggHistory);
    const f6 = computeF6Volume(curAgg, aggHistory);

    const pvix =
      FACTOR_WEIGHTS.funding * f1 +
      FACTOR_WEIGHTS.oiAccel * f2 +
      FACTOR_WEIGHTS.basis * f3 +
      FACTOR_WEIGHTS.liquidation * f4 +
      FACTOR_WEIGHTS.realizedVol * f5 +
      FACTOR_WEIGHTS.volume * f6;

    const warmup = aggHistory.length < WARMUP_SAMPLES;

    assetFactors.push({
      asset,
      f1Funding: round2(f1),
      f2OiAccel: round2(f2),
      f3Basis: round2(f3),
      f4Liquidation: round2(f4),
      f5RealizedVol: round2(f5),
      f6Volume: round2(f6),
      pvix: round2(pvix),
      totalOiUsd: curAgg.openInterestUsd,
      oiWeight: round4(oiWeight),
      warmup,
    });
  }

  const composite = assetFactors.reduce((s, a) => s + a.pvix * a.oiWeight, 0);

  return {
    timestamp: now,
    composite: round2(composite),
    regime: classifyRegime(composite),
    assets: assetFactors,
  };
}

// --- Factor computations (operate on aggregated per-asset snapshots) ---

function computeF1Funding(snap: AssetSnapshot, history: AssetSnapshot[]): number {
  const current = Math.abs(snap.fundingRate);
  if (history.length < 5) return clamp(current, 0, 100);
  const vals = history.map((h) => Math.abs(h.fundingRate));
  return percentileRank(current, vals) * 100;
}

function computeF2OiAccel(snap: AssetSnapshot, history: AssetSnapshot[]): number {
  if (history.length < 2) return 25;

  const h24ago = findClosest(history, snap.timestamp - 86400);
  if (!h24ago || h24ago.openInterestUsd === 0) return 25;

  const lookbackSec = snap.timestamp - h24ago.timestamp;
  if (lookbackSec <= 0) return 25;

  const changePct =
    Math.abs(snap.openInterestUsd - h24ago.openInterestUsd) / h24ago.openInterestUsd * 100;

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

  return clamp(changePct / 15 * 100, 0, 100);
}

function computeF3Basis(snap: AssetSnapshot, history: AssetSnapshot[]): number {
  if (snap.oraclePrice === 0) return 25;
  const basisBps = Math.abs((snap.markPrice - snap.oraclePrice) / snap.oraclePrice * 10000);

  if (history.length < 5) return clamp(basisBps / 2, 0, 100);

  const histBasis = history
    .filter((h) => h.oraclePrice > 0)
    .map((h) => Math.abs((h.markPrice - h.oraclePrice) / h.oraclePrice * 10000));

  return percentileRank(basisBps, histBasis) * 100;
}

function computeF4Liquidation(snap: AssetSnapshot, history: AssetSnapshot[]): number {
  if (history.length < 2) return 25;
  const h24ago = findClosest(history, snap.timestamp - 86400);
  if (!h24ago) return 25;
  const lookbackSec = snap.timestamp - h24ago.timestamp;
  if (lookbackSec <= 0) return 25;

  const liqDelta = snap.totalLiquidationFee - h24ago.totalLiquidationFee;
  if (liqDelta <= 0) return 0;

  const deltas: number[] = [];
  for (let i = 1; i < history.length; i++) {
    const prev = findClosest(history.slice(0, i), history[i].timestamp - lookbackSec);
    if (prev) {
      const delta = history[i].totalLiquidationFee - prev.totalLiquidationFee;
      if (delta > 0) deltas.push(delta);
    }
  }

  if (deltas.length > 0) return percentileRank(liqDelta, deltas) * 100;
  return clamp(liqDelta / 1_000_000 * 100, 0, 100);
}

// F6: Volume factor — z-score of current 24h volume vs historical volumes
// Captures capitulation/euphoria volume spikes that classical VIX signals miss
function computeF6Volume(snap: AssetSnapshot, history: AssetSnapshot[]): number {
  if (history.length < 10 || snap.volume24hUsd <= 0) return 25;

  const vols = history.filter((h) => h.volume24hUsd > 0).map((h) => h.volume24hUsd);
  if (vols.length < 10) return 25;

  const z = zScore(snap.volume24hUsd, vols);
  // Map z-score to 0-100: z=0 -> 50, z=3.3 -> 100, z=-3.3 -> 0
  return clamp(50 + z * 15, 0, 100);
}

function computeF5RealizedVol(history: AssetSnapshot[]): number {
  if (history.length < 10) return 25;
  const lookback = Math.min(history.length, 100);
  const recent = history.slice(-lookback);

  const totalSpan = recent[recent.length - 1].timestamp - recent[0].timestamp;
  if (totalSpan <= 0) return 25;
  const avgIntervalSec = totalSpan / (recent.length - 1);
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
  const annualVol = Math.sqrt(variance * periodsPerYear) * 100;

  return clamp(annualVol, 0, 100);
}

// --- Helpers ---

function findClosest(history: AssetSnapshot[], targetTs: number): AssetSnapshot | null {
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

function round2(v: number): number { return Math.round(v * 100) / 100; }
function round4(v: number): number { return Math.round(v * 10000) / 10000; }
