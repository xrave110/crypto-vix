// Tracked perp markets on Drift
export const TRACKED_MARKETS = [
  { symbol: "SOL-PERP", driftIndex: 0, coingeckoId: "solana" },
  { symbol: "BTC-PERP", driftIndex: 1, coingeckoId: "bitcoin" },
  { symbol: "ETH-PERP", driftIndex: 2, coingeckoId: "ethereum" },
  { symbol: "APT-PERP", driftIndex: 3, coingeckoId: "aptos" },
  { symbol: "BONK-PERP", driftIndex: 4, coingeckoId: "bonk" },
  { symbol: "1MPEPE-PERP", driftIndex: 5, coingeckoId: "pepe" },
  { symbol: "DOGE-PERP", driftIndex: 6, coingeckoId: "dogecoin" },
  { symbol: "BNB-PERP", driftIndex: 7, coingeckoId: "binancecoin" },
  { symbol: "SUI-PERP", driftIndex: 8, coingeckoId: "sui" },
  { symbol: "WIF-PERP", driftIndex: 9, coingeckoId: "dogwifcoin" },
  { symbol: "JTO-PERP", driftIndex: 10, coingeckoId: "jito-governance-token" },
  { symbol: "AVAX-PERP", driftIndex: 11, coingeckoId: "avalanche-2" },
  { symbol: "LINK-PERP", driftIndex: 12, coingeckoId: "chainlink" },
  { symbol: "JUP-PERP", driftIndex: 13, coingeckoId: "jupiter-exchange-solana" },
  { symbol: "RNDR-PERP", driftIndex: 14, coingeckoId: "render-token" },
  { symbol: "TIA-PERP", driftIndex: 15, coingeckoId: "celestia" },
] as const;

export type MarketSymbol = (typeof TRACKED_MARKETS)[number]["symbol"];

// Raw snapshot from a single market at a point in time
export interface MarketSnapshot {
  symbol: MarketSymbol;
  timestamp: number; // unix seconds
  oraclePrice: number; // USD
  markPrice: number; // USD
  fundingRate: number; // annualized %
  openInterestUsd: number;
  volume24hUsd: number;
  totalLiquidationFee: number;
  baseAssetAmountLong: number;
  baseAssetAmountShort: number;
}

// Computed factors for a single market
export interface MarketFactors {
  symbol: MarketSymbol;
  f1Funding: number; // 0-100
  f2OiAccel: number;
  f3Basis: number;
  f4Liquidation: number;
  f5RealizedVol: number;
  pvix: number; // weighted composite 0-100
}

// Full pVIX computation result
export interface PVIXResult {
  timestamp: number;
  composite: number; // OI-weighted composite pVIX
  regime: "low" | "moderate" | "elevated" | "high" | "extreme";
  markets: MarketFactors[];
}

// Price + volume for display
export interface MarketPrice {
  symbol: string;
  price: number;
  change24h: number; // %
  volume24h: number; // USD
}

// Factor weights (sum = 1.0)
export const FACTOR_WEIGHTS = {
  funding: 0.30,
  oiAccel: 0.20,
  basis: 0.20,
  liquidation: 0.20,
  realizedVol: 0.10,
} as const;

export function classifyRegime(pvix: number): PVIXResult["regime"] {
  if (pvix < 25) return "low";
  if (pvix < 45) return "moderate";
  if (pvix < 65) return "elevated";
  if (pvix < 80) return "high";
  return "extreme";
}
