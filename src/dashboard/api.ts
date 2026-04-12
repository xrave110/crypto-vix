// API client — uses native fetch (NO axios)

const BASE = "/api";

export interface DashboardData {
  pvix: {
    composite: number;
    regime: string;
    timestamp: number;
    factors: Array<{
      symbol: string;
      f1Funding: number;
      f2OiAccel: number;
      f3Basis: number;
      f4Liquidation: number;
      f5RealizedVol: number;
      pvix: number;
      oiWeight: number;
    }>;
  } | null;
  markets: Array<{
    symbol: string;
    oraclePrice: number;
    markPrice: number;
    spotPrice: number;
    change24h: number;
    volume24h: number;
    driftVolume24h: number;
    openInterestUsd: number;
    fundingRate: number;
  }>;
}

export interface PvixHistoryPoint {
  timestamp: number;
  composite: number;
  regime: string;
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`API ${res.status}: ${res.statusText}`);
  return res.json();
}

export function fetchDashboard(): Promise<DashboardData> {
  return fetchJson("/dashboard");
}

export function fetchPvixHistory(days = 7): Promise<PvixHistoryPoint[]> {
  const now = Math.floor(Date.now() / 1000);
  const from = now - days * 86400;
  return fetchJson(`/pvix/history?from=${from}&to=${now}`);
}

export interface WeightedHistoryPoint {
  timestamp: number;
  weightedPrice: number;
  totalVolume: number;
  weightedVolume: number;
  totalOi: number;
}

export function fetchWeightedHistory(days = 7): Promise<WeightedHistoryPoint[]> {
  const now = Math.floor(Date.now() / 1000);
  const from = now - days * 86400;
  return fetchJson(`/weighted/history?from=${from}&to=${now}`);
}
