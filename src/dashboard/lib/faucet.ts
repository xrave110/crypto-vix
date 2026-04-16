import { PublicKey } from "@solana/web3.js";
import { API_URL, PROGRAM_ID } from "./anchor";

export interface FaucetState {
  authority: string;
  collateralMint: string;
  vault: string;
  dripAmount: number;
  cooldownSecs: number;
  totalClaims: number;
  vaultBalance: number;
}

export interface FaucetClaimStatus {
  wallet: string;
  lastClaim: number;
  claimCount: number;
  cooldownSecs: number;
  nextClaimAt: number;
  ready: boolean;
}

const HEADERS = { "ngrok-skip-browser-warning": "true" };

export async function fetchFaucetState(): Promise<FaucetState | null> {
  const res = await fetch(`${API_URL}/api/faucet/state`, { headers: HEADERS });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GET /api/faucet/state failed: ${res.status}`);
  return res.json();
}

export async function fetchFaucetClaimStatus(wallet: string): Promise<FaucetClaimStatus | null> {
  const res = await fetch(`${API_URL}/api/faucet/claim/${wallet}`, { headers: HEADERS });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GET /api/faucet/claim failed: ${res.status}`);
  return res.json();
}

export function faucetPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("faucet")], PROGRAM_ID)[0];
}

export function faucetVaultPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("faucet_vault")], PROGRAM_ID)[0];
}

export function claimRecordPda(claimer: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("claim"), claimer.toBuffer()],
    PROGRAM_ID,
  )[0];
}

export function fmtCountdownSec(secs: number): string {
  if (secs <= 0) return "ready";
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}
