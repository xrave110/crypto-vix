import { API_URL } from "./anchor";

export interface OnchainMarket {
  marketId: string;
  strikeBps: number;
  createdAt: number;
  expiry: number;
  settled: boolean;
  settlementCaptured: boolean;
  settlementPvix: number;
  winningSide: number;
  yesMint: string;
  noMint: string;
  vault: string;
  yesSupply: number;
  noSupply: number;
  totalCollateral: number;
  poolAfterFee: number;
  impliedYesProb: number | null;
  feeBps: number;
}

export interface PositionRow {
  market: OnchainMarket;
  yesBalance: number;
  noBalance: number;
  state: "trading-open" | "trading-closed" | "settled-winning" | "settled-losing" | "voided";
}

export async function fetchMarkets(): Promise<OnchainMarket[]> {
  const res = await fetch(`${API_URL}/api/bets/markets`, { headers: { "ngrok-skip-browser-warning": "true" } });
  if (!res.ok) throw new Error(`GET /api/bets/markets failed: ${res.status}`);
  const body = await res.json();
  return body.markets ?? [];
}

export async function fetchMarket(id: string): Promise<OnchainMarket> {
  const res = await fetch(`${API_URL}/api/bets/markets/${id}`, { headers: { "ngrok-skip-browser-warning": "true" } });
  if (!res.ok) throw new Error(`GET /api/bets/markets/${id} failed: ${res.status}`);
  return res.json();
}

export async function fetchPositions(wallet: string): Promise<PositionRow[]> {
  const res = await fetch(`${API_URL}/api/bets/positions/${wallet}`, { headers: { "ngrok-skip-browser-warning": "true" } });
  if (!res.ok) throw new Error(`GET positions failed: ${res.status}`);
  const body = await res.json();
  return body.positions ?? [];
}

export function computeOdds(m: OnchainMarket, extraYes = 0, extraNo = 0) {
  const yes = m.yesSupply + extraYes;
  const no = m.noSupply + extraNo;
  const total = yes + no;
  const impliedYes = total > 0 ? yes / total : null;
  const feeFactor = 1 - m.feeBps / 10_000;
  const yesMultiplier = yes > 0 && total > 0 ? (total * feeFactor) / yes : null;
  const noMultiplier = no > 0 && total > 0 ? (total * feeFactor) / no : null;
  return { impliedYes, yesMultiplier, noMultiplier };
}

export function regimeFromBps(bps: number): { label: string; color: string } {
  const pvix = bps / 100;
  if (pvix < 25) return { label: "low", color: "#10b981" };
  if (pvix < 45) return { label: "moderate", color: "#06b6d4" };
  if (pvix < 65) return { label: "elevated", color: "#f59e0b" };
  if (pvix < 80) return { label: "high", color: "#ef4444" };
  return { label: "extreme", color: "#991b1b" };
}

export function fmtCountdown(unixSec: number): string {
  const ms = unixSec * 1000 - Date.now();
  if (ms <= 0) return "expired";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
