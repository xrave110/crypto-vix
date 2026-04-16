import pkg from "@coral-xyz/anchor";
const { BN } = pkg;
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotent,
  getAccount,
  getMint,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  buildProgram,
  faucetPda,
  faucetVaultPda,
  loadConfig,
  oraclePda,
} from "../src/onchain/client.js";

async function main() {
  const dripUsdc = Number(process.env.FAUCET_DRIP_USDC ?? "1");
  const cooldownSecs = Number(process.env.FAUCET_COOLDOWN_SECS ?? "3600");
  const fundUsdc = Number(process.env.FAUCET_FUND_USDC ?? "0");
  const forceClose = process.env.FAUCET_FORCE_CLOSE === "1";

  const cfg = loadConfig();
  const program = buildProgram(cfg);
  const conn = program.provider.connection;
  const faucet = faucetPda(cfg.programId);
  const vault = faucetVaultPda(cfg.programId);
  const oracle = oraclePda(cfg.programId);

  // Source of truth for the mint used by markets / bets:
  const oracleAcc = await (program.account as any).oracleState.fetch(oracle);
  const collateralMint: PublicKey = oracleAcc.collateralMint;
  console.log(`[faucet] oracle.collateral_mint: ${collateralMint.toBase58()}`);

  let existing = await (program.account as any).faucetState.fetchNullable(faucet);

  if (existing && !existing.collateralMint.equals(collateralMint)) {
    console.log(
      `[faucet] existing FaucetState is bound to WRONG mint ${existing.collateralMint.toBase58()}, expected ${collateralMint.toBase58()}`,
    );
    if (!forceClose) {
      console.error(
        "[faucet] refusing to close without FAUCET_FORCE_CLOSE=1. Re-run with FAUCET_FORCE_CLOSE=1 to close and re-init.",
      );
      process.exit(1);
    }

    // Need authority ATA for the OLD mint (so the close_faucet ix can drain any balance back)
    const oldAdminAta = await createAssociatedTokenAccountIdempotent(
      conn,
      cfg.admin,
      existing.collateralMint,
      cfg.admin.publicKey,
    );
    console.log(`[faucet] closing stale FaucetState → draining vault to ${oldAdminAta.toBase58()}`);
    const sig = await program.methods
      .closeFaucet()
      .accounts({
        faucet,
        faucetVault: vault,
        authorityTokenAccount: oldAdminAta,
        authority: cfg.admin.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
      } as never)
      .rpc();
    console.log(`[faucet] close tx: ${sig}`);
    existing = null;
  }

  if (existing) {
    console.log(
      `[faucet] already initialized — drip=${Number(existing.dripAmount) / 1e6} USDC, cooldown=${Number(existing.cooldownSecs)}s, claims=${Number(existing.totalClaims)}`,
    );
  } else {
    const dripAmount = new BN(Math.round(dripUsdc * 1e6));
    const cooldown = new BN(cooldownSecs);
    console.log(`[faucet] initializing: drip=${dripUsdc} USDC, cooldown=${cooldownSecs}s`);
    const sig = await program.methods
      .initFaucet(dripAmount, cooldown)
      .accounts({
        faucet,
        collateralMint,
        faucetVault: vault,
        authority: cfg.admin.publicKey,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
        rent: SYSVAR_RENT_PUBKEY,
      } as never)
      .rpc();
    console.log(`[faucet] init tx: ${sig}`);
  }

  if (fundUsdc > 0) {
    const adminAta = await createAssociatedTokenAccountIdempotent(
      conn,
      cfg.admin,
      collateralMint,
      cfg.admin.publicKey,
    );
    let adminAcc = await getAccount(conn, adminAta);
    let adminBalUi = Number(adminAcc.amount) / 1e6;
    console.log(`[faucet] admin ATA ${adminAta.toBase58()} balance: ${adminBalUi} USDC`);

    if (adminBalUi < fundUsdc) {
      const mintInfo = await getMint(conn, collateralMint);
      const mintAuthIsAdmin =
        mintInfo.mintAuthority && mintInfo.mintAuthority.equals(cfg.admin.publicKey);

      if (mintAuthIsAdmin) {
        const need = Math.ceil((fundUsdc - adminBalUi) * 1e6);
        console.log(`[faucet] admin is mint authority — minting ${need / 1e6} USDC into admin ATA`);
        const sig = await mintTo(
          conn,
          cfg.admin,
          collateralMint,
          adminAta,
          cfg.admin,
          need,
        );
        console.log(`[faucet] mintTo tx: ${sig}`);
        adminAcc = await getAccount(conn, adminAta);
        adminBalUi = Number(adminAcc.amount) / 1e6;
      } else {
        console.error(
          `[faucet] admin balance (${adminBalUi}) < ${fundUsdc} and admin is not the mint authority. Fund ${cfg.admin.publicKey.toBase58()} with ${collateralMint.toBase58()} manually, then re-run.`,
        );
        process.exit(1);
      }
    }

    const amount = new BN(Math.round(fundUsdc * 1e6));
    console.log(`[faucet] funding ${fundUsdc} USDC into faucet vault`);
    const sig = await program.methods
      .fundFaucet(amount)
      .accounts({
        faucet,
        faucetVault: vault,
        funderTokenAccount: adminAta,
        funder: cfg.admin.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
      } as never)
      .rpc();
    console.log(`[faucet] fund tx: ${sig}`);
  }

  const final = await (program.account as any).faucetState.fetch(faucet);
  const vaultBal = await conn.getTokenAccountBalance(vault).catch(() => null);
  console.log(
    `[faucet] state: mint=${final.collateralMint.toBase58()} drip=${Number(final.dripAmount) / 1e6} USDC, cooldown=${Number(final.cooldownSecs)}s, total_claims=${Number(final.totalClaims)}, vault_balance=${vaultBal ? vaultBal.value.uiAmountString : "?"} USDC`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
