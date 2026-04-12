// Data collector service — polls Drift + CoinGecko, computes pVIX, stores to SQLite
// Usage:
//   SOLANA_RPC_URL=https://... tsx src/collector.ts          # poll every 60s
//   SOLANA_RPC_URL=https://... tsx src/collector.ts --once   # single run
//   tsx src/collector.ts --demo                              # demo mode with mock data

import { createDriftConnection, fetchDriftSnapshots, disconnectDrift } from "./fetcher/drift-client.js";
import { fetchPrices, pricesFromSnapshots } from "./fetcher/price-fetcher.js";
import { computePVIX } from "./engine/pvix-engine.js";
import { TRACKED_MARKETS, type MarketSnapshot, type MarketSymbol } from "./engine/types.js";
import { getDb, closeDb } from "./db/schema.js";
import { insertSnapshots, insertPrices, insertPvixResult, getSnapshots } from "./db/queries.js";

const RPC_URL = process.env.SOLANA_RPC_URL;
const POLL_INTERVAL = 60_000; // 60 seconds
const HISTORY_WINDOW = 30 * 24 * 3600; // 30 days in seconds

async function runCollection(mode: "live" | "demo") {
  console.log(`[collector] Starting in ${mode} mode`);

  let driftClient: Awaited<ReturnType<typeof createDriftConnection>>["driftClient"] | null = null;

  if (mode === "live") {
    if (!RPC_URL) {
      console.error("SOLANA_RPC_URL env var is required for live mode");
      process.exit(1);
    }
    console.log("[collector] Connecting to Drift...");
    const conn = await createDriftConnection(RPC_URL);
    driftClient = conn.driftClient;
    console.log("[collector] Connected to Drift");
  }

  // Ensure DB is initialized
  getDb();

  const tick = async () => {
    const now = Math.floor(Date.now() / 1000);
    console.log(`[collector] Tick at ${new Date().toISOString()}`);

    try {
      // 1. Fetch market snapshots
      let snapshots: MarketSnapshot[];
      if (mode === "live" && driftClient) {
        snapshots = await fetchDriftSnapshots(driftClient);
      } else {
        snapshots = generateMockSnapshots(now);
      }

      if (snapshots.length === 0) {
        console.warn("[collector] No snapshots fetched, skipping");
        return;
      }

      // 2. Store snapshots
      insertSnapshots(snapshots);

      // 3. Fetch and store prices
      try {
        const prices = mode === "live" ? await fetchPrices() : pricesFromSnapshots(snapshots);
        insertPrices(prices, now);
      } catch (err) {
        console.error("[collector] Price fetch failed, using oracle prices:", err);
        insertPrices(pricesFromSnapshots(snapshots), now);
      }

      // 4. Load historical data for pVIX computation
      const fromTs = now - HISTORY_WINDOW;
      const historicalMap = new Map<string, MarketSnapshot[]>();
      for (const market of TRACKED_MARKETS) {
        const hist = getSnapshots(market.symbol, fromTs, now);
        historicalMap.set(market.symbol, hist);
      }

      // 5. Compute pVIX
      const result = computePVIX(snapshots, historicalMap);

      // 6. Store pVIX result
      insertPvixResult(
        result.timestamp,
        result.composite,
        result.regime,
        result.markets.map((m) => ({
          ...m,
          oiWeight: (m as any).oiWeight ?? 0,
        })),
      );

      console.log(
        `[collector] pVIX=${result.composite.toFixed(1)} regime=${result.regime} markets=${result.markets.length}`,
      );
    } catch (err) {
      console.error("[collector] Tick failed:", err);
    }
  };

  // Run once?
  const once = process.argv.includes("--once");
  await tick();

  if (!once) {
    console.log(`[collector] Polling every ${POLL_INTERVAL / 1000}s...`);
    const interval = setInterval(tick, POLL_INTERVAL);

    const shutdown = async () => {
      console.log("[collector] Shutting down...");
      clearInterval(interval);
      if (driftClient) await disconnectDrift(driftClient);
      closeDb();
      process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } else {
    if (driftClient) await disconnectDrift(driftClient);
    closeDb();
  }
}

// --- Mock data for demo mode ---

function generateMockSnapshots(timestamp: number): MarketSnapshot[] {
  const basePrices: Record<string, number> = {
    "SOL-PERP": 185, "BTC-PERP": 88500, "ETH-PERP": 2050, "APT-PERP": 8.2,
    "BONK-PERP": 0.000019, "1MPEPE-PERP": 8.5, "DOGE-PERP": 0.175, "BNB-PERP": 610,
    "SUI-PERP": 3.65, "WIF-PERP": 0.55, "JTO-PERP": 2.8, "AVAX-PERP": 22,
    "LINK-PERP": 14.5, "JUP-PERP": 0.52, "RNDR-PERP": 5.2, "TIA-PERP": 3.8,
  };
  const baseOi: Record<string, number> = {
    "SOL-PERP": 320e6, "BTC-PERP": 450e6, "ETH-PERP": 280e6, "APT-PERP": 15e6,
    "BONK-PERP": 25e6, "1MPEPE-PERP": 18e6, "DOGE-PERP": 45e6, "BNB-PERP": 35e6,
    "SUI-PERP": 40e6, "WIF-PERP": 30e6, "JTO-PERP": 12e6, "AVAX-PERP": 20e6,
    "LINK-PERP": 25e6, "JUP-PERP": 35e6, "RNDR-PERP": 15e6, "TIA-PERP": 18e6,
  };

  return TRACKED_MARKETS.map((m) => {
    const bp = basePrices[m.symbol] ?? 10;
    const noise = 1 + (Math.random() - 0.5) * 0.04;
    const price = bp * noise;
    const markNoise = 1 + (Math.random() - 0.5) * 0.002;
    const oi = (baseOi[m.symbol] ?? 10e6) * (1 + (Math.random() - 0.5) * 0.1);
    return {
      symbol: m.symbol as MarketSymbol,
      timestamp,
      oraclePrice: price,
      markPrice: price * markNoise,
      fundingRate: (Math.random() - 0.3) * 40, // -12% to +28% annualized
      openInterestUsd: oi,
      volume24hUsd: oi * (0.3 + Math.random() * 0.7),
      totalLiquidationFee: Math.random() * 500_000,
      baseAssetAmountLong: oi / price * 0.55,
      baseAssetAmountShort: oi / price * 0.45,
    };
  });
}

// --- Entry point ---
const mode = process.argv.includes("--demo") || !RPC_URL ? "demo" : "live";
runCollection(mode).catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
