// CoinGecko spot price fetcher — public API, no key required (optional key for higher limits)
// Uses native fetch (NO axios)

import { TRACKED_ASSETS, COINGECKO_IDS, type MarketPrice, type Asset } from "../engine/types.js";

const COINGECKO_API = "https://api.coingecko.com/api/v3";

export async function fetchSpotPrices(): Promise<MarketPrice[]> {
  const ids = Object.values(COINGECKO_IDS).join(",");
  const url = `${COINGECKO_API}/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_vol=true&include_24hr_change=true`;

  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) throw new Error(`CoinGecko API ${res.status}: ${res.statusText}`);

  const data = (await res.json()) as Record<
    string,
    { usd: number; usd_24h_vol: number; usd_24h_change: number }
  >;

  const prices: MarketPrice[] = [];
  for (const asset of TRACKED_ASSETS) {
    const id = COINGECKO_IDS[asset];
    const entry = data[id];
    if (!entry) continue;

    prices.push({
      asset: asset as Asset,
      price: entry.usd,
      change24h: entry.usd_24h_change ?? 0,
      volume24h: entry.usd_24h_vol ?? 0,
    });
  }

  return prices;
}

// Fallback: derive prices from perp snapshots (OI-weighted across sources)
export function pricesFromSnapshots(
  snapshots: Array<{ asset: Asset; oraclePrice: number; openInterestUsd: number; volume24hUsd: number }>,
): MarketPrice[] {
  const byAsset = new Map<Asset, { totalOi: number; oiWeightedPx: number; totalVol: number }>();

  for (const s of snapshots) {
    const cur = byAsset.get(s.asset) ?? { totalOi: 0, oiWeightedPx: 0, totalVol: 0 };
    cur.oiWeightedPx += s.oraclePrice * s.openInterestUsd;
    cur.totalOi += s.openInterestUsd;
    cur.totalVol += s.volume24hUsd;
    byAsset.set(s.asset, cur);
  }

  const prices: MarketPrice[] = [];
  for (const [asset, v] of byAsset) {
    prices.push({
      asset,
      price: v.totalOi > 0 ? v.oiWeightedPx / v.totalOi : 0,
      change24h: 0,
      volume24h: v.totalVol,
    });
  }
  return prices;
}
