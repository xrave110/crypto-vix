// Fetches spot prices + 24h volume from CoinGecko free API
// Uses native fetch — NO axios (compromised library, see niebezpiecznik.pl advisory)

import { TRACKED_MARKETS, type MarketPrice } from "../engine/types.js";

const COINGECKO_API = "https://api.coingecko.com/api/v3";

// Rate limit: ~10-30 req/min on free tier. We batch all IDs in one call.
export async function fetchPrices(): Promise<MarketPrice[]> {
  const ids = TRACKED_MARKETS.map((m) => m.coingeckoId).join(",");

  const url = `${COINGECKO_API}/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_vol=true&include_24hr_change=true`;

  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new Error(`CoinGecko API error: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as Record<
    string,
    { usd: number; usd_24h_vol: number; usd_24h_change: number }
  >;

  const prices: MarketPrice[] = [];

  for (const market of TRACKED_MARKETS) {
    const entry = data[market.coingeckoId];
    if (!entry) continue;

    prices.push({
      symbol: market.symbol,
      price: entry.usd,
      change24h: entry.usd_24h_change ?? 0,
      volume24h: entry.usd_24h_vol ?? 0,
    });
  }

  return prices;
}

// Fallback: fetch from Drift oracle prices directly (already in snapshots)
export function pricesFromSnapshots(
  snapshots: Array<{ symbol: string; oraclePrice: number; volume24hUsd: number }>,
): MarketPrice[] {
  return snapshots.map((s) => ({
    symbol: s.symbol,
    price: s.oraclePrice,
    change24h: 0,
    volume24h: s.volume24hUsd,
  }));
}
