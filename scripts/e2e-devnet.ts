import * as anchor from "@coral-xyz/anchor";
import { PublicKey, Keypair, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import {
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAccount,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { buildProgram, loadConfig, oraclePda } from "../src/onchain/client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function idBuf(id: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(id));
  return b;
}

function marketPdas(programId: PublicKey, marketId: number | bigint) {
  const id = idBuf(marketId);
  const [market] = PublicKey.findProgramAddressSync([Buffer.from("market"), id], programId);
  const [yesMint] = PublicKey.findProgramAddressSync([Buffer.from("yes"), id], programId);
  const [noMint] = PublicKey.findProgramAddressSync([Buffer.from("no"), id], programId);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), id], programId);
  return { market, yesMint, noMint, vault };
}

async function main() {
  const cfg = loadConfig();
  const program = buildProgram(cfg);
  const conn = program.provider.connection;
  const admin = cfg.admin;

  const marketId = Number(process.env.PVIX_E2E_MARKET_ID ?? Date.now() % 1_000_000);
  const strikeBps = 5000;
  const yesAmt = 100_000_000;
  const noAmt = 50_000_000;
  const expectedDurationSecs = Number(process.env.PVIX_E2E_DURATION_SECS ?? 15);
  const waitPaddingSecs = 5;

  console.log(`[e2e] rpc=${cfg.rpcUrl} program=${cfg.programId.toString()}`);
  console.log(`[e2e] admin=${admin.publicKey.toString()} marketId=${marketId}`);

  const oracle = oraclePda(cfg.programId);
  let oracleAcct = await conn.getAccountInfo(oracle);

  let collateralMint: PublicKey;
  let treasury: PublicKey;
  if (!oracleAcct) {
    console.log("[e2e] oracle not initialized, creating USDC-mock + treasury + init");
    collateralMint = await createMint(conn, admin, admin.publicKey, null, 6);
    treasury = Keypair.generate().publicKey;
    await program.methods
      .initialize(50, collateralMint, treasury)
      .accounts({
        oracle,
        authority: admin.publicKey,
        systemProgram: SystemProgram.programId,
      } as never)
      .rpc();
    console.log(`[e2e] initialized. collateralMint=${collateralMint}, treasury=${treasury}`);
  } else {
    const state = await program.account.oracleState.fetch(oracle);
    collateralMint = state.collateralMint;
    treasury = state.treasury;
    console.log(`[e2e] oracle exists. collateralMint=${collateralMint} treasury=${treasury}`);
  }

  const treasuryAta = (
    await getOrCreateAssociatedTokenAccount(conn, admin, collateralMint, treasury)
  ).address;

  const userA = Keypair.generate();
  const userB = Keypair.generate();
  console.log(`[e2e] funding two users with SOL + USDC-mock`);
  for (const u of [userA, userB]) {
    const sig = await conn.requestAirdrop(u.publicKey, 1_500_000_000);
    await conn.confirmTransaction(sig, "confirmed");
  }

  const userAUsdc = (
    await getOrCreateAssociatedTokenAccount(conn, admin, collateralMint, userA.publicKey)
  ).address;
  const userBUsdc = (
    await getOrCreateAssociatedTokenAccount(conn, admin, collateralMint, userB.publicKey)
  ).address;
  await mintTo(conn, admin, collateralMint, userAUsdc, admin, 1_000_000_000);
  await mintTo(conn, admin, collateralMint, userBUsdc, admin, 1_000_000_000);

  async function refreshOracle(bps: number) {
    try {
      await program.methods
        .updatePvix(bps, 1)
        .accounts({ oracle, authority: admin.publicKey } as never)
        .rpc();
      console.log(`[e2e] oracle refreshed to ${bps} bps`);
    } catch (e: any) {
      const code = e?.error?.errorCode?.code ?? "";
      if (code === "TooSoonToUpdate") {
        console.log("[e2e] oracle refresh skipped (rate-limit)");
      } else {
        throw e;
      }
    }
  }

  await refreshOracle(4237);

  const pdas = marketPdas(cfg.programId, marketId);
  console.log(`[e2e] creating market ${marketId} strike=${strikeBps} bps`);
  await program.methods
    .createMarket(new anchor.BN(marketId), strikeBps)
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

  const userAYes = (
    await getOrCreateAssociatedTokenAccount(conn, admin, pdas.yesMint, userA.publicKey)
  ).address;
  const userBNo = (
    await getOrCreateAssociatedTokenAccount(conn, admin, pdas.noMint, userB.publicKey)
  ).address;

  console.log(`[e2e] userA bets ${yesAmt / 1_000_000} USDC HIGHER`);
  await program.methods
    .placeBet(new anchor.BN(marketId), 0, new anchor.BN(yesAmt))
    .accounts({
      market: pdas.market,
      vault: pdas.vault,
      mintToIssue: pdas.yesMint,
      userTokenAccount: userAYes,
      userCollateralAccount: userAUsdc,
      user: userA.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    } as never)
    .signers([userA])
    .rpc();

  console.log(`[e2e] userB bets ${noAmt / 1_000_000} USDC LOWER`);
  await program.methods
    .placeBet(new anchor.BN(marketId), 1, new anchor.BN(noAmt))
    .accounts({
      market: pdas.market,
      vault: pdas.vault,
      mintToIssue: pdas.noMint,
      userTokenAccount: userBNo,
      userCollateralAccount: userBUsdc,
      user: userB.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    } as never)
    .signers([userB])
    .rpc();

  const preSettleWait = Math.max(expectedDurationSecs - 4, 2);
  console.log(`[e2e] waiting ${preSettleWait}s, then refresh oracle, then wait past expiry`);
  await sleep(preSettleWait * 1000);
  await refreshOracle(4237);
  await sleep((expectedDurationSecs - preSettleWait + waitPaddingSecs) * 1000);

  console.log(`[e2e] settling market`);
  await program.methods
    .settleMarket(new anchor.BN(marketId))
    .accounts({
      oracle,
      market: pdas.market,
      vault: pdas.vault,
      treasuryTokenAccount: treasuryAta,
      tokenProgram: TOKEN_PROGRAM_ID,
    } as never)
    .rpc();

  const market = await program.account.market.fetch(pdas.market);
  console.log(
    `[e2e] settled: winningSide=${market.winningSide} settlementPvix=${market.settlementPvix} poolAfterFee=${market.poolAfterFee.toNumber()}`
  );

  const winner = market.winningSide === 0 ? userA : userB;
  const winnerAta = market.winningSide === 0 ? userAYes : userBNo;
  const winnerUsdc = market.winningSide === 0 ? userAUsdc : userBUsdc;
  const winMint = market.winningSide === 0 ? pdas.yesMint : pdas.noMint;
  const winAmount = market.winningSide === 0 ? yesAmt : noAmt;
  const winSupply =
    market.winningSide === 0 ? market.yesSupply.toNumber() : market.noSupply.toNumber();
  const expectedPayout = Math.floor((winAmount * market.poolAfterFee.toNumber()) / winSupply);

  const usdcBefore = Number((await getAccount(conn, winnerUsdc)).amount);

  console.log(`[e2e] winner redeeming ${winAmount / 1_000_000} tokens`);
  await program.methods
    .redeem(new anchor.BN(marketId), new anchor.BN(winAmount))
    .accounts({
      market: pdas.market,
      vault: pdas.vault,
      burnMint: winMint,
      userTokenAccount: winnerAta,
      userCollateralAccount: winnerUsdc,
      user: winner.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    } as never)
    .signers([winner])
    .rpc();

  const usdcAfter = Number((await getAccount(conn, winnerUsdc)).amount);
  const actualPayout = usdcAfter - usdcBefore;
  console.log(`[e2e] payout expected=${expectedPayout} actual=${actualPayout}`);

  if (actualPayout !== expectedPayout) {
    throw new Error(`FAIL: payout mismatch (expected ${expectedPayout}, got ${actualPayout})`);
  }
  console.log(`[e2e] OK — full flow verified`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
