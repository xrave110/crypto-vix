import { PublicKey } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import Fastify from "fastify";
import { buildKeeperProgram, loadKeeperConfig, marketPdas, oraclePda } from "./client.js";

const SCAN_INTERVAL_MS = 5 * 60 * 1000;

// On-chain constants that mirror programs/pvix/src/lib.rs (production values).
const TRADING_BUFFER_SECS = 60 * 60;
const ORACLE_STALENESS_MAX = 2 * 60 * 60;
const VOID_GRACE_SECS = 24 * 60 * 60;

interface KeeperHealth {
  startedAt: number;
  lastScanAt: number;
  lastWorkAt: number;
  lastError: string | null;
  capturedCount: number;
  settledCount: number;
  voidedCount: number;
}

const health: KeeperHealth = {
  startedAt: Date.now(),
  lastScanAt: 0,
  lastWorkAt: 0,
  lastError: null,
  capturedCount: 0,
  settledCount: 0,
  voidedCount: 0,
};

async function scanOnce(): Promise<void> {
  const cfg = loadKeeperConfig();
  const program = buildKeeperProgram(cfg);
  const oraclePk = oraclePda(cfg.programId);

  const [oracleState, markets] = await Promise.all([
    program.account.oracleState.fetch(oraclePk),
    program.account.market.all(),
  ]);

  const nowSec = Math.floor(Date.now() / 1000);
  const oracleLastUpdated = Number(oracleState.lastUpdated);

  for (const { account: market, publicKey: marketPk } of markets) {
    if (market.settled) continue;

    const expiry = Number(market.expiry);
    const tradingClose = expiry - TRADING_BUFFER_SECS;
    const marketId = BigInt(market.marketId.toString());
    const pdas = marketPdas(cfg.programId, marketId);

    const captureMinFresh = tradingClose - ORACLE_STALENESS_MAX;
    const captureViable =
      oracleLastUpdated >= captureMinFresh && oracleLastUpdated <= tradingClose;

    if (!market.settlementCaptured && nowSec >= tradingClose && captureViable) {
      try {
        const sig = await program.methods
          .captureSettlement(market.marketId)
          .accounts({ oracle: oraclePk, market: pdas.market } as never)
          .rpc();
        console.log(`[keeper] captured market ${marketId} tx=${sig}`);
        health.capturedCount++;
        health.lastWorkAt = Date.now();
      } catch (e: unknown) {
        console.error(`[keeper] capture failed for market ${marketId}:`, errMsg(e));
      }
      continue;
    }

    if (market.settlementCaptured && nowSec >= expiry) {
      try {
        const treasuryAta = await getOrCreateAssociatedTokenAccount(
          program.provider.connection,
          cfg.keeper,
          oracleState.collateralMint,
          oracleState.treasury,
          true
        );
        const sig = await program.methods
          .settleMarket(market.marketId)
          .accounts({
            oracle: oraclePk,
            market: pdas.market,
            vault: pdas.vault,
            treasuryTokenAccount: treasuryAta.address,
            tokenProgram: TOKEN_PROGRAM_ID,
          } as never)
          .rpc();
        console.log(`[keeper] settled market ${marketId} tx=${sig}`);
        health.settledCount++;
        health.lastWorkAt = Date.now();
      } catch (e: unknown) {
        console.error(`[keeper] settle failed for market ${marketId}:`, errMsg(e));
      }
      continue;
    }

    const voidDeadline = expiry + VOID_GRACE_SECS;
    if (!market.settlementCaptured && nowSec >= voidDeadline && !captureViable) {
      try {
        const sig = await program.methods
          .voidMarket(market.marketId)
          .accounts({ oracle: oraclePk, market: pdas.market } as never)
          .rpc();
        console.log(`[keeper] voided market ${marketId} tx=${sig}`);
        health.voidedCount++;
        health.lastWorkAt = Date.now();
      } catch (e: unknown) {
        console.error(`[keeper] void failed for market ${marketId}:`, errMsg(e));
      }
    }
  }

  health.lastScanAt = Date.now();
}

function errMsg(e: unknown): string {
  if (typeof e === "object" && e && "message" in e) {
    return String((e as { message: unknown }).message);
  }
  return String(e);
}

async function startHealthServer(): Promise<void> {
  const port = Number(process.env.KEEPER_HEALTH_PORT ?? 3093);
  const app = Fastify({ logger: false });
  app.get("/health", async () => ({
    ok: true,
    ...health,
    staleScanMs: health.lastScanAt ? Date.now() - health.lastScanAt : null,
  }));
  await app.listen({ host: "0.0.0.0", port });
  console.log(`[keeper] health server on :${port}`);
}

async function main() {
  await startHealthServer();
  const once = process.argv.includes("--once");

  const runScan = async () => {
    try {
      await scanOnce();
      health.lastError = null;
    } catch (e: unknown) {
      health.lastError = errMsg(e);
      console.error("[keeper] scan failed:", health.lastError);
    }
  };

  await runScan();
  if (once) return;
  setInterval(runScan, SCAN_INTERVAL_MS);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
