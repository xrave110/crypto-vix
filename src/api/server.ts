import Fastify from "fastify";
import cors from "@fastify/cors";
import { getDb, closeDb } from "../db/schema.js";
import {
  getLatestPvix,
  getPvixHistory,
  getLatestPrices,
  getLatestSnapshots,
  getLatestSnapshotsByAsset,
  getSnapshotsByAsset,
  getWeightedHistory,
} from "../db/queries.js";
import { TRACKED_ASSETS, SOURCES, type Asset } from "../engine/types.js";

const PORT = parseInt(process.env.PORT ?? "3099", 10);
const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

// Cache-Control for GETs — matches collector's 60s tick
app.addHook("onSend", async (req, reply, payload) => {
  if (req.method === "GET" && !reply.getHeader("cache-control")) {
    reply.header("cache-control", "public, max-age=30, stale-while-revalidate=30");
  }
  return payload;
});

getDb();

app.get("/api/pvix", async () => {
  const pvix = getLatestPvix();
  if (!pvix) return { error: "No pVIX data yet. Run the collector first." };
  return pvix;
});

app.get<{ Querystring: { from?: string; to?: string } }>("/api/pvix/history", async (req) => {
  const now = Math.floor(Date.now() / 1000);
  const from = parseInt(req.query.from ?? String(now - 7 * 86400), 10);
  const to = parseInt(req.query.to ?? String(now), 10);
  return getPvixHistory(from, to);
});

app.get("/api/prices", async () => getLatestPrices());

app.get("/api/markets", async () => getLatestSnapshots());

app.get<{ Params: { asset: string } }>("/api/markets/:asset/sources", async (req, reply) => {
  const asset = req.params.asset.toUpperCase() as Asset;
  if (!TRACKED_ASSETS.includes(asset)) {
    reply.code(404);
    return { error: `Unknown asset. Tracked: ${TRACKED_ASSETS.join(", ")}` };
  }
  return getLatestSnapshotsByAsset(asset);
});

app.get<{ Params: { asset: string }; Querystring: { from?: string; to?: string } }>(
  "/api/markets/:asset/history",
  async (req, reply) => {
    const asset = req.params.asset.toUpperCase() as Asset;
    if (!TRACKED_ASSETS.includes(asset)) {
      reply.code(404);
      return { error: `Unknown asset. Tracked: ${TRACKED_ASSETS.join(", ")}` };
    }
    const now = Math.floor(Date.now() / 1000);
    const from = parseInt(req.query.from ?? String(now - 7 * 86400), 10);
    const to = parseInt(req.query.to ?? String(now), 10);
    return getSnapshotsByAsset(asset, from, to);
  },
);

app.get<{ Querystring: { from?: string; to?: string } }>("/api/weighted/history", async (req) => {
  const now = Math.floor(Date.now() / 1000);
  const from = parseInt(req.query.from ?? String(now - 7 * 86400), 10);
  const to = parseInt(req.query.to ?? String(now), 10);
  return getWeightedHistory(from, to);
});

app.get("/api/sources", async () => ({ sources: SOURCES, assets: TRACKED_ASSETS }));

// GET /api/dashboard — combined endpoint
app.get("/api/dashboard", async () => {
  const pvix = getLatestPvix();
  const prices = getLatestPrices();
  const allSnapshots = getLatestSnapshots();

  // Group by asset — aggregate OI/volume across sources, collect per-source breakdown
  const byAsset = new Map<Asset, {
    asset: Asset;
    totalOi: number;
    totalVolume: number;
    oiWeightedPrice: number;
    oiWeightedMark: number;
    oiWeightedFunding: number;
    sources: Array<{
      source: string;
      oraclePrice: number;
      markPrice: number;
      fundingRate: number;
      openInterestUsd: number;
      volume24hUsd: number;
    }>;
  }>();

  for (const s of allSnapshots) {
    const cur = byAsset.get(s.asset) ?? {
      asset: s.asset,
      totalOi: 0,
      totalVolume: 0,
      oiWeightedPrice: 0,
      oiWeightedMark: 0,
      oiWeightedFunding: 0,
      sources: [],
    };
    cur.totalOi += s.openInterestUsd;
    cur.totalVolume += s.volume24hUsd;
    cur.sources.push({
      source: s.source,
      oraclePrice: s.oraclePrice,
      markPrice: s.markPrice,
      fundingRate: s.fundingRate,
      openInterestUsd: s.openInterestUsd,
      volume24hUsd: s.volume24hUsd,
    });
    byAsset.set(s.asset, cur);
  }

  // Finalize OI-weighted averages
  const markets = Array.from(byAsset.values()).map((a) => {
    for (const src of a.sources) {
      const w = a.totalOi > 0 ? src.openInterestUsd / a.totalOi : 1 / a.sources.length;
      a.oiWeightedPrice += src.oraclePrice * w;
      a.oiWeightedMark += src.markPrice * w;
      a.oiWeightedFunding += src.fundingRate * w;
    }
    const price = prices.find((p) => p.asset === a.asset);
    return {
      asset: a.asset,
      spotPrice: price?.price ?? a.oiWeightedPrice,
      change24h: price?.change24h ?? 0,
      spotVolume24h: price?.volume24h ?? 0,
      perpVolume24h: a.totalVolume,
      openInterestUsd: a.totalOi,
      oiWeightedPrice: a.oiWeightedPrice,
      oiWeightedMark: a.oiWeightedMark,
      oiWeightedFunding: a.oiWeightedFunding,
      sources: a.sources,
    };
  });

  return {
    pvix: pvix
      ? {
          composite: pvix.composite,
          compositeSmoothed: pvix.compositeSmoothed,
          regime: pvix.regime,
          timestamp: pvix.timestamp,
          factors: pvix.factors,
        }
      : null,
    markets,
  };
});

// ---------- On-chain binary-options market endpoints (Q6/Q11) ----------
// Lazy-initialize so API boots even when PVIX_PROGRAM_ID isn't set.
async function readOnchainMarkets() {
  const { getReadonlyProgram, oraclePda, marketPdas } = await import("../onchain/client.js");
  const program = getReadonlyProgram();
  const oracle = oraclePda(program.programId);
  const [oracleState, markets] = await Promise.all([
    program.account.oracleState.fetch(oracle),
    program.account.market.all(),
  ]);
  return { program, oracleState, markets };
}

function serializeMarket(m: any, oracleState: any) {
  const totalCollateral = Number(m.totalCollateral ?? 0);
  const yesSupply = Number(m.yesSupply ?? 0);
  const noSupply = Number(m.noSupply ?? 0);
  const impliedYes = yesSupply + noSupply > 0 ? yesSupply / (yesSupply + noSupply) : null;
  return {
    marketId: m.marketId.toString(),
    strikeBps: m.strikeBps,
    createdAt: Number(m.createdAt),
    expiry: Number(m.expiry),
    settled: m.settled,
    settlementCaptured: m.settlementCaptured,
    settlementPvix: m.settlementPvix,
    winningSide: m.winningSide,
    yesMint: m.yesMint.toBase58(),
    noMint: m.noMint.toBase58(),
    vault: m.vault.toBase58(),
    yesSupply,
    noSupply,
    totalCollateral,
    poolAfterFee: Number(m.poolAfterFee ?? 0),
    impliedYesProb: impliedYes,
    feeBps: oracleState.feeBps,
  };
}

app.get("/api/bets/markets", async (_req, reply) => {
  try {
    const { oracleState, markets } = await readOnchainMarkets();
    return {
      markets: markets.map((m) => serializeMarket(m.account, oracleState)),
    };
  } catch (e: any) {
    reply.code(503);
    return { error: e?.message ?? String(e) };
  }
});

app.get<{ Params: { id: string } }>("/api/bets/markets/:id", async (req, reply) => {
  try {
    const { oracleState, markets } = await readOnchainMarkets();
    const target = markets.find((m) => m.account.marketId.toString() === req.params.id);
    if (!target) {
      reply.code(404);
      return { error: "market not found" };
    }
    return serializeMarket(target.account, oracleState);
  } catch (e: any) {
    reply.code(503);
    return { error: e?.message ?? String(e) };
  }
});

app.get<{ Params: { wallet: string } }>("/api/bets/positions/:wallet", async (req, reply) => {
  try {
    const { PublicKey } = await import("@solana/web3.js");
    const { TOKEN_PROGRAM_ID } = await import("@solana/spl-token");
    const { oracleState, markets, program } = await readOnchainMarkets();
    const ownerPk = new PublicKey(req.params.wallet);

    const ta = await program.provider.connection.getParsedTokenAccountsByOwner(ownerPk, {
      programId: TOKEN_PROGRAM_ID,
    });
    const balances = new Map<string, number>();
    for (const { account } of ta.value) {
      const info: any = account.data.parsed.info;
      const raw = info.tokenAmount.amount;
      const mint = info.mint;
      if (raw !== "0") balances.set(mint, Number(raw));
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const positions = [];
    for (const { account: m } of markets) {
      const yesBal = balances.get(m.yesMint.toBase58()) ?? 0;
      const noBal = balances.get(m.noMint.toBase58()) ?? 0;
      if (yesBal === 0 && noBal === 0) continue;
      const state = classifyState(m, nowSec);
      positions.push({
        market: serializeMarket(m, oracleState),
        yesBalance: yesBal,
        noBalance: noBal,
        state,
      });
    }
    return { positions };
  } catch (e: any) {
    reply.code(503);
    return { error: e?.message ?? String(e) };
  }
});

// ---------- Faucet endpoints ----------
async function readFaucetState() {
  const { getReadonlyProgram, faucetPda, faucetVaultPda } = await import("../onchain/client.js");
  const program = getReadonlyProgram();
  const faucet = faucetPda(program.programId);
  const vault = faucetVaultPda(program.programId);
  const [faucetAcc, vaultInfo] = await Promise.all([
    (program.account as any).faucetState.fetchNullable(faucet),
    program.provider.connection.getTokenAccountBalance(vault).catch(() => null),
  ]);
  return { program, faucet, vault, faucetAcc, vaultInfo };
}

app.get("/api/faucet/state", async (_req, reply) => {
  try {
    const { faucetAcc, vaultInfo } = await readFaucetState();
    if (!faucetAcc) {
      reply.code(404);
      return { error: "faucet not initialized" };
    }
    return {
      authority: faucetAcc.authority.toBase58(),
      collateralMint: faucetAcc.collateralMint.toBase58(),
      vault: faucetAcc.vault.toBase58(),
      dripAmount: Number(faucetAcc.dripAmount),
      cooldownSecs: Number(faucetAcc.cooldownSecs),
      totalClaims: Number(faucetAcc.totalClaims),
      vaultBalance: vaultInfo ? Number(vaultInfo.value.amount) : 0,
    };
  } catch (e: any) {
    reply.code(503);
    return { error: e?.message ?? String(e) };
  }
});

app.get<{ Params: { wallet: string } }>("/api/faucet/claim/:wallet", async (req, reply) => {
  try {
    const { PublicKey } = await import("@solana/web3.js");
    const { getReadonlyProgram, claimRecordPda } = await import("../onchain/client.js");
    const program = getReadonlyProgram();
    const claimer = new PublicKey(req.params.wallet);
    const claimPda = claimRecordPda(program.programId, claimer);
    const rec = await (program.account as any).claimRecord.fetchNullable(claimPda);
    const { faucetAcc } = await readFaucetState();
    if (!faucetAcc) {
      reply.code(404);
      return { error: "faucet not initialized" };
    }
    const lastClaim = rec ? Number(rec.lastClaim) : 0;
    const cooldown = Number(faucetAcc.cooldownSecs);
    const now = Math.floor(Date.now() / 1000);
    const nextClaimAt = lastClaim === 0 ? now : lastClaim + cooldown;
    return {
      wallet: req.params.wallet,
      lastClaim,
      claimCount: rec ? Number(rec.claimCount) : 0,
      cooldownSecs: cooldown,
      nextClaimAt,
      ready: now >= nextClaimAt,
    };
  } catch (e: any) {
    reply.code(503);
    return { error: e?.message ?? String(e) };
  }
});

function classifyState(
  m: any,
  nowSec: number
): "trading-open" | "trading-closed" | "settled-winning" | "settled-losing" | "voided" {
  const tradingClose = Number(m.expiry) - 60 * 60;
  if (m.settled) {
    if (m.winningSide === 2) return "voided";
    return "settled-winning"; // per-user win/lose classification done client-side from balances
  }
  if (nowSec < tradingClose) return "trading-open";
  return "trading-closed";
}

const startedAt = Date.now();

app.get("/health", async () => ({ ok: true, startedAt }));

const shutdown = async () => { await app.close(); closeDb(); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await app.listen({ port: PORT, host: "0.0.0.0" });
  console.log(`[api] pVIX API running on http://localhost:${PORT}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
