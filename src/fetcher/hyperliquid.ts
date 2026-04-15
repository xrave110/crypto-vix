// Hyperliquid perp market fetcher — public REST API, no key required
// Uses native fetch (NO axios)

import { TRACKED_ASSETS, type MarketSnapshot, type PerpSource, type Asset } from "../engine/types.js";

const HL_INFO_URL = "https://api.hyperliquid.xyz/info";

// Hyperliquid's universe maps our Asset names directly (BTC, ETH, XRP, BNB, SOL)
// No symbol translation needed

interface HlMeta {
  universe: Array<{ name: string; szDecimals: number; maxLeverage: number }>;
}

interface HlAssetCtx {
  funding: string; // hourly funding rate (decimal)
  openInterest: string; // in base asset units
  prevDayPx: string;
  dayNtlVlm: string; // 24h notional volume in USD
  premium: string;
  oraclePx: string; // USD
  markPx: string; // USD
  midPx: string;
  dayBaseVlm: string;
}

export class HyperliquidSource implements PerpSource {
  readonly name = "hyperliquid" as const;

  async fetchSnapshots(timestamp?: number): Promise<MarketSnapshot[]> {
    const res = await fetch(HL_INFO_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs" }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) throw new Error(`Hyperliquid API ${res.status}: ${res.statusText}`);

    const body = (await res.json()) as [HlMeta, HlAssetCtx[]];
    const [meta, ctxs] = body;

    const now = timestamp ?? Math.floor(Date.now() / 1000);
    const snapshots: MarketSnapshot[] = [];

    for (const asset of TRACKED_ASSETS) {
      const idx = meta.universe.findIndex((m) => m.name === asset);
      if (idx < 0) continue;

      const ctx = ctxs[idx];
      if (!ctx) continue;

      const oraclePx = parseFloat(ctx.oraclePx);
      const markPx = parseFloat(ctx.markPx);
      const oiBase = parseFloat(ctx.openInterest);
      const hourlyFunding = parseFloat(ctx.funding);
      const volumeUsd = parseFloat(ctx.dayNtlVlm);

      snapshots.push({
        asset: asset as Asset,
        source: this.name,
        timestamp: now,
        oraclePrice: oraclePx,
        markPrice: markPx,
        fundingRate: hourlyFunding * 24 * 365 * 100, // annualize to %
        openInterestUsd: oiBase * oraclePx,
        volume24hUsd: volumeUsd,
        totalLiquidationFee: 0, // not exposed by standard Hyperliquid API
      });
    }

    return snapshots;
  }
}
