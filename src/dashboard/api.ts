// API client — uses native fetch (NO axios)

import { API_URL } from "./lib/anchor";

const BASE = `${API_URL}/api`;

export interface SourceSnapshot {
  source: string;
  oraclePrice: number;
  markPrice: number;
  fundingRate: number;
  openInterestUsd: number;
  volume24hUsd: number;
}

export interface AssetMarket {
  asset: string;
  spotPrice: number;
  change24h: number;
  spotVolume24h: number;
  perpVolume24h: number; // summed across perp sources
  openInterestUsd: number; // summed across perp sources
  oiWeightedPrice: number;
  oiWeightedMark: number;
  oiWeightedFunding: number;
  sources: SourceSnapshot[];
}

export interface DashboardData {
  pvix: {
    composite: number;        // raw, untouched
    compositeSmoothed: number; // EMA-smoothed (used for gauge / regime)
    regime: string;
    timestamp: number;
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
      warmup: number; // 1 if insufficient history
    }>;
  } | null;
  markets: AssetMarket[];
}

export interface PvixHistoryPoint {
  timestamp: number;
  composite: number;
  compositeSmoothed: number;
  regime: string;
}

export interface WeightedHistoryPoint {
  timestamp: number;
  weightedPrice: number;
  totalVolume: number;
  weightedVolume: number;
  totalOi: number;
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    signal: AbortSignal.timeout(10_000),
    headers: { "ngrok-skip-browser-warning": "true" },
  });
  if (!res.ok) throw new Error(`API ${res.status}: ${res.statusText}`);
  return res.json();
}

export function fetchDashboard(): Promise<DashboardData> {
  return fetchJson("/dashboard");
}

export function fetchPvixHistory(days = 7): Promise<PvixHistoryPoint[]> {
  const now = Math.floor(Date.now() / 1000);
  return fetchJson(`/pvix/history?from=${now - days * 86400}&to=${now}`);
}

export function fetchWeightedHistory(days = 7): Promise<WeightedHistoryPoint[]> {
  const now = Math.floor(Date.now() / 1000);
  return fetchJson(`/weighted/history?from=${now - days * 86400}&to=${now}`);
}
