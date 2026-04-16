import { AnchorProvider, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { IDL, type Pvix } from "./idl.js";

export interface OnchainConfig {
  rpcUrl: string;
  programId: PublicKey;
  admin: Keypair;
}

export function loadConfig(): OnchainConfig {
  const rpcUrl = process.env.PVIX_RPC_URL ?? "https://api.devnet.solana.com";
  const programIdStr = process.env.PVIX_PROGRAM_ID;
  const keypairPath = process.env.PVIX_ADMIN_KEYPAIR;

  if (!programIdStr) throw new Error("PVIX_PROGRAM_ID is required");
  if (!keypairPath) throw new Error("PVIX_ADMIN_KEYPAIR is required");

  const secret = JSON.parse(readFileSync(keypairPath, "utf8")) as number[];
  const admin = Keypair.fromSecretKey(Uint8Array.from(secret));

  return { rpcUrl, programId: new PublicKey(programIdStr), admin };
}

export function buildProgram(cfg: OnchainConfig): Program<Pvix> {
  const connection = new Connection(cfg.rpcUrl, "confirmed");
  const wallet = new Wallet(cfg.admin);
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  return new Program<Pvix>(IDL, provider);
}

export function oraclePda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("oracle")], programId)[0];
}

function marketIdBuf(marketId: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(marketId));
  return b;
}

export function marketPdas(programId: PublicKey, marketId: number | bigint) {
  const id = marketIdBuf(marketId);
  const [market] = PublicKey.findProgramAddressSync([Buffer.from("market"), id], programId);
  const [yesMint] = PublicKey.findProgramAddressSync([Buffer.from("yes"), id], programId);
  const [noMint] = PublicKey.findProgramAddressSync([Buffer.from("no"), id], programId);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), id], programId);
  return { market, yesMint, noMint, vault };
}

export function faucetPda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("faucet")], programId)[0];
}

export function faucetVaultPda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("faucet_vault")], programId)[0];
}

export function claimRecordPda(programId: PublicKey, claimer: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("claim"), claimer.toBuffer()],
    programId,
  )[0];
}

export interface KeeperConfig {
  rpcUrl: string;
  programId: PublicKey;
  keeper: Keypair;
}

export function loadKeeperConfig(): KeeperConfig {
  const rpcUrl =
    process.env.PVIX_KEEPER_RPC_URL ??
    process.env.PVIX_RPC_URL ??
    "https://api.devnet.solana.com";
  const programIdStr = process.env.PVIX_PROGRAM_ID;
  const keypairPath = process.env.PVIX_KEEPER_KEYPAIR;

  if (!programIdStr) throw new Error("PVIX_PROGRAM_ID is required");
  if (!keypairPath) throw new Error("PVIX_KEEPER_KEYPAIR is required");

  const secret = JSON.parse(readFileSync(keypairPath, "utf8")) as number[];
  const keeper = Keypair.fromSecretKey(Uint8Array.from(secret));

  return { rpcUrl, programId: new PublicKey(programIdStr), keeper };
}

export function buildKeeperProgram(cfg: KeeperConfig): Program<Pvix> {
  const connection = new Connection(cfg.rpcUrl, "confirmed");
  const wallet = new Wallet(cfg.keeper);
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  return new Program<Pvix>(IDL, provider);
}

let readonlyProgram: Program<Pvix> | null = null;

export function getReadonlyProgram(): Program<Pvix> {
  if (readonlyProgram) return readonlyProgram;
  const rpcUrl = process.env.PVIX_RPC_URL ?? "https://api.devnet.solana.com";
  const programIdStr = process.env.PVIX_PROGRAM_ID;
  if (!programIdStr) throw new Error("PVIX_PROGRAM_ID is required");
  const connection = new Connection(rpcUrl, "confirmed");
  const dummy = Keypair.generate();
  const provider = new AnchorProvider(connection, new Wallet(dummy), {
    commitment: "confirmed",
  });
  readonlyProgram = new Program<Pvix>(IDL, provider);
  return readonlyProgram;
}

export const REGIME_CODE: Record<string, number> = {
  low: 0,
  moderate: 1,
  elevated: 2,
  high: 3,
  extreme: 4,
};

export function regimeToU8(regime: string): number {
  const code = REGIME_CODE[regime];
  if (code === undefined) throw new Error(`Unknown regime: ${regime}`);
  return code;
}

export function pvixToBps(value: number): number {
  return Math.max(0, Math.min(65535, Math.round(value * 100)));
}
