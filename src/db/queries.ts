import { getDb } from "./schema.js";
import type { MarketSnapshot, MarketPrice, Asset, Source } from "../engine/types.js";

export function insertSnapshots(snaps: MarketSnapshot[]) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO market_snapshots (asset, source, timestamp, oracle_price, mark_price, funding_rate,
      open_interest_usd, volume_24h_usd, total_liquidation_fee)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const tx = db.transaction((items: MarketSnapshot[]) => {
    for (const s of items) {
      stmt.run(s.asset, s.source, s.timestamp, s.oraclePrice, s.markPrice,
        s.fundingRate, s.openInterestUsd, s.volume24hUsd, s.totalLiquidationFee);
    }
  });
  tx(snaps);
}

export function insertPrices(prices: MarketPrice[], timestamp: number) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO prices (asset, timestamp, price, change_24h, volume_24h)
    VALUES (?, ?, ?, ?, ?)
  `);
  const tx = db.transaction((items: MarketPrice[]) => {
    for (const p of items) stmt.run(p.asset, timestamp, p.price, p.change24h, p.volume24h);
  });
  tx(prices);
}

export function getPreviousSmoothedPvix(): number | null {
  const db = getDb();
  const row = db.prepare(`SELECT composite_smoothed FROM pvix_history ORDER BY timestamp DESC LIMIT 1`)
    .get() as { composite_smoothed: number } | undefined;
  return row?.composite_smoothed ?? null;
}

export function insertPvixResult(
  timestamp: number,
  composite: number,
  compositeSmoothed: number,
  regime: string,
  factors: Array<{
    asset: string;
    f1Funding: number;
    f2OiAccel: number;
    f3Basis: number;
    f4Liquidation: number;
    f5RealizedVol: number;
    f6Volume: number;
    pvix: number;
    oiWeight: number;
    totalOiUsd: number;
    warmup: boolean;
  }>,
) {
  const db = getDb();
  const tx = db.transaction(() => {
    const { lastInsertRowid } = db.prepare(
      `INSERT INTO pvix_history (timestamp, composite, composite_smoothed, regime) VALUES (?, ?, ?, ?)`,
    ).run(timestamp, composite, compositeSmoothed, regime);

    const stmt = db.prepare(`
      INSERT INTO pvix_asset_factors (pvix_history_id, asset, f1_funding, f2_oi_accel, f3_basis,
        f4_liquidation, f5_realized_vol, f6_volume, pvix, oi_weight, total_oi_usd, warmup)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const f of factors) {
      stmt.run(lastInsertRowid, f.asset, f.f1Funding, f.f2OiAccel, f.f3Basis,
        f.f4Liquidation, f.f5RealizedVol, f.f6Volume, f.pvix, f.oiWeight, f.totalOiUsd, f.warmup ? 1 : 0);
    }
  });
  tx();
}

// Query: snapshots for an asset across all sources within time range
export function getSnapshotsByAsset(asset: Asset, fromTs: number, toTs: number): MarketSnapshot[] {
  const db = getDb();
  return db.prepare(`
    SELECT asset, source, timestamp, oracle_price as oraclePrice, mark_price as markPrice,
      funding_rate as fundingRate, open_interest_usd as openInterestUsd,
      volume_24h_usd as volume24hUsd, total_liquidation_fee as totalLiquidationFee
    FROM market_snapshots
    WHERE asset = ? AND timestamp BETWEEN ? AND ?
    ORDER BY timestamp ASC
  `).all(asset, fromTs, toTs) as MarketSnapshot[];
}

// Query: latest snapshots across all sources and assets
export function getLatestSnapshots(): MarketSnapshot[] {
  const db = getDb();
  return db.prepare(`
    SELECT s.asset, s.source, s.timestamp, s.oracle_price as oraclePrice, s.mark_price as markPrice,
      s.funding_rate as fundingRate, s.open_interest_usd as openInterestUsd,
      s.volume_24h_usd as volume24hUsd, s.total_liquidation_fee as totalLiquidationFee
    FROM market_snapshots s
    INNER JOIN (
      SELECT asset, source, MAX(timestamp) as max_ts FROM market_snapshots GROUP BY asset, source
    ) latest ON s.asset = latest.asset AND s.source = latest.source AND s.timestamp = latest.max_ts
    ORDER BY s.open_interest_usd DESC
  `).all() as MarketSnapshot[];
}

// Query: pVIX history (raw + smoothed)
export function getPvixHistory(fromTs: number, toTs: number) {
  const db = getDb();
  return db.prepare(`
    SELECT timestamp, composite, composite_smoothed as compositeSmoothed, regime FROM pvix_history
    WHERE timestamp BETWEEN ? AND ?
    ORDER BY timestamp ASC
  `).all(fromTs, toTs) as Array<{ timestamp: number; composite: number; compositeSmoothed: number; regime: string }>;
}

// Query: latest pVIX with per-asset breakdown
export function getLatestPvix() {
  const db = getDb();
  const latest = db.prepare(`
    SELECT id, timestamp, composite, composite_smoothed as compositeSmoothed, regime
    FROM pvix_history ORDER BY timestamp DESC LIMIT 1
  `).get() as { id: number; timestamp: number; composite: number; compositeSmoothed: number; regime: string } | undefined;

  if (!latest) return null;

  const factors = db.prepare(`
    SELECT asset, f1_funding as f1Funding, f2_oi_accel as f2OiAccel, f3_basis as f3Basis,
      f4_liquidation as f4Liquidation, f5_realized_vol as f5RealizedVol, f6_volume as f6Volume,
      pvix, oi_weight as oiWeight, total_oi_usd as totalOiUsd, warmup
    FROM pvix_asset_factors WHERE pvix_history_id = ?
  `).all(latest.id);

  return { ...latest, factors };
}

// Query: latest prices
export function getLatestPrices() {
  const db = getDb();
  return db.prepare(`
    SELECT p.asset, p.price, p.change_24h as change24h, p.volume_24h as volume24h, p.timestamp
    FROM prices p
    INNER JOIN (
      SELECT asset, MAX(timestamp) as max_ts FROM prices GROUP BY asset
    ) latest ON p.asset = latest.asset AND p.timestamp = latest.max_ts
    ORDER BY p.volume_24h DESC
  `).all() as Array<MarketPrice & { timestamp: number }>;
}

// Query: OI-weighted average price and total volume over time (aggregated across sources)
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

// Query: latest snapshot per (asset, source) — used for forward-filling failed fetches
export function getLatestSnapshotPerAssetSource(): MarketSnapshot[] {
  const db = getDb();
  return db.prepare(`
    SELECT s.asset, s.source, s.timestamp, s.oracle_price as oraclePrice, s.mark_price as markPrice,
      s.funding_rate as fundingRate, s.open_interest_usd as openInterestUsd,
      s.volume_24h_usd as volume24hUsd, s.total_liquidation_fee as totalLiquidationFee
    FROM market_snapshots s
    INNER JOIN (
      SELECT asset, source, MAX(timestamp) as max_ts FROM market_snapshots GROUP BY asset, source
    ) latest ON s.asset = latest.asset AND s.source = latest.source AND s.timestamp = latest.max_ts
  `).all() as MarketSnapshot[];
}

// Query: latest per-source breakdown for an asset
export function getLatestSnapshotsByAsset(asset: Asset) {
  const db = getDb();
  return db.prepare(`
    SELECT s.asset, s.source, s.timestamp, s.oracle_price as oraclePrice, s.mark_price as markPrice,
      s.funding_rate as fundingRate, s.open_interest_usd as openInterestUsd,
      s.volume_24h_usd as volume24hUsd, s.total_liquidation_fee as totalLiquidationFee
    FROM market_snapshots s
    INNER JOIN (
      SELECT source, MAX(timestamp) as max_ts FROM market_snapshots WHERE asset = ? GROUP BY source
    ) latest ON s.source = latest.source AND s.timestamp = latest.max_ts
    WHERE s.asset = ?
  `).all(asset, asset) as MarketSnapshot[];
}
