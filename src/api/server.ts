import Fastify from "fastify";
import cors from "@fastify/cors";
import { getDb, closeDb } from "../db/schema.js";
import {
  getLatestPvix,
  getPvixHistory,
  getLatestPrices,
  getLatestSnapshots,
  getPriceHistory,
  getWeightedHistory,
  getSnapshots,
} from "../db/queries.js";

const PORT = parseInt(process.env.PORT ?? "3099", 10);

const app = Fastify({ logger: true });

await app.register(cors, { origin: true });

// Ensure DB is initialized
getDb();

// --- Routes ---

// GET /api/pvix — latest pVIX with per-market breakdown
app.get("/api/pvix", async () => {
  const pvix = getLatestPvix();
  if (!pvix) return { error: "No pVIX data yet. Run the collector first." };
  return pvix;
});

// GET /api/pvix/history?from=&to= — pVIX composite history
app.get<{ Querystring: { from?: string; to?: string } }>("/api/pvix/history", async (req) => {
  const now = Math.floor(Date.now() / 1000);
  const from = parseInt(req.query.from ?? String(now - 7 * 86400), 10);
  const to = parseInt(req.query.to ?? String(now), 10);
  return getPvixHistory(from, to);
});

// GET /api/prices — latest prices for all markets
app.get("/api/prices", async () => {
  return getLatestPrices();
});

// GET /api/prices/:symbol/history?from=&to= — price + volume history
app.get<{ Params: { symbol: string }; Querystring: { from?: string; to?: string } }>(
  "/api/prices/:symbol/history",
  async (req) => {
    const now = Math.floor(Date.now() / 1000);
    const from = parseInt(req.query.from ?? String(now - 7 * 86400), 10);
    const to = parseInt(req.query.to ?? String(now), 10);
    return getPriceHistory(req.params.symbol, from, to);
  },
);

// GET /api/markets — latest Drift market snapshots (OI, funding, volume, etc.)
app.get("/api/markets", async () => {
  return getLatestSnapshots();
});

// GET /api/markets/:symbol/history?from=&to=
app.get<{ Params: { symbol: string }; Querystring: { from?: string; to?: string } }>(
  "/api/markets/:symbol/history",
  async (req) => {
    const now = Math.floor(Date.now() / 1000);
    const from = parseInt(req.query.from ?? String(now - 7 * 86400), 10);
    const to = parseInt(req.query.to ?? String(now), 10);
    return getSnapshots(req.params.symbol, from, to);
  },
);

// GET /api/weighted/history?from=&to= — OI-weighted avg price & volume over time
app.get<{ Querystring: { from?: string; to?: string } }>("/api/weighted/history", async (req) => {
  const now = Math.floor(Date.now() / 1000);
  const from = parseInt(req.query.from ?? String(now - 7 * 86400), 10);
  const to = parseInt(req.query.to ?? String(now), 10);
  return getWeightedHistory(from, to);
});

// GET /api/dashboard — combined endpoint: latest pVIX + prices + market data
app.get("/api/dashboard", async () => {
  const pvix = getLatestPvix();
  const prices = getLatestPrices();
  const markets = getLatestSnapshots();

  // Merge prices and market data by symbol
  const merged = markets.map((m) => {
    const price = prices.find((p) => p.symbol === m.symbol);
    return {
      symbol: m.symbol,
      oraclePrice: m.oraclePrice,
      markPrice: m.markPrice,
      spotPrice: price?.price ?? m.oraclePrice,
      change24h: price?.change24h ?? 0,
      volume24h: price?.volume24h ?? m.volume24hUsd,
      driftVolume24h: m.volume24hUsd,
      openInterestUsd: m.openInterestUsd,
      fundingRate: m.fundingRate,
    };
  });

  return {
    pvix: pvix
      ? { composite: pvix.composite, regime: pvix.regime, timestamp: pvix.timestamp, factors: pvix.factors }
      : null,
    markets: merged,
  };
});

// --- Start ---

const shutdown = async () => {
  await app.close();
  closeDb();
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await app.listen({ port: PORT, host: "0.0.0.0" });
  console.log(`[api] pVIX API running on http://localhost:${PORT}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
