import type Database from "better-sqlite3";
import { getDb } from "./schema.js";
import type { MarketSnapshot, MarketPrice } from "../engine/types.js";

export function insertSnapshot(snap: MarketSnapshot) {
  const db = getDb();
  db.prepare(`
    INSERT INTO market_snapshots (symbol, timestamp, oracle_price, mark_price, funding_rate,
      open_interest_usd, volume_24h_usd, total_liquidation_fee, base_asset_amount_long, base_asset_amount_short)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    snap.symbol, snap.timestamp, snap.oraclePrice, snap.markPrice,
    snap.fundingRate, snap.openInterestUsd, snap.volume24hUsd,
    snap.totalLiquidationFee, snap.baseAssetAmountLong, snap.baseAssetAmountShort,
  );
}

export function insertSnapshots(snaps: MarketSnapshot[]) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO market_snapshots (symbol, timestamp, oracle_price, mark_price, funding_rate,
      open_interest_usd, volume_24h_usd, total_liquidation_fee, base_asset_amount_long, base_asset_amount_short)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const tx = db.transaction((items: MarketSnapshot[]) => {
    for (const s of items) {
      stmt.run(s.symbol, s.timestamp, s.oraclePrice, s.markPrice,
        s.fundingRate, s.openInterestUsd, s.volume24hUsd,
        s.totalLiquidationFee, s.baseAssetAmountLong, s.baseAssetAmountShort);
    }
  });
  tx(snaps);
}

export function insertPrices(prices: MarketPrice[], timestamp: number) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO prices (symbol, timestamp, price, change_24h, volume_24h)
    VALUES (?, ?, ?, ?, ?)
  `);
  const tx = db.transaction((items: MarketPrice[]) => {
    for (const p of items) {
      stmt.run(p.symbol, timestamp, p.price, p.change24h, p.volume24h);
    }
  });
  tx(prices);
}

export function insertPvixResult(
  timestamp: number,
  composite: number,
  regime: string,
  factors: Array<{
    symbol: string;
    f1Funding: number;
    f2OiAccel: number;
    f3Basis: number;
    f4Liquidation: number;
    f5RealizedVol: number;
    pvix: number;
    oiWeight: number;
  }>,
) {
  const db = getDb();
  const tx = db.transaction(() => {
    const { lastInsertRowid } = db.prepare(
      `INSERT INTO pvix_history (timestamp, composite, regime) VALUES (?, ?, ?)`,
    ).run(timestamp, composite, regime);

    const stmt = db.prepare(`
      INSERT INTO pvix_market_factors (pvix_history_id, symbol, f1_funding, f2_oi_accel, f3_basis, f4_liquidation, f5_realized_vol, pvix, oi_weight)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const f of factors) {
      stmt.run(lastInsertRowid, f.symbol, f.f1Funding, f.f2OiAccel, f.f3Basis, f.f4Liquidation, f.f5RealizedVol, f.pvix, f.oiWeight);
    }
  });
  tx();
}

// Query: get snapshots for a symbol within time range
export function getSnapshots(symbol: string, fromTs: number, toTs: number): MarketSnapshot[] {
  const db = getDb();
  return db.prepare(`
    SELECT symbol, timestamp, oracle_price as oraclePrice, mark_price as markPrice,
      funding_rate as fundingRate, open_interest_usd as openInterestUsd,
      volume_24h_usd as volume24hUsd, total_liquidation_fee as totalLiquidationFee,
      base_asset_amount_long as baseAssetAmountLong, base_asset_amount_short as baseAssetAmountShort
    FROM market_snapshots
    WHERE symbol = ? AND timestamp BETWEEN ? AND ?
    ORDER BY timestamp ASC
  `).all(symbol, fromTs, toTs) as MarketSnapshot[];
}

// Query: get latest snapshot per market
export function getLatestSnapshots(): MarketSnapshot[] {
  const db = getDb();
  return db.prepare(`
    SELECT s.symbol, s.timestamp, s.oracle_price as oraclePrice, s.mark_price as markPrice,
      s.funding_rate as fundingRate, s.open_interest_usd as openInterestUsd,
      s.volume_24h_usd as volume24hUsd, s.total_liquidation_fee as totalLiquidationFee,
      s.base_asset_amount_long as baseAssetAmountLong, s.base_asset_amount_short as baseAssetAmountShort
    FROM market_snapshots s
    INNER JOIN (
      SELECT symbol, MAX(timestamp) as max_ts FROM market_snapshots GROUP BY symbol
    ) latest ON s.symbol = latest.symbol AND s.timestamp = latest.max_ts
    ORDER BY s.open_interest_usd DESC
  `).all() as MarketSnapshot[];
}

// Query: pVIX history
export function getPvixHistory(fromTs: number, toTs: number) {
  const db = getDb();
  return db.prepare(`
    SELECT timestamp, composite, regime FROM pvix_history
    WHERE timestamp BETWEEN ? AND ?
    ORDER BY timestamp ASC
  `).all(fromTs, toTs) as Array<{ timestamp: number; composite: number; regime: string }>;
}

// Query: latest pVIX with per-market breakdown
export function getLatestPvix() {
  const db = getDb();
  const latest = db.prepare(`
    SELECT id, timestamp, composite, regime FROM pvix_history ORDER BY timestamp DESC LIMIT 1
  `).get() as { id: number; timestamp: number; composite: number; regime: string } | undefined;

  if (!latest) return null;

  const factors = db.prepare(`
    SELECT symbol, f1_funding as f1Funding, f2_oi_accel as f2OiAccel, f3_basis as f3Basis,
      f4_liquidation as f4Liquidation, f5_realized_vol as f5RealizedVol, pvix, oi_weight as oiWeight
    FROM pvix_market_factors WHERE pvix_history_id = ?
  `).all(latest.id);

  return { ...latest, factors };
}

// Query: latest prices
export function getLatestPrices() {
  const db = getDb();
  return db.prepare(`
    SELECT p.symbol, p.price, p.change_24h as change24h, p.volume_24h as volume24h, p.timestamp
    FROM prices p
    INNER JOIN (
      SELECT symbol, MAX(timestamp) as max_ts FROM prices GROUP BY symbol
    ) latest ON p.symbol = latest.symbol AND p.timestamp = latest.max_ts
    ORDER BY p.volume_24h DESC
  `).all() as Array<MarketPrice & { timestamp: number }>;
}

// Query: OI-weighted average price and volume over time
export function getWeightedHistory(fromTs: number, toTs: number) {
  const db = getDb();
  return db.prepare(`
    SELECT
      s.timestamp,
      SUM(s.oracle_price * s.open_interest_usd) / NULLIF(SUM(s.open_interest_usd), 0) as weightedPrice,
      SUM(s.volume_24h_usd) as totalVolume,
      SUM(s.volume_24h_usd * s.open_interest_usd) / NULLIF(SUM(s.open_interest_usd), 0) as weightedVolume,
      SUM(s.open_interest_usd) as totalOi
    FROM market_snapshots s
    WHERE s.timestamp BETWEEN ? AND ?
    GROUP BY s.timestamp
    ORDER BY s.timestamp ASC
  `).all(fromTs, toTs) as Array<{
    timestamp: number;
    weightedPrice: number;
    totalVolume: number;
    weightedVolume: number;
    totalOi: number;
  }>;
}

// Query: price history for a symbol
export function getPriceHistory(symbol: string, fromTs: number, toTs: number) {
  const db = getDb();
  return db.prepare(`
    SELECT timestamp, price, volume_24h as volume24h FROM prices
    WHERE symbol = ? AND timestamp BETWEEN ? AND ?
    ORDER BY timestamp ASC
  `).all(symbol, fromTs, toTs) as Array<{ timestamp: number; price: number; volume24h: number }>;
}
