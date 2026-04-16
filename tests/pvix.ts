import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import {
  createMint,
  getMint,
  getAccount,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Pvix } from "../target/types/pvix";
import { expect } from "chai";
import Database from "better-sqlite3";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const REGIME_CODE: Record<string, number> = {
  low: 0,
  moderate: 1,
  elevated: 2,
  high: 3,
  extreme: 4,
};
const pvixToBps = (v: number) => Math.max(0, Math.min(65535, Math.round(v * 100)));
const regimeToU8 = (r: string) => {
  const c = REGIME_CODE[r];
  if (c === undefined) throw new Error(`Unknown regime: ${r}`);
  return c;
};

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

describe("pvix", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.Pvix as Program<Pvix>;
  const payer = (provider.wallet as anchor.Wallet).payer;

  const [oraclePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("oracle")],
    program.programId
  );
  let collateralMint: PublicKey;
  const treasury = Keypair.generate().publicKey;

  before(async () => {
    collateralMint = await createMint(
      provider.connection,
      payer,
      provider.wallet.publicKey,
      null,
      6
    );
  });

  describe("oracle", () => {
    it("initializes oracle state", async () => {
      await program.methods
        .initialize(50, collateralMint, treasury)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
          systemProgram: SystemProgram.programId,
        } as any)
        .rpc();

      const state = await program.account.oracleState.fetch(oraclePda);
      expect(state.authority.toString()).to.equal(provider.wallet.publicKey.toString());
      expect(state.feeBps).to.equal(50);
      expect(state.currentPvix).to.equal(0);
      expect(state.updateCount.toNumber()).to.equal(0);
      expect(state.collateralMint.toString()).to.equal(collateralMint.toString());
      expect(state.treasury.toString()).to.equal(treasury.toString());
    });

    it("pushes latest SQLite pVIX on-chain (Phase 3)", async () => {
      const dbPath = join(mkdtempSync(join(tmpdir(), "pvix-")), "test.db");
      const db = new Database(dbPath);
      db.exec(`
        CREATE TABLE pvix_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp INTEGER NOT NULL,
          composite REAL NOT NULL,
          composite_smoothed REAL NOT NULL,
          regime TEXT NOT NULL
        )
      `);

      const testValue = 42.37;
      const testRegime = "moderate";
      db.prepare(
        `INSERT INTO pvix_history (timestamp, composite, composite_smoothed, regime) VALUES (?, ?, ?, ?)`
      ).run(Math.floor(Date.now() / 1000), testValue, testValue, testRegime);

      const row = db
        .prepare(
          `SELECT composite_smoothed as cs, regime FROM pvix_history ORDER BY timestamp DESC LIMIT 1`
        )
        .get() as { cs: number; regime: string };

      const bps = pvixToBps(row.cs);
      const regime = regimeToU8(row.regime);

      await program.methods
        .updatePvix(bps, regime)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
        } as any)
        .rpc();

      const state = await program.account.oracleState.fetch(oraclePda);
      expect(state.currentPvix).to.equal(4237);
      expect(state.regime).to.equal(1);
      expect(state.updateCount.toNumber()).to.equal(1);

      db.close();
    });

    it("rejects update from non-authority", async () => {
      const impostor = Keypair.generate();
      const sig = await provider.connection.requestAirdrop(impostor.publicKey, 1_000_000_000);
      await provider.connection.confirmTransaction(sig, "confirmed");

      let threw = false;
      try {
        await program.methods
          .updatePvix(1000, 0)
          .accounts({
            oracle: oraclePda,
            authority: impostor.publicKey,
          } as any)
          .signers([impostor])
          .rpc();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/Unauthorized/);
      }
      expect(threw).to.be.true;
    });

    it("rejects update within 55min rate limit", async () => {
      let threw = false;
      try {
        await program.methods
          .updatePvix(5000, 3)
          .accounts({
            oracle: oraclePda,
            authority: provider.wallet.publicKey,
          } as any)
          .rpc();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/TooSoonToUpdate/);
      }
      expect(threw).to.be.true;
    });
  });

  describe("admin setters (Phase 7)", () => {
    it("admin sets fee to 250 bps", async () => {
      await program.methods
        .setFee(250)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
        } as any)
        .rpc();

      const state = await program.account.oracleState.fetch(oraclePda);
      expect(state.feeBps).to.equal(250);
    });

    it("rejects fee above MAX_FEE_BPS cap (500)", async () => {
      let threw = false;
      try {
        await program.methods
          .setFee(501)
          .accounts({
            oracle: oraclePda,
            authority: provider.wallet.publicKey,
          } as any)
          .rpc();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/FeeTooHigh/);
      }
      expect(threw).to.be.true;
    });

    it("rejects set_fee from non-authority", async () => {
      const impostor = Keypair.generate();
      const sig = await provider.connection.requestAirdrop(impostor.publicKey, 1_000_000_000);
      await provider.connection.confirmTransaction(sig, "confirmed");

      let threw = false;
      try {
        await program.methods
          .setFee(100)
          .accounts({
            oracle: oraclePda,
            authority: impostor.publicKey,
          } as any)
          .signers([impostor])
          .rpc();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/Unauthorized/);
      }
      expect(threw).to.be.true;
    });

    after(async () => {
      // restore fee to original 50 bps used by later tests
      await program.methods
        .setFee(50)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
        } as any)
        .rpc();
    });

    it("admin rotates treasury pubkey", async () => {
      const newTreasury = Keypair.generate().publicKey;
      await program.methods
        .setTreasury(newTreasury)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
        } as any)
        .rpc();

      const state = await program.account.oracleState.fetch(oraclePda);
      expect(state.treasury.toBase58()).to.equal(newTreasury.toBase58());

      // restore original treasury so later settlement tests still work
      await program.methods
        .setTreasury(treasury)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
        } as any)
        .rpc();
    });

    it("rejects set_treasury from non-authority", async () => {
      const impostor = Keypair.generate();
      const sig = await provider.connection.requestAirdrop(impostor.publicKey, 1_000_000_000);
      await provider.connection.confirmTransaction(sig, "confirmed");

      let threw = false;
      try {
        await program.methods
          .setTreasury(impostor.publicKey)
          .accounts({
            oracle: oraclePda,
            authority: impostor.publicKey,
          } as any)
          .signers([impostor])
          .rpc();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/Unauthorized/);
      }
      expect(threw).to.be.true;
    });
  });

  describe("markets (Phase 4)", () => {
    const marketId = 1;
    const strikeBps = 5000;
    let pdas: ReturnType<typeof marketPdas>;

    before(() => {
      pdas = marketPdas(program.programId, marketId);
    });

    it("admin creates a market with YES/NO mints and vault", async () => {
      await program.methods
        .createMarket(new anchor.BN(marketId), strikeBps)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
          market: pdas.market,
          yesMint: pdas.yesMint,
          noMint: pdas.noMint,
          collateralMint,
          vault: pdas.vault,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
          rent: SYSVAR_RENT_PUBKEY,
        } as any)
        .rpc();

      const market = await program.account.market.fetch(pdas.market);
      expect(market.marketId.toNumber()).to.equal(marketId);
      expect(market.strikeBps).to.equal(strikeBps);
      expect(market.settled).to.equal(false);
      expect(market.yesSupply.toNumber()).to.equal(0);
      expect(market.noSupply.toNumber()).to.equal(0);
      expect(market.totalCollateral.toNumber()).to.equal(0);
      expect(market.expiry.toNumber()).to.be.greaterThan(market.createdAt.toNumber());
      expect(market.yesMint.toString()).to.equal(pdas.yesMint.toString());
      expect(market.noMint.toString()).to.equal(pdas.noMint.toString());
      expect(market.vault.toString()).to.equal(pdas.vault.toString());

      const yesMintInfo = await getMint(provider.connection, pdas.yesMint);
      const noMintInfo = await getMint(provider.connection, pdas.noMint);
      expect(yesMintInfo.decimals).to.equal(6);
      expect(noMintInfo.decimals).to.equal(6);
      expect(yesMintInfo.supply).to.equal(0n);
      expect(noMintInfo.supply).to.equal(0n);
      expect(yesMintInfo.mintAuthority?.toString()).to.equal(pdas.market.toString());
      expect(noMintInfo.mintAuthority?.toString()).to.equal(pdas.market.toString());

      const vaultAcct = await getAccount(provider.connection, pdas.vault);
      expect(vaultAcct.mint.toString()).to.equal(collateralMint.toString());
      expect(vaultAcct.owner.toString()).to.equal(pdas.market.toString());
      expect(vaultAcct.amount).to.equal(0n);
    });

    it("rejects create_market from non-admin", async () => {
      const impostor = Keypair.generate();
      const sig = await provider.connection.requestAirdrop(impostor.publicKey, 2_000_000_000);
      await provider.connection.confirmTransaction(sig, "confirmed");

      const otherId = 2;
      const other = marketPdas(program.programId, otherId);

      let threw = false;
      try {
        await program.methods
          .createMarket(new anchor.BN(otherId), strikeBps)
          .accounts({
            oracle: oraclePda,
            authority: impostor.publicKey,
            market: other.market,
            yesMint: other.yesMint,
            noMint: other.noMint,
            collateralMint,
            vault: other.vault,
            systemProgram: SystemProgram.programId,
            tokenProgram: TOKEN_PROGRAM_ID,
            rent: SYSVAR_RENT_PUBKEY,
          } as any)
          .signers([impostor])
          .rpc();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/Unauthorized/);
      }
      expect(threw).to.be.true;

      const acct = await provider.connection.getAccountInfo(other.market);
      expect(acct).to.equal(null);
    });

    it("rejects duplicate market_id", async () => {
      let threw = false;
      try {
        await program.methods
          .createMarket(new anchor.BN(marketId), strikeBps)
          .accounts({
            oracle: oraclePda,
            authority: provider.wallet.publicKey,
            market: pdas.market,
            yesMint: pdas.yesMint,
            noMint: pdas.noMint,
            collateralMint,
            vault: pdas.vault,
            systemProgram: SystemProgram.programId,
            tokenProgram: TOKEN_PROGRAM_ID,
            rent: SYSVAR_RENT_PUBKEY,
          } as any)
          .rpc();
      } catch (e: any) {
        threw = true;
      }
      expect(threw, "expected duplicate market_id to be rejected").to.be.true;
    });

    describe("betting (Phase 5)", () => {
      const user = Keypair.generate();
      let userCollateralAta: PublicKey;
      let userYesAta: PublicKey;
      let userNoAta: PublicKey;
      const YES_AMOUNT = 100_000_000;
      const NO_AMOUNT = 50_000_000;
      const FUND_AMOUNT = 1_000_000_000;

      before(async () => {
        const sig = await provider.connection.requestAirdrop(user.publicKey, 5_000_000_000);
        await provider.connection.confirmTransaction(sig, "confirmed");

        userCollateralAta = (
          await getOrCreateAssociatedTokenAccount(
            provider.connection,
            payer,
            collateralMint,
            user.publicKey
          )
        ).address;
        await mintTo(
          provider.connection,
          payer,
          collateralMint,
          userCollateralAta,
          payer,
          FUND_AMOUNT
        );

        userYesAta = (
          await getOrCreateAssociatedTokenAccount(
            provider.connection,
            payer,
            pdas.yesMint,
            user.publicKey
          )
        ).address;
        userNoAta = (
          await getOrCreateAssociatedTokenAccount(
            provider.connection,
            payer,
            pdas.noMint,
            user.publicKey
          )
        ).address;
      });

      it("places a YES bet: locks collateral + mints YES 1:1", async () => {
        await program.methods
          .placeBet(new anchor.BN(marketId), 0, new anchor.BN(YES_AMOUNT))
          .accounts({
            market: pdas.market,
            vault: pdas.vault,
            mintToIssue: pdas.yesMint,
            userTokenAccount: userYesAta,
            userCollateralAccount: userCollateralAta,
            user: user.publicKey,
            tokenProgram: TOKEN_PROGRAM_ID,
          } as any)
          .signers([user])
          .rpc();

        const market = await program.account.market.fetch(pdas.market);
        expect(market.yesSupply.toNumber()).to.equal(YES_AMOUNT);
        expect(market.noSupply.toNumber()).to.equal(0);
        expect(market.totalCollateral.toNumber()).to.equal(YES_AMOUNT);

        const vault = await getAccount(provider.connection, pdas.vault);
        expect(Number(vault.amount)).to.equal(YES_AMOUNT);

        const userYes = await getAccount(provider.connection, userYesAta);
        expect(Number(userYes.amount)).to.equal(YES_AMOUNT);

        const userUsdc = await getAccount(provider.connection, userCollateralAta);
        expect(Number(userUsdc.amount)).to.equal(FUND_AMOUNT - YES_AMOUNT);
      });

      it("places a NO bet: updates no_supply and total_collateral", async () => {
        await program.methods
          .placeBet(new anchor.BN(marketId), 1, new anchor.BN(NO_AMOUNT))
          .accounts({
            market: pdas.market,
            vault: pdas.vault,
            mintToIssue: pdas.noMint,
            userTokenAccount: userNoAta,
            userCollateralAccount: userCollateralAta,
            user: user.publicKey,
            tokenProgram: TOKEN_PROGRAM_ID,
          } as any)
          .signers([user])
          .rpc();

        const market = await program.account.market.fetch(pdas.market);
        expect(market.yesSupply.toNumber()).to.equal(YES_AMOUNT);
        expect(market.noSupply.toNumber()).to.equal(NO_AMOUNT);
        expect(market.totalCollateral.toNumber()).to.equal(YES_AMOUNT + NO_AMOUNT);

        const vault = await getAccount(provider.connection, pdas.vault);
        expect(Number(vault.amount)).to.equal(YES_AMOUNT + NO_AMOUNT);

        const userNo = await getAccount(provider.connection, userNoAta);
        expect(Number(userNo.amount)).to.equal(NO_AMOUNT);
      });

      it("rejects mismatched mint and side (side=HIGHER but NO mint passed)", async () => {
        let threw = false;
        try {
          await program.methods
            .placeBet(new anchor.BN(marketId), 0, new anchor.BN(1_000_000))
            .accounts({
              market: pdas.market,
              vault: pdas.vault,
              mintToIssue: pdas.noMint,
              userTokenAccount: userNoAta,
              userCollateralAccount: userCollateralAta,
              user: user.publicKey,
              tokenProgram: TOKEN_PROGRAM_ID,
            } as any)
            .signers([user])
            .rpc();
        } catch (e: any) {
          threw = true;
          expect(e.toString()).to.match(/WrongSide/);
        }
        expect(threw).to.be.true;
      });

      it("rejects invalid side value (side=2)", async () => {
        let threw = false;
        try {
          await program.methods
            .placeBet(new anchor.BN(marketId), 2, new anchor.BN(1_000_000))
            .accounts({
              market: pdas.market,
              vault: pdas.vault,
              mintToIssue: pdas.yesMint,
              userTokenAccount: userYesAta,
              userCollateralAccount: userCollateralAta,
              user: user.publicKey,
              tokenProgram: TOKEN_PROGRAM_ID,
            } as any)
            .signers([user])
            .rpc();
        } catch (e: any) {
          threw = true;
          expect(e.toString()).to.match(/WrongSide/);
        }
        expect(threw).to.be.true;
      });

      it("rejects zero-amount bets", async () => {
        let threw = false;
        try {
          await program.methods
            .placeBet(new anchor.BN(marketId), 0, new anchor.BN(0))
            .accounts({
              market: pdas.market,
              vault: pdas.vault,
              mintToIssue: pdas.yesMint,
              userTokenAccount: userYesAta,
              userCollateralAccount: userCollateralAta,
              user: user.publicKey,
              tokenProgram: TOKEN_PROGRAM_ID,
            } as any)
            .signers([user])
            .rpc();
        } catch (e: any) {
          threw = true;
          expect(e.toString()).to.match(/WrongSide/);
        }
        expect(threw).to.be.true;
      });
    });
  });

  describe("settlement + redeem (Phase 6)", () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let treasuryAta: PublicKey;
    const settler = Keypair.generate();
    let settlerUsdc: PublicKey;

    before(async () => {
      treasuryAta = (
        await getOrCreateAssociatedTokenAccount(
          provider.connection,
          payer,
          collateralMint,
          treasury
        )
      ).address;

      const sig = await provider.connection.requestAirdrop(settler.publicKey, 5_000_000_000);
      await provider.connection.confirmTransaction(sig, "confirmed");

      settlerUsdc = (
        await getOrCreateAssociatedTokenAccount(
          provider.connection,
          payer,
          collateralMint,
          settler.publicKey
        )
      ).address;
      await mintTo(
        provider.connection,
        payer,
        collateralMint,
        settlerUsdc,
        payer,
        2_000_000_000
      );
    });

    async function makeMarket(marketId: number, strikeBps: number) {
      const p = marketPdas(program.programId, marketId);
      await program.methods
        .createMarket(new anchor.BN(marketId), strikeBps)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
          market: p.market,
          yesMint: p.yesMint,
          noMint: p.noMint,
          collateralMint,
          vault: p.vault,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
          rent: SYSVAR_RENT_PUBKEY,
        } as any)
        .rpc();
      const yesAta = (
        await getOrCreateAssociatedTokenAccount(
          provider.connection,
          payer,
          p.yesMint,
          settler.publicKey
        )
      ).address;
      const noAta = (
        await getOrCreateAssociatedTokenAccount(
          provider.connection,
          payer,
          p.noMint,
          settler.publicKey
        )
      ).address;
      return { p, yesAta, noAta };
    }

    async function placeBetOn(
      marketId: number,
      p: ReturnType<typeof marketPdas>,
      side: 0 | 1,
      amount: number,
      userAta: PublicKey
    ) {
      const mint = side === 0 ? p.yesMint : p.noMint;
      await program.methods
        .placeBet(new anchor.BN(marketId), side, new anchor.BN(amount))
        .accounts({
          market: p.market,
          vault: p.vault,
          mintToIssue: mint,
          userTokenAccount: userAta,
          userCollateralAccount: settlerUsdc,
          user: settler.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .signers([settler])
        .rpc();
    }

    async function refreshOracle(bps: number, regime: number) {
      await program.methods
        .updatePvix(bps, regime)
        .accounts({
          oracle: oraclePda,
          authority: provider.wallet.publicKey,
        } as any)
        .rpc();
    }

    async function captureSettle(marketId: number, p: ReturnType<typeof marketPdas>) {
      await program.methods
        .captureSettlement(new anchor.BN(marketId))
        .accounts({
          oracle: oraclePda,
          market: p.market,
        } as any)
        .rpc();
    }

    async function voidMarket(marketId: number, p: ReturnType<typeof marketPdas>) {
      await program.methods
        .voidMarket(new anchor.BN(marketId))
        .accounts({
          oracle: oraclePda,
          market: p.market,
        } as any)
        .rpc();
    }

    it("rejects capture when oracle is stale", async function () {
      this.timeout(60_000);
      const marketId = 100;
      const { p } = await makeMarket(marketId, 5000);

      // trading_close = expiry - 3 = t+12. Wait past it without refreshing oracle.
      // Oracle last_updated is from earlier tests (far earlier than window).
      await sleep(13_000);

      let threw = false;
      try {
        await captureSettle(marketId, p);
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/StaleOracle/);
      }
      expect(threw, "capture should fail when oracle is stale").to.be.true;
    });

    it("rejects settle when settlement not captured", async function () {
      this.timeout(60_000);
      const marketId = 110;
      const { p } = await makeMarket(marketId, 5000);

      await sleep(17_000);

      let threw = false;
      try {
        await program.methods
          .settleMarket(new anchor.BN(marketId))
          .accounts({
            oracle: oraclePda,
            market: p.market,
            vault: p.vault,
            treasuryTokenAccount: treasuryAta,
            tokenProgram: TOKEN_PROGRAM_ID,
          } as any)
          .rpc();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/NotCaptured/);
      }
      expect(threw, "settle without capture should fail").to.be.true;
    });

    it("settles LOWER-wins market, redeems pro-rata, rejects losing YES", async function () {
      this.timeout(90_000);
      await refreshOracle(4237, 1);

      const marketId = 101;
      const YES_AMT = 100_000_000;
      const NO_AMT = 50_000_000;
      const FEE_BPS = 50;

      const { p, yesAta, noAta } = await makeMarket(marketId, 5000);
      await placeBetOn(marketId, p, 0, YES_AMT, yesAta);
      await placeBetOn(marketId, p, 1, NO_AMT, noAta);

      await sleep(9_000);
      await refreshOracle(4237, 1);
      // last_updated now ~t+9, trading_close ~t+12 — capture window [7,12].
      await sleep(4_000);
      await captureSettle(marketId, p);
      await sleep(4_000);

      const treasuryBefore = Number(
        (await getAccount(provider.connection, treasuryAta)).amount
      );
      const userUsdcBefore = Number(
        (await getAccount(provider.connection, settlerUsdc)).amount
      );

      await program.methods
        .settleMarket(new anchor.BN(marketId))
        .accounts({
          oracle: oraclePda,
          market: p.market,
          vault: p.vault,
          treasuryTokenAccount: treasuryAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      const market = await program.account.market.fetch(p.market);
      expect(market.settled).to.be.true;
      expect(market.winningSide).to.equal(1);
      expect(market.settlementPvix).to.equal(4237);

      const expectedFee = Math.floor(((YES_AMT + NO_AMT) * FEE_BPS) / 10_000);
      const expectedPool = YES_AMT + NO_AMT - expectedFee;
      expect(market.poolAfterFee.toNumber()).to.equal(expectedPool);

      const treasuryAfter = Number(
        (await getAccount(provider.connection, treasuryAta)).amount
      );
      expect(treasuryAfter - treasuryBefore).to.equal(expectedFee);

      await program.methods
        .redeem(new anchor.BN(marketId), new anchor.BN(NO_AMT))
        .accounts({
          market: p.market,
          vault: p.vault,
          burnMint: p.noMint,
          userTokenAccount: noAta,
          userCollateralAccount: settlerUsdc,
          user: settler.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .signers([settler])
        .rpc();

      const userUsdcAfter = Number(
        (await getAccount(provider.connection, settlerUsdc)).amount
      );
      expect(userUsdcAfter - userUsdcBefore).to.equal(expectedPool);
      expect(
        Number((await getAccount(provider.connection, noAta)).amount)
      ).to.equal(0);

      let threw = false;
      try {
        await program.methods
          .redeem(new anchor.BN(marketId), new anchor.BN(YES_AMT))
          .accounts({
            market: p.market,
            vault: p.vault,
            burnMint: p.yesMint,
            userTokenAccount: yesAta,
            userCollateralAccount: settlerUsdc,
            user: settler.publicKey,
            tokenProgram: TOKEN_PROGRAM_ID,
          } as any)
          .signers([settler])
          .rpc();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/WrongSide/);
      }
      expect(threw, "losing YES redeem should fail").to.be.true;
    });

    it("tie-void: both sides refund 1:1", async function () {
      this.timeout(90_000);
      await sleep(11_000);
      await refreshOracle(4237, 1);

      const marketId = 102;
      const YES_AMT = 30_000_000;
      const NO_AMT = 20_000_000;

      const { p, yesAta, noAta } = await makeMarket(marketId, 4237);
      await placeBetOn(marketId, p, 0, YES_AMT, yesAta);
      await placeBetOn(marketId, p, 1, NO_AMT, noAta);

      await sleep(9_000);
      await refreshOracle(4237, 1);
      await sleep(4_000);
      await captureSettle(marketId, p);
      await sleep(4_000);

      const usdcBefore = Number(
        (await getAccount(provider.connection, settlerUsdc)).amount
      );

      await program.methods
        .settleMarket(new anchor.BN(marketId))
        .accounts({
          oracle: oraclePda,
          market: p.market,
          vault: p.vault,
          treasuryTokenAccount: treasuryAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      const market = await program.account.market.fetch(p.market);
      expect(market.winningSide).to.equal(2);
      expect(market.poolAfterFee.toNumber()).to.equal(YES_AMT + NO_AMT);

      await program.methods
        .redeem(new anchor.BN(marketId), new anchor.BN(YES_AMT))
        .accounts({
          market: p.market,
          vault: p.vault,
          burnMint: p.yesMint,
          userTokenAccount: yesAta,
          userCollateralAccount: settlerUsdc,
          user: settler.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .signers([settler])
        .rpc();

      await program.methods
        .redeem(new anchor.BN(marketId), new anchor.BN(NO_AMT))
        .accounts({
          market: p.market,
          vault: p.vault,
          burnMint: p.noMint,
          userTokenAccount: noAta,
          userCollateralAccount: settlerUsdc,
          user: settler.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .signers([settler])
        .rpc();

      const usdcAfter = Number(
        (await getAccount(provider.connection, settlerUsdc)).amount
      );
      expect(usdcAfter - usdcBefore).to.equal(YES_AMT + NO_AMT);
    });

    it("regression (Q3): oracle change after capture does not flip winner", async function () {
      this.timeout(120_000);

      // Establish fresh baseline update (>10s since previous test's refresh).
      await sleep(11_000);
      await refreshOracle(6000, 3); // pVIX > strike 5000 → HIGHER should win

      const marketId = 103;
      const YES_AMT = 10_000_000;
      const NO_AMT = 10_000_000;

      const { p, yesAta, noAta } = await makeMarket(marketId, 5000);
      await placeBetOn(marketId, p, 0, YES_AMT, yesAta);
      await placeBetOn(marketId, p, 1, NO_AMT, noAta);

      // trading_close = t+12. Sleep 10s (rate limit) then refresh within capture window.
      await sleep(10_000);
      await refreshOracle(6000, 3); // last_updated ≈ t+10 ∈ [7,12]

      await sleep(3_000); // t≈13, past trading_close
      await captureSettle(marketId, p);

      const capturedState = await program.account.market.fetch(p.market);
      expect(capturedState.settlementCaptured).to.be.true;
      expect(capturedState.settlementPvix).to.equal(6000);

      // Now flip the oracle to a value that would otherwise produce LOWER.
      // Rate limit: last update at t≈10, next allowed at t≈20. Sleep past that.
      await sleep(8_000); // t≈21
      await refreshOracle(4000, 1); // would-be winner LOWER if read at settle time

      // Settle: must use captured 6000, not current 4000.
      await program.methods
        .settleMarket(new anchor.BN(marketId))
        .accounts({
          oracle: oraclePda,
          market: p.market,
          vault: p.vault,
          treasuryTokenAccount: treasuryAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      const finalMarket = await program.account.market.fetch(p.market);
      expect(finalMarket.settled).to.be.true;
      expect(finalMarket.settlementPvix).to.equal(6000);
      expect(finalMarket.winningSide).to.equal(0); // HIGHER (6000 > 5000 strike)
    });

    it("rejects capture before trading_close", async function () {
      this.timeout(60_000);
      await sleep(11_000);
      await refreshOracle(5500, 2);

      const marketId = 104;
      const { p } = await makeMarket(marketId, 5000);

      // Immediately try to capture — now < trading_close (t+12).
      let threw = false;
      try {
        await captureSettle(marketId, p);
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/TradingStillOpen/);
      }
      expect(threw, "capture before trading_close should fail").to.be.true;
    });

    it("rejects capture when already captured", async function () {
      this.timeout(90_000);
      await sleep(11_000);
      await refreshOracle(5500, 2);

      const marketId = 105;
      const { p } = await makeMarket(marketId, 5000);

      await sleep(10_000);
      await refreshOracle(5500, 2); // last_updated in window
      await sleep(3_000); // past trading_close
      await captureSettle(marketId, p);

      let threw = false;
      try {
        await captureSettle(marketId, p);
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/AlreadyCaptured/);
      }
      expect(threw, "double-capture should fail").to.be.true;
    });

    it("void_market rescues a stuck market; both sides refund 1:1", async function () {
      this.timeout(120_000);

      // Ensure oracle is stale: update it now, then let it age past the window.
      await sleep(11_000);
      await refreshOracle(5500, 2);
      await sleep(11_000); // validator clock moves past the capture window lifecycle

      const marketId = 106;
      const YES_AMT = 10_000_000;
      const NO_AMT = 20_000_000;

      const { p, yesAta, noAta } = await makeMarket(marketId, 5000);
      // oracle.last_updated is ~11s before market.created_at → far outside capture window
      await placeBetOn(marketId, p, 0, YES_AMT, yesAta);
      await placeBetOn(marketId, p, 1, NO_AMT, noAta);

      // Sleep past expiry + VOID_GRACE_SECS (15 + 10 = 25s from market creation)
      await sleep(26_000);

      const usdcBefore = Number(
        (await getAccount(provider.connection, settlerUsdc)).amount
      );

      await voidMarket(marketId, p);

      const market = await program.account.market.fetch(p.market);
      expect(market.settled).to.be.true;
      expect(market.winningSide).to.equal(2); // SIDE_VOID
      expect(market.poolAfterFee.toNumber()).to.equal(YES_AMT + NO_AMT);

      // Both sides redeem 1:1
      await program.methods
        .redeem(new anchor.BN(marketId), new anchor.BN(YES_AMT))
        .accounts({
          market: p.market,
          vault: p.vault,
          burnMint: p.yesMint,
          userTokenAccount: yesAta,
          userCollateralAccount: settlerUsdc,
          user: settler.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .signers([settler])
        .rpc();

      await program.methods
        .redeem(new anchor.BN(marketId), new anchor.BN(NO_AMT))
        .accounts({
          market: p.market,
          vault: p.vault,
          burnMint: p.noMint,
          userTokenAccount: noAta,
          userCollateralAccount: settlerUsdc,
          user: settler.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .signers([settler])
        .rpc();

      const usdcAfter = Number(
        (await getAccount(provider.connection, settlerUsdc)).amount
      );
      expect(usdcAfter - usdcBefore).to.equal(YES_AMT + NO_AMT);
    });

    it("void_market rejects before grace period elapses", async function () {
      this.timeout(60_000);
      await sleep(11_000);
      await refreshOracle(5500, 2);
      await sleep(11_000);

      const marketId = 107;
      const { p } = await makeMarket(marketId, 5000);

      // Sleep past expiry (15s) but not past VOID_GRACE_SECS (10s more).
      await sleep(17_000);

      let threw = false;
      try {
        await voidMarket(marketId, p);
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/VoidGraceNotElapsed/);
      }
      expect(threw, "void before grace should fail").to.be.true;
    });

    it("void_market rejects when capture path is still viable", async function () {
      this.timeout(90_000);
      await sleep(11_000);
      await refreshOracle(5500, 2);

      const marketId = 108;
      const { p } = await makeMarket(marketId, 5000);

      // Refresh oracle within capture window so last_updated IS viable
      await sleep(9_000);
      await refreshOracle(5500, 2); // last_updated ≈ t+9, in window [7,12]

      // Sleep past expiry + grace, but don't call capture
      await sleep(20_000);

      let threw = false;
      try {
        await voidMarket(marketId, p);
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/CaptureStillViable/);
      }
      expect(threw, "void with viable capture should fail").to.be.true;
    });
  });

  describe("faucet", () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const [faucetPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("faucet")],
      program.programId
    );
    const [faucetVaultPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("faucet_vault")],
      program.programId
    );
    const claimRecordPda = (claimer: PublicKey) =>
      PublicKey.findProgramAddressSync(
        [Buffer.from("claim"), claimer.toBuffer()],
        program.programId
      )[0];

    const COOLDOWN_SECS = 5;
    const DRIP = 1_000_000; // 1 USDC

    it("initializes faucet with configured drip and cooldown", async () => {
      await program.methods
        .initFaucet(new anchor.BN(DRIP), new anchor.BN(COOLDOWN_SECS))
        .accounts({
          faucet: faucetPda,
          collateralMint,
          faucetVault: faucetVaultPda,
          authority: provider.wallet.publicKey,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
          rent: SYSVAR_RENT_PUBKEY,
        } as any)
        .rpc();

      const f = await program.account.faucetState.fetch(faucetPda);
      expect(f.authority.toString()).to.equal(provider.wallet.publicKey.toString());
      expect(f.dripAmount.toNumber()).to.equal(DRIP);
      expect(f.cooldownSecs.toNumber()).to.equal(COOLDOWN_SECS);
      expect(f.totalClaims.toNumber()).to.equal(0);
    });

    it("admin funds faucet vault with USDC", async () => {
      const adminAta = await getOrCreateAssociatedTokenAccount(
        provider.connection,
        payer,
        collateralMint,
        provider.wallet.publicKey
      );
      await mintTo(
        provider.connection,
        payer,
        collateralMint,
        adminAta.address,
        provider.wallet.publicKey,
        10 * DRIP
      );

      await program.methods
        .fundFaucet(new anchor.BN(5 * DRIP))
        .accounts({
          faucet: faucetPda,
          faucetVault: faucetVaultPda,
          funderTokenAccount: adminAta.address,
          funder: provider.wallet.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      const vaultAcc = await getAccount(provider.connection, faucetVaultPda);
      expect(Number(vaultAcc.amount)).to.equal(5 * DRIP);
    });

    it("first claim transfers 1 USDC and initializes ClaimRecord", async () => {
      const claimer = Keypair.generate();
      const sig = await provider.connection.requestAirdrop(
        claimer.publicKey,
        1_000_000_000
      );
      await provider.connection.confirmTransaction(sig);

      const claimerAta = await getOrCreateAssociatedTokenAccount(
        provider.connection,
        payer,
        collateralMint,
        claimer.publicKey
      );
      const before = Number((await getAccount(provider.connection, claimerAta.address)).amount);

      await program.methods
        .claimFaucet()
        .accounts({
          faucet: faucetPda,
          faucetVault: faucetVaultPda,
          claimRecord: claimRecordPda(claimer.publicKey),
          claimerTokenAccount: claimerAta.address,
          claimer: claimer.publicKey,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as any)
        .signers([claimer])
        .rpc();

      const after = Number((await getAccount(provider.connection, claimerAta.address)).amount);
      expect(after - before).to.equal(DRIP);

      const rec = await program.account.claimRecord.fetch(claimRecordPda(claimer.publicKey));
      expect(rec.claimer.toString()).to.equal(claimer.publicKey.toString());
      expect(rec.claimCount.toNumber()).to.equal(1);
      expect(rec.lastClaim.toNumber()).to.be.greaterThan(0);

      const f = await program.account.faucetState.fetch(faucetPda);
      expect(f.totalClaims.toNumber()).to.be.greaterThan(0);
    });

    it("second claim within cooldown is rejected", async function () {
      this.timeout(30_000);
      const claimer = Keypair.generate();
      const sig = await provider.connection.requestAirdrop(
        claimer.publicKey,
        1_000_000_000
      );
      await provider.connection.confirmTransaction(sig);

      const claimerAta = await getOrCreateAssociatedTokenAccount(
        provider.connection,
        payer,
        collateralMint,
        claimer.publicKey
      );

      const doClaim = () =>
        program.methods
          .claimFaucet()
          .accounts({
            faucet: faucetPda,
            faucetVault: faucetVaultPda,
            claimRecord: claimRecordPda(claimer.publicKey),
            claimerTokenAccount: claimerAta.address,
            claimer: claimer.publicKey,
            systemProgram: SystemProgram.programId,
            tokenProgram: TOKEN_PROGRAM_ID,
          } as any)
          .signers([claimer])
          .rpc();

      await doClaim();

      let threw = false;
      try {
        await doClaim();
      } catch (e: any) {
        threw = true;
        expect(e.toString()).to.match(/FaucetCooldownActive/);
      }
      expect(threw, "second claim within cooldown should fail").to.be.true;
    });

    it("second claim after cooldown succeeds and increments count", async function () {
      this.timeout(30_000);
      const claimer = Keypair.generate();
      const sig = await provider.connection.requestAirdrop(
        claimer.publicKey,
        1_000_000_000
      );
      await provider.connection.confirmTransaction(sig);

      const claimerAta = await getOrCreateAssociatedTokenAccount(
        provider.connection,
        payer,
        collateralMint,
        claimer.publicKey
      );

      const doClaim = () =>
        program.methods
          .claimFaucet()
          .accounts({
            faucet: faucetPda,
            faucetVault: faucetVaultPda,
            claimRecord: claimRecordPda(claimer.publicKey),
            claimerTokenAccount: claimerAta.address,
            claimer: claimer.publicKey,
            systemProgram: SystemProgram.programId,
            tokenProgram: TOKEN_PROGRAM_ID,
          } as any)
          .signers([claimer])
          .rpc();

      await doClaim();
      await sleep((COOLDOWN_SECS + 2) * 1000);
      await doClaim();

      const rec = await program.account.claimRecord.fetch(claimRecordPda(claimer.publicKey));
      expect(rec.claimCount.toNumber()).to.equal(2);

      const bal = Number((await getAccount(provider.connection, claimerAta.address)).amount);
      expect(bal).to.equal(2 * DRIP);
    });
  });
});
