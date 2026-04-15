import { PublicKey, Keypair, SystemProgram } from "@solana/web3.js";
import Database from "better-sqlite3";
import { mkdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildProgram, loadConfig, oraclePda, pvixToBps, regimeToU8 } from "../src/onchain/client.js";
import { getDb } from "../src/db/schema.js";
import { getLatestPvix } from "../src/db/queries.js";

async function main() {
  const cfg = loadConfig();
  const program = buildProgram(cfg);
  const pda = oraclePda(cfg.programId);
  const conn = program.provider.connection;

  console.log("rpc:     ", cfg.rpcUrl);
  console.log("program: ", cfg.programId.toString());
  console.log("admin:   ", cfg.admin.publicKey.toString());
  console.log("oracle:  ", pda.toString());

  const bal = await conn.getBalance(cfg.admin.publicKey);
  if (bal < 1e9) {
    console.log("airdropping 2 SOL to admin...");
    const sig = await conn.requestAirdrop(cfg.admin.publicKey, 2e9);
    await conn.confirmTransaction(sig, "confirmed");
  }

  const existing = await conn.getAccountInfo(pda);
  if (!existing) {
    console.log("initializing OracleState...");
    const fakeMint = Keypair.generate().publicKey;
    const fakeTreasury = Keypair.generate().publicKey;
    await program.methods
      .initialize(50, fakeMint, fakeTreasury)
      .accounts({
        oracle: pda,
        authority: cfg.admin.publicKey,
        systemProgram: SystemProgram.programId,
      } as never)
      .rpc();
  } else {
    console.log("OracleState already exists");
  }

  mkdirSync(resolve("data"), { recursive: true });
  const db = getDb();
  const ts = Math.floor(Date.now() / 1000);
  const testValue = 42.37;
  const testRegime = "moderate";
  db.prepare(
    `INSERT INTO pvix_history (timestamp, composite, composite_smoothed, regime) VALUES (?, ?, ?, ?)`
  ).run(ts, testValue, testValue, testRegime);
  console.log(`seeded pvix_history row: ${testValue} (${testRegime}) @ ${ts}`);

  const latest = getLatestPvix();
  if (!latest) throw new Error("DB read failed");

  const bps = pvixToBps(latest.compositeSmoothed);
  const regime = regimeToU8(latest.regime);

  const sig = await program.methods
    .updatePvix(bps, regime)
    .accounts({ oracle: pda, authority: cfg.admin.publicKey } as never)
    .rpc();
  console.log(`pushed: tx=${sig}`);

  const state = await program.account.oracleState.fetch(pda);
  console.log("on-chain current_pvix:", state.currentPvix, "regime:", state.regime);

  const expectedBps = pvixToBps(testValue);
  const expectedRegime = regimeToU8(testRegime);
  if (state.currentPvix !== expectedBps) {
    throw new Error(`FAIL: expected ${expectedBps} bps, got ${state.currentPvix}`);
  }
  if (state.regime !== expectedRegime) {
    throw new Error(`FAIL: expected regime ${expectedRegime}, got ${state.regime}`);
  }
  console.log(`OK: on-chain pvix matches DB (${expectedBps} bps, regime ${expectedRegime})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
