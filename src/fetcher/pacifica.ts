// Pacifica (Solana) perp fetcher — public REST API, no key required
// Uses native fetch (NO axios)

import { TRACKED_ASSETS, type MarketSnapshot, type PerpSource, type Asset } from "../engine/types.js";

const PACIFICA_BASE = "https://api.pacifica.fi/api/v1";

// Pacifica uses hourly settlements/funding
const HOURLY_PERIODS_PER_YEAR = 24 * 365;

interface PacificaPrice {
  symbol: string;
  funding: string; // hourly rate
  mark: string;
  mid: string;
  oracle: string;
  open_interest: string; // base asset units
  timestamp: number; // ms
  volume_24h: string; // USD notional
  yesterday_price: string;
}

interface PacificaResp<T> {
  success: boolean;
  data: T;
}

export class PacificaSource implements PerpSource {
  readonly name = "pacifica" as const;

  async fetchSnapshots(timestamp?: number): Promise<MarketSnapshot[]> {
    const res = await fetch(`${PACIFICA_BASE}/info/prices`, {
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`Pacifica API ${res.status}: ${res.statusText}`);

    const body = (await res.json()) as PacificaResp<PacificaPrice[]>;
    if (!body.success) throw new Error("Pacifica API returned success=false");

    const now = timestamp ?? Math.floor(Date.now() / 1000);
    const snapshots: MarketSnapshot[] = [];

    for (const asset of TRACKED_ASSETS) {
      const p = body.data.find((m) => m.symbol === asset);
      if (!p) continue;

      const oracle = parseFloat(p.oracle);
      const mark = parseFloat(p.mark);
      const oiBase = parseFloat(p.open_interest);
      const hourlyFunding = parseFloat(p.funding);
      const volume = parseFloat(p.volume_24h);

      snapshots.push({
        asset: asset as Asset,
        source: this.name,
        timestamp: now,
        oraclePrice: oracle,
        markPrice: mark,
        fundingRate: hourlyFunding * HOURLY_PERIODS_PER_YEAR * 100, // annualize to %
        openInterestUsd: oiBase * oracle,
        volume24hUsd: volume,
        totalLiquidationFee: 0, // not exposed
      });
    }

    return snapshots;
  }
}
