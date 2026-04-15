// Tracked perp markets — top 5 by market cap
export const TRACKED_ASSETS = ["BTC", "ETH", "XRP", "BNB", "SOL"] as const;
export type Asset = (typeof TRACKED_ASSETS)[number];

// Data sources
export const SOURCES = ["hyperliquid", "aster", "pacifica"] as const;
export type Source = (typeof SOURCES)[number];

// CoinGecko IDs for spot price fallback
export const COINGECKO_IDS: Record<Asset, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  XRP: "ripple",
  BNB: "binancecoin",
  SOL: "solana",
};

// Raw snapshot from a single market on a single source
export interface MarketSnapshot {
  asset: Asset;
  source: Source;
  timestamp: number; // unix seconds
  oraclePrice: number; // USD (mark/oracle price from the source)
  markPrice: number; // USD
  fundingRate: number; // annualized %
  openInterestUsd: number;
  volume24hUsd: number;
  totalLiquidationFee: number; // cumulative (0 if not available)
}

// Computed factors for a single asset (aggregated across sources)
export interface AssetFactors {
  asset: Asset;
  f1Funding: number; // 0-100
  f2OiAccel: number;
  f3Basis: number;
  f4Liquidation: number;
  f5RealizedVol: number;
  f6Volume: number; // 0-100 — z-score of current volume vs historical
  pvix: number; // weighted composite 0-100
  totalOiUsd: number; // summed across sources
  warmup: boolean; // true when history too short for reliable pVIX
}

// Full pVIX computation result
export interface PVIXResult {
  timestamp: number;
  composite: number; // OI-weighted composite pVIX
  regime: "low" | "moderate" | "elevated" | "high" | "extreme";
  assets: AssetFactors[];
}

// Price + volume for display
export interface MarketPrice {
  asset: Asset;
  price: number;
  change24h: number; // %
  volume24h: number; // USD
}

// Factor weights (sum = 1.0)
// F4 liquidation DROPPED — public APIs don't expose liq fees, contributed only ~1% to variance
// Weight redistributed to F1/F2/F3 which carry the real signal
export const FACTOR_WEIGHTS = {
  funding: 0.30,
  oiAccel: 0.25,
  basis: 0.25,
  liquidation: 0.00, // decommissioned
  realizedVol: 0.10,
  volume: 0.10,
} as const;

// Minimum history length before pVIX is considered valid (avoids cold-start noise)
export const WARMUP_SAMPLES = 30;

// EMA smoothing factor for composite pVIX (0 = no update, 1 = no smoothing)
// 0.3 means each tick contributes 30%, previous smoothed value carries 70%
export const EMA_ALPHA = 0.3;

export function classifyRegime(pvix: number): PVIXResult["regime"] {
  if (pvix < 25) return "low";
  if (pvix < 45) return "moderate";
  if (pvix < 65) return "elevated";
  if (pvix < 80) return "high";
  return "extreme";
}

// Common interface any perp source must implement
// Accepts a shared timestamp so all snapshots from one tick group correctly
export interface PerpSource {
  readonly name: Source;
  fetchSnapshots(timestamp: number): Promise<MarketSnapshot[]>;
}
