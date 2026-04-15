import "dotenv/config";
import pkg from "@coral-xyz/anchor";
const { BN } = pkg;
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import {
  getOrCreateAssociatedTokenAccount,
  getMint,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { buildProgram, loadConfig, marketPdas, oraclePda } from "../src/onchain/client.js";

const SEED_USDC_PER_SIDE = 100_000_000; // 100 USDC (6 decimals)

async function main() {
  const cfg = loadConfig();
  const program = buildProgram(cfg);
  const conn = program.provider.connection;
  const admin = cfg.admin;
  const oracle = oraclePda(cfg.programId);

  const oracleState: any = await program.account.oracleState.fetch(oracle);
  const collateralMint: PublicKey = oracleState.collateralMint;

  // Default strike = current oracle pVIX (ATM). Allow override via CLI arg.
  const argStrike = process.argv.find((a) => a.startsWith("--strike="));
  const strikeBps = argStrike
    ? parseInt(argStrike.slice("--strike=".length), 10)
    : oracleState.currentPvix > 0
      ? oracleState.currentPvix
      : 4500;

  const marketId = Math.floor(Date.now() / 1000); // unique per second
  const pdas = marketPdas(cfg.programId, marketId);

  console.log(
    `[create] marketId=${marketId} strike=${strikeBps} bps (${(strikeBps / 100).toFixed(2)} pVIX) collateral=${collateralMint.toBase58()}`
  );

  await program.methods
    .createMarket(new BN(marketId), strikeBps)
    .accounts({
      oracle,
      authority: admin.publicKey,
      market: pdas.market,
      yesMint: pdas.yesMint,
      noMint: pdas.noMint,
      collateralMint,
      vault: pdas.vault,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
      rent: SYSVAR_RENT_PUBKEY,
    } as never)
    .rpc();
  console.log(`[create] market created`);

  // Ensure admin has USDC-mock + ATAs to seed both sides.
  const adminUsdc = await getOrCreateAssociatedTokenAccount(
    conn,
    admin,
    collateralMint,
    admin.publicKey
  );

  const adminBalance = Number(adminUsdc.amount);
  const needed = SEED_USDC_PER_SIDE * 2;
  if (adminBalance < needed) {
    const mintInfo = await getMint(conn, collateralMint);
    if (!mintInfo.mintAuthority?.equals(admin.publicKey)) {
      throw new Error(
        `admin is not mint authority for ${collateralMint.toBase58()}; cannot mint more USDC-mock`
      );
    }
    const toMint = needed - adminBalance;
    console.log(`[create] minting ${toMint / 1e6} USDC-mock to admin`);
    await mintTo(conn, admin, collateralMint, adminUsdc.address, admin, toMint);
  }

  const adminYes = await getOrCreateAssociatedTokenAccount(
    conn,
    admin,
    pdas.yesMint,
    admin.publicKey
  );
  const adminNo = await getOrCreateAssociatedTokenAccount(
    conn,
    admin,
    pdas.noMint,
    admin.publicKey
  );

  console.log(`[create] seeding ${SEED_USDC_PER_SIDE / 1e6} USDC YES`);
  await program.methods
    .placeBet(new BN(marketId), 0, new BN(SEED_USDC_PER_SIDE))
    .accounts({
      market: pdas.market,
      vault: pdas.vault,
      mintToIssue: pdas.yesMint,
      userTokenAccount: adminYes.address,
      userCollateralAccount: adminUsdc.address,
      user: admin.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    } as never)
    .rpc();

  console.log(`[create] seeding ${SEED_USDC_PER_SIDE / 1e6} USDC NO`);
  await program.methods
    .placeBet(new BN(marketId), 1, new BN(SEED_USDC_PER_SIDE))
    .accounts({
      market: pdas.market,
      vault: pdas.vault,
      mintToIssue: pdas.noMint,
      userTokenAccount: adminNo.address,
      userCollateralAccount: adminUsdc.address,
      user: admin.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    } as never)
    .rpc();

  console.log(`\n[create] ✅ market ${marketId} live with ${(SEED_USDC_PER_SIDE * 2) / 1e6} USDC seeded`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
