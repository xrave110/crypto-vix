# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

pVIX is a VIX-like volatility/fear index for crypto, computed from on-chain perpetual futures data aggregated across multiple perp DEXes. It extracts fear signals from perp data (funding, OI, basis, liquidations, realized vol) instead of options markets.

Tracks the **top 5 cryptos by market cap** (BTC, ETH, XRP, BNB, SOL) across **3 perp DEX sources**:
- **Hyperliquid** (own L1, largest perp DEX by OI)
- **Aster** (BNB Chain / multi-chain, #2 by OI)
- **Pacifica** (Solana, top Solana perp DEX post-Drift-hack)

Drift Protocol was removed after its April 2026 $285M hack.

## Commands

```bash
npm install                          # install dependencies
npm run collect -- --demo            # collect mock data (no network)
npm run collect -- --demo --once     # single mock collection run
npm run collect -- --once            # single LIVE run, all 3 sources
npm run collect                      # live mode, polls every 60s
npm run api                          # start API server on :3099
npm run dev:dashboard                # start Vite dev server on :5173
npm run db:reset                     # delete and recreate database
```

**Running the full stack (3 terminals):**
1. `npm run collect` — polls 3 perp DEXes + CoinGecko every 60s, computes pVIX
2. `npm run api` — Fastify API on port 3099
3. `npm run dev:dashboard` — React dashboard on port 5173 (proxies `/api/` to :3099)

**No API keys required.** All 3 perp DEX APIs and CoinGecko are public read-only.

## Architecture

```
src/
├── engine/
│   ├── types.ts           # Assets (BTC,ETH,XRP,BNB,SOL), Sources, PerpSource interface, FACTOR_WEIGHTS
│   └── pvix-engine.ts     # Aggregates per-asset across sources (OI-weighted), computes 5 factors
├── db/
│   ├── schema.ts          # SQLite schema (better-sqlite3), market_snapshots has (asset, source) composite key
│   ├── queries.ts         # All DB read/write operations
│   └── migrate.ts         # DB init utility
├── fetcher/
│   ├── hyperliquid.ts     # POST https://api.hyperliquid.xyz/info — metaAndAssetCtxs
│   ├── aster.ts           # GET https://fapi.asterdex.com/fapi/v1/{premiumIndex,ticker/24hr,openInterest}
│   ├── pacifica.ts        # GET https://api.pacifica.fi/api/v1/info/prices
│   └── coingecko.ts       # GET https://api.coingecko.com/api/v3/simple/price
├── api/
│   └── server.ts          # Fastify REST: /api/{pvix,dashboard,markets/:asset/sources,weighted/history,...}
├── dashboard/
│   ├── index.html         # Vite entry
│   ├── main.tsx, api.ts
│   └── App.tsx            # Dashboard with per-source breakdown (expand rows), OI-weighted charts
├── collector.ts           # Polls 3 sources in parallel, Promise.allSettled tolerates per-source failures
└── index.ts               # Info entry point
```

**Legacy / historical files (pre-refactor):**
- `pvix_oracle.rs` — Anchor/Solana on-chain program skeleton (Drift-era, kept for reference)
- `pvix-dashboard.jsx` — Old standalone React dashboard with mock data

## Database

SQLite at `data/pvix.db` with WAL mode. Tables:
- `market_snapshots` — raw perp data per (asset, source, timestamp): oracle/mark price, funding, OI, volume
- `prices` — spot prices + 24h volume from CoinGecko
- `pvix_history` — computed composite pVIX + regime over time
- `pvix_asset_factors` — per-asset factor breakdown (F1-F5) for each pVIX computation

## Core Formula

```
pVIX = 0.30×F1(funding) + 0.20×F2(OI_accel) + 0.20×F3(basis) + 0.20×F4(liquidation) + 0.10×F5(realized_vol)
```

Pipeline per tick:
1. Fetch snapshots from 3 sources in parallel (Promise.allSettled)
2. Per asset, **aggregate across sources** into a virtual AssetSnapshot (OI-weighted price/funding, summed OI/volume)
3. Compute F1-F5 using the aggregated current snapshot vs aggregated historical timeline
4. Composite pVIX = OI-weighted average of per-asset pVIX values

## Key Design Decisions

- **No axios** — uses native `fetch` everywhere (Node.js 20+). The axios library was compromised with malware (March 2026 supply chain attack).
- **Drift removed** — April 2026 $285M North Korean exploit made its metrics unreliable; replaced with Pacifica for Solana representation.
- **Multi-source aggregation** — OI-weighted per-asset to reflect true market sentiment, not single-venue quirks.
- **Per-source failures tolerated** — if Aster is down, Hyperliquid + Pacifica still produce a valid pVIX.
- **Realized vol factor auto-adapts** — dynamically computes the annualization factor from actual timestamp intervals (works with any polling frequency).
- Regime thresholds: 0-25 low, 25-45 moderate, 45-65 elevated, 65-80 high, 80+ extreme
- Dashboard polls API every 10s; collector polls DEXes every 60s
- Vite proxy pattern `/api/` (with trailing slash) — avoids intercepting the `api.ts` source file

## Tracked Assets

BTC, ETH, XRP, BNB, SOL — top 5 by market cap. All 5 are available on all 3 perp DEX sources.

## On-chain (Anchor · Solana)

The pVIX is also published on-chain as an oracle, and a binary-options market (higher/lower vs a strike) lets users bet on pVIX at maturity.

```
programs/pvix/src/lib.rs     # Anchor program: oracle + markets + betting
src/onchain/
├── idl.ts                   # loads target/idl/pvix.json
├── client.ts                # provider/program loader + regime/bps helpers
└── pusher.ts                # hourly push: SQLite → update_pvix CPI
scripts/
├── verify-push.ts           # manual DB→on-chain verification (single tick)
└── e2e-devnet.ts            # full market flow: init→bet→settle→redeem
tests/pvix.ts                # 15 anchor tests (phases 2–6)
```

**Program structure:**
- `OracleState` PDA (`seeds=["oracle"]`) holds `current_pvix: u16` (bps = value×100), `regime: u8`, `last_updated`, `fee_bps`, `collateral_mint`, `treasury`
- `Market` PDA per `market_id` holds `strike_bps`, `created_at`, `expiry = created_at + 30d`, `winning_side`, `yes_supply`, `no_supply`, `total_collateral`, `pool_after_fee`
- YES/NO SPL mints (PDAs, mint authority = Market PDA, 6 decimals); vault = program-owned token account for USDC collateral

**Instructions:**
- `initialize(fee_bps, collateral_mint, treasury)` — admin, one-shot
- `update_pvix(pvix_bps, regime)` — admin, 55-min rate-limit
- `create_market(market_id, strike_bps)` — admin, spawns market + mints + vault
- `place_bet(market_id, side, amount)` — user, 1:1 mint; rejects within 1h of expiry
- `settle_market(market_id)` — permissionless after expiry; requires oracle `last_updated ≥ expiry − 2h`; skims fee to treasury; freezes `pool_after_fee`
- `redeem(market_id, amount)` — burn winning tokens → `amount × pool_after_fee / winning_supply`; tie voids refund 1:1

**Feature flags:**
- `test-utils` — shortens durations (15s expiry, 10s update interval, 5s staleness, 3s buffer) for deterministic tests. `npm run anchor:test` builds with this enabled.
- Production builds (`npm run anchor:build`) use real 30-day / 55-min / 2-hour durations.

**Off-chain pusher:**
Separate process (`npm run push`, `setInterval(1h)`), reads `getLatestPvix()` from SQLite, maps `compositeSmoothed` float → `u16 bps` via `Math.round(value × 100)` and regime string → `u8` (`low=0, moderate=1, elevated=2, high=3, extreme=4`). Tolerates `TooSoonToUpdate` silently. Does not modify the collector.

**Deploy to devnet:**
1. `solana airdrop 2 --url devnet` (fund admin keypair)
2. `npm run anchor:build` (production features)
3. `anchor deploy --provider.cluster devnet`
4. Copy program id from `anchor keys list` → `.env` `PVIX_PROGRAM_ID`
5. `npm run e2e:devnet` (set `PVIX_E2E_DURATION_SECS=2592000` for full 30d, or deploy a test-utils build with `PVIX_E2E_DURATION_SECS=15` for a fast sanity check)
6. `npm run push` (hourly oracle updates)

**Envs:** `PVIX_RPC_URL`, `PVIX_PROGRAM_ID`, `PVIX_ADMIN_KEYPAIR`, `PVIX_COLLATERAL_MINT` (devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`).
