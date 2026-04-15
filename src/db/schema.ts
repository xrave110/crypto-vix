import Database from "better-sqlite3";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, "../../data/pvix.db");

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (_db) return _db;
  _db = new Database(DB_PATH);
  _db.pragma("journal_mode = WAL");
  _db.pragma("foreign_keys = ON");
  migrate(_db);
  return _db;
}

function migrate(db: Database.Database) {
  db.exec(`
    -- Raw market snapshots per (asset, source, timestamp)
    CREATE TABLE IF NOT EXISTS market_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset TEXT NOT NULL,
      source TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      oracle_price REAL NOT NULL,
      mark_price REAL NOT NULL,
      funding_rate REAL NOT NULL,
      open_interest_usd REAL NOT NULL,
      volume_24h_usd REAL NOT NULL,
      total_liquidation_fee REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_snapshots_asset_source_ts ON market_snapshots(asset, source, timestamp);
    CREATE INDEX IF NOT EXISTS idx_snapshots_asset_ts ON market_snapshots(asset, timestamp);
    CREATE INDEX IF NOT EXISTS idx_snapshots_ts ON market_snapshots(timestamp);

    -- Spot prices from CoinGecko (for display, charts, change24h)
    CREATE TABLE IF NOT EXISTS prices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      price REAL NOT NULL,
      change_24h REAL NOT NULL DEFAULT 0,
      volume_24h REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_prices_asset_ts ON prices(asset, timestamp);

    -- Computed pVIX values
    -- composite = raw pVIX from current factors
    -- composite_smoothed = EMA-smoothed pVIX (used for the gauge / regime)
    CREATE TABLE IF NOT EXISTS pvix_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp INTEGER NOT NULL,
      composite REAL NOT NULL,
      composite_smoothed REAL NOT NULL,
      regime TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pvix_ts ON pvix_history(timestamp);

    -- Per-asset pVIX factors (aggregated across sources)
    CREATE TABLE IF NOT EXISTS pvix_asset_factors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pvix_history_id INTEGER NOT NULL REFERENCES pvix_history(id),
      asset TEXT NOT NULL,
      f1_funding REAL NOT NULL,
      f2_oi_accel REAL NOT NULL,
      f3_basis REAL NOT NULL,
      f4_liquidation REAL NOT NULL,
      f5_realized_vol REAL NOT NULL,
      f6_volume REAL NOT NULL DEFAULT 25,
      pvix REAL NOT NULL,
      oi_weight REAL NOT NULL,
      total_oi_usd REAL NOT NULL,
      warmup INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_factors_pvix_id ON pvix_asset_factors(pvix_history_id);
  `);
}

export function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}
