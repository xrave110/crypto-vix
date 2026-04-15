// Data collector service — polls 3 perp DEX sources + CoinGecko, computes pVIX, stores to SQLite
// Usage:
//   tsx src/collector.ts              # live mode, polls every 60s
//   tsx src/collector.ts --once       # single live run
//   tsx src/collector.ts --demo       # mock data, polls every 60s
//   tsx src/collector.ts --demo --once

import { HyperliquidSource } from "./fetcher/hyperliquid.js";
import { AsterSource } from "./fetcher/aster.js";
import { PacificaSource } from "./fetcher/pacifica.js";
import { fetchSpotPrices, pricesFromSnapshots } from "./fetcher/coingecko.js";
import { computePVIX } from "./engine/pvix-engine.js";
import { TRACKED_ASSETS, EMA_ALPHA, classifyRegime, type MarketSnapshot, type Asset, type PerpSource } from "./engine/types.js";
import { getDb, closeDb } from "./db/schema.js";
import {
  insertSnapshots, insertPrices, insertPvixResult, getSnapshotsByAsset,
  getLatestSnapshotPerAssetSource, getPreviousSmoothedPvix,
} from "./db/queries.js";

const POLL_INTERVAL = 60_000;
const HISTORY_WINDOW = 30 * 24 * 3600; // 30 days

const sources: PerpSource[] = [
  new HyperliquidSource(),
  new AsterSource(),
  new PacificaSource(),
];

async function runCollection(mode: "live" | "demo") {
  console.log(`[collector] Starting in ${mode} mode with ${sources.length} sources: ${sources.map(s => s.name).join(", ")}`);

  getDb();

  const tick = async () => {
    const now = Math.floor(Date.now() / 1000);
    console.log(`[collector] Tick at ${new Date().toISOString()}`);

    try {
      let snapshots: MarketSnapshot[];

      if (mode === "live") {
        // Fetch all sources in parallel with SHARED timestamp so all snapshots group together
        const results = await Promise.allSettled(sources.map((s) => s.fetchSnapshots(now)));
        snapshots = [];
        const succeeded = new Set<string>();
        results.forEach((r, i) => {
          if (r.status === "fulfilled") {
            snapshots.push(...r.value);
            succeeded.add(sources[i].name);
          } else {
            console.error(`[collector] source ${sources[i].name} failed:`, r.reason?.message ?? r.reason);
          }
        });

        // Forward-fill missing sources from last known snapshots
        // Prevents aggregate OI/volume dropping when one DEX times out
        const failed = sources.filter((s) => !succeeded.has(s.name));
        if (failed.length > 0) {
          const lastKnown = getLatestSnapshotPerAssetSource();
          for (const src of failed) {
            const srcSnaps = lastKnown.filter((s) => s.source === src.name);
            for (const last of srcSnaps) {
              snapshots.push({ ...last, timestamp: now });
            }
            if (srcSnaps.length > 0) {
              console.log(`[collector] forward-filled ${srcSnaps.length} snapshots for ${src.name}`);
            }
          }
        }
      } else {
        snapshots = generateMockSnapshots(now);
      }

      if (snapshots.length === 0) {
        console.warn("[collector] No snapshots fetched, skipping");
        return;
      }

      insertSnapshots(snapshots);

      // Spot prices
      try {
        const prices = mode === "live" ? await fetchSpotPrices() : pricesFromSnapshots(snapshots);
        insertPrices(prices, now);
      } catch (err) {
        console.error("[collector] CoinGecko fetch failed, using aggregated oracle prices:", (err as Error).message);
        insertPrices(pricesFromSnapshots(snapshots), now);
      }

      // Historical data for pVIX computation
      const fromTs = now - HISTORY_WINDOW;
      const historyByAsset = new Map<Asset, MarketSnapshot[]>();
      for (const asset of TRACKED_ASSETS) {
        historyByAsset.set(asset, getSnapshotsByAsset(asset, fromTs, now));
      }

      const result = computePVIX(snapshots, historyByAsset);

      // EMA smoothing: smoothed = α × raw + (1-α) × previous_smoothed
      // First tick uses raw value as seed
      const prevSmoothed = getPreviousSmoothedPvix();
      const smoothedComposite = prevSmoothed === null
        ? result.composite
        : Math.round((EMA_ALPHA * result.composite + (1 - EMA_ALPHA) * prevSmoothed) * 100) / 100;
      const smoothedRegime = classifyRegime(smoothedComposite);

      insertPvixResult(
        result.timestamp,
        result.composite,
        smoothedComposite,
        smoothedRegime,
        result.assets.map((a) => ({
          asset: a.asset,
          f1Funding: a.f1Funding,
          f2OiAccel: a.f2OiAccel,
          f3Basis: a.f3Basis,
          f4Liquidation: a.f4Liquidation,
          f5RealizedVol: a.f5RealizedVol,
          f6Volume: a.f6Volume,
          pvix: a.pvix,
          oiWeight: (a as any).oiWeight ?? 0,
          totalOiUsd: a.totalOiUsd,
          warmup: a.warmup,
        })),
      );

      const sourceSummary = sources.map((s) => {
        const count = snapshots.filter((x) => x.source === s.name).length;
        return `${s.name}=${count}`;
      }).join(" ");
      console.log(
        `[collector] pVIX raw=${result.composite.toFixed(1)} smoothed=${smoothedComposite.toFixed(1)} regime=${smoothedRegime} | assets=${result.assets.length} snaps=${snapshots.length} (${sourceSummary})`,
      );
    } catch (err) {
      console.error("[collector] Tick failed:", err);
    }
  };

  const once = process.argv.includes("--once");
  await tick();

  if (!once) {
    console.log(`[collector] Polling every ${POLL_INTERVAL / 1000}s...`);
    const interval = setInterval(tick, POLL_INTERVAL);
    const shutdown = () => {
      console.log("[collector] Shutting down...");
      clearInterval(interval);
      closeDb();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } else {
    closeDb();
  }
}

// --- Mock data for demo mode ---

function generateMockSnapshots(timestamp: number): MarketSnapshot[] {
  const basePrices: Record<Asset, number> = {
    BTC: 71000, ETH: 2200, XRP: 1.33, BNB: 595, SOL: 82,
  };
  // Relative OI sizes per source (reflecting real-world distribution)
  const sourceWeights: Record<string, number> = {
    hyperliquid: 1.0,
    aster: 0.25,
    pacifica: 0.05,
  };
  const baseOiPerAsset: Record<Asset, number> = {
    BTC: 1500e6, ETH: 800e6, XRP: 60e6, BNB: 15e6, SOL: 250e6,
  };

  const snaps: MarketSnapshot[] = [];
  for (const asset of TRACKED_ASSETS) {
    const bp = basePrices[asset];
    for (const src of sources) {
      const srcW = sourceWeights[src.name] ?? 0.1;
      const noise = 1 + (Math.random() - 0.5) * 0.03;
      const price = bp * noise;
      const oi = baseOiPerAsset[asset] * srcW * (1 + (Math.random() - 0.5) * 0.15);
      snaps.push({
        asset,
        source: src.name,
        timestamp,
        oraclePrice: price,
        markPrice: price * (1 + (Math.random() - 0.5) * 0.002),
        fundingRate: (Math.random() - 0.4) * 30,
        openInterestUsd: oi,
        volume24hUsd: oi * (0.3 + Math.random() * 0.8),
        totalLiquidationFee: Math.random() * 250_000,
      });
    }
  }
  return snaps;
}

// --- Entry ---
const mode = process.argv.includes("--demo") ? "demo" : "live";
runCollection(mode).catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
