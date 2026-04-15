import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import idlJson from "../../../target/idl/pvix.json";

export { BN };

export const PROGRAM_ID = new PublicKey(
  (import.meta.env.VITE_PROGRAM_ID as string | undefined) ||
    "926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz"
);

export const RPC_URL =
  (import.meta.env.VITE_SOLANA_RPC_URL as string | undefined) ||
  "https://api.devnet.solana.com";

export const COLLATERAL_MINT = new PublicKey(
  (import.meta.env.VITE_COLLATERAL_MINT as string | undefined) ||
    "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
);

export const API_URL = (
  (import.meta.env.VITE_API_URL as string | undefined) || ""
).replace(/\/$/, "");

if (typeof window !== "undefined") {
  console.log("[pvix] PROGRAM_ID =", PROGRAM_ID.toBase58());
  console.log("[pvix] COLLATERAL_MINT =", COLLATERAL_MINT.toBase58());
  console.log("[pvix] RPC_URL =", RPC_URL);
  console.log("[pvix] API_URL =", API_URL || "(relative /api via proxy)");
}

export function buildConnection(): Connection {
  return new Connection(RPC_URL, "confirmed");
}

export function buildProgram(connection: Connection, wallet: any): Program {
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  return new Program(idlJson as Idl, provider);
}

export function oraclePda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("oracle")], PROGRAM_ID)[0];
}

function idBuf(marketId: string | number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(marketId));
  return b;
}

export function marketPdas(marketId: string | number | bigint) {
  const id = idBuf(marketId);
  const [market] = PublicKey.findProgramAddressSync([Buffer.from("market"), id], PROGRAM_ID);
  const [yesMint] = PublicKey.findProgramAddressSync([Buffer.from("yes"), id], PROGRAM_ID);
  const [noMint] = PublicKey.findProgramAddressSync([Buffer.from("no"), id], PROGRAM_ID);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), id], PROGRAM_ID);
  return { market, yesMint, noMint, vault };
}

export const SIDE_HIGHER = 0;
export const SIDE_LOWER = 1;
export const SIDE_VOID = 2;
