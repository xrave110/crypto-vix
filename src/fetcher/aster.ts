// Aster DEX perp fetcher — public REST API (Binance-compatible), no key required
// Uses native fetch (NO axios)

import { TRACKED_ASSETS, type MarketSnapshot, type PerpSource, type Asset } from "../engine/types.js";

const ASTER_BASE = "https://fapi.asterdex.com/fapi/v1";

// Funding rate is 8-hour for Binance-style futures
const FUNDING_PERIODS_PER_YEAR = (365 * 24) / 8;

interface AsterPremium {
  symbol: string;
  markPrice: string;
  indexPrice: string;
  lastFundingRate: string;
  time: number;
}

interface AsterTicker {
  symbol: string;
  priceChangePercent: string;
  lastPrice: string;
  volume: string; // base asset volume
  quoteVolume: string; // USDT volume (24h)
}

interface AsterOi {
  symbol: string;
  openInterest: string; // base asset
  time: number;
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${ASTER_BASE}${path}`, {
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Aster API ${res.status}: ${res.statusText} on ${path}`);
  return res.json() as Promise<T>;
}

export class AsterSource implements PerpSource {
  readonly name = "aster" as const;

  async fetchSnapshots(timestamp?: number): Promise<MarketSnapshot[]> {
    const symbols = TRACKED_ASSETS.map((a) => `${a}USDT`);
    const now = timestamp ?? Math.floor(Date.now() / 1000);

    // Fetch premium index (mark/index/funding) for all at once
    const allPremium = await fetchJson<AsterPremium[]>(`/premiumIndex`);
    const premiumBySymbol = new Map(allPremium.map((p) => [p.symbol, p]));

    // Fetch tickers and OI in parallel per symbol
    const perSymbol = await Promise.all(
      symbols.map(async (sym) => {
        try {
          const [ticker, oi] = await Promise.all([
            fetchJson<AsterTicker>(`/ticker/24hr?symbol=${sym}`),
            fetchJson<AsterOi>(`/openInterest?symbol=${sym}`),
          ]);
          return { sym, ticker, oi };
        } catch (err) {
          console.error(`[aster] failed ${sym}:`, (err as Error).message);
          return null;
        }
      }),
    );

    const snapshots: MarketSnapshot[] = [];

    for (const entry of perSymbol) {
      if (!entry) continue;
      const { sym, ticker, oi } = entry;
      const asset = sym.replace("USDT", "") as Asset;
      const premium = premiumBySymbol.get(sym);
      if (!premium) continue;

      const markPx = parseFloat(premium.markPrice);
      const indexPx = parseFloat(premium.indexPrice);
      const oiBase = parseFloat(oi.openInterest);
      const fundingPerPeriod = parseFloat(premium.lastFundingRate);
      const quoteVolume = parseFloat(ticker.quoteVolume);

      snapshots.push({
        asset,
        source: this.name,
        timestamp: now,
        oraclePrice: indexPx,
        markPrice: markPx,
        fundingRate: fundingPerPeriod * FUNDING_PERIODS_PER_YEAR * 100, // annualize to %
        openInterestUsd: oiBase * indexPx,
        volume24hUsd: quoteVolume,
        totalLiquidationFee: 0, // not exposed by public API
      });
    }

    return snapshots;
  }
}
