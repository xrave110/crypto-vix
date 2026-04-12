# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

pVIX is a VIX-like volatility/fear index for crypto, computed from on-chain perpetual futures data on Solana's Drift Protocol. It extracts fear signals from perp data instead of options markets.

## Commands

```bash
npm install                          # install dependencies
npm run collect -- --demo            # collect mock data (no RPC needed)
npm run collect -- --demo --once     # single mock collection run
npm run collect -- --once            # single live collection (needs SOLANA_RPC_URL)
npm run api                          # start API server on :3099
npm run dev:dashboard                # start Vite dev server on :5173
npm run db:reset                     # delete and recreate database
```

**Running the full stack (3 terminals):**
1. `npm run collect -- --demo` — polls and stores data every 60s
2. `npm run api` — Fastify API on port 3099
3. `npm run dev:dashboard` — React dashboard on port 5173 (proxies /api to :3099)

**Live mode:** Set `SOLANA_RPC_URL=https://your-rpc.com` to fetch real Drift data instead of mock.

## Architecture

```
src/
├── engine/
│   ├── types.ts           # Market types, tracked markets list, factor weights, regime classification
│   └── pvix-engine.ts     # Core pVIX computation: 5 factors → per-asset → OI-weighted composite
├── db/
│   ├── schema.ts          # SQLite schema (better-sqlite3), auto-migration, WAL mode
│   ├── queries.ts         # All DB read/write operations
│   └── migrate.ts         # DB reset utility
├── fetcher/
│   ├── drift-client.ts    # Drift SDK integration: connects, reads PerpMarketAccounts
│   └── price-fetcher.ts   # CoinGecko spot prices via native fetch (NO axios)
├── api/
│   └── server.ts          # Fastify REST API with CORS
├── dashboard/
│   ├── index.html         # Vite entry
│   ├── main.tsx           # React root
│   ├── api.ts             # Frontend API client (native fetch)
│   └── App.tsx            # Dashboard UI: gauge, sparkline, market table with prices+volume+pVIX
├── collector.ts           # Data collection service: poll → store → compute → persist
└── index.ts               # Info entry point
```

**Legacy files (pre-refactor):**
- `pvix_oracle.rs` — Anchor/Solana on-chain program skeleton
- `pvix-dashboard.jsx` — Old standalone React dashboard with mock data

## Database

SQLite at `data/pvix.db` with WAL mode. Tables:
- `market_snapshots` — raw Drift perp data (oracle price, mark price, funding, OI, volume, liq fees)
- `prices` — spot prices + 24h volume from CoinGecko
- `pvix_history` — computed composite pVIX + regime over time
- `pvix_market_factors` — per-market factor breakdown (F1-F5) for each pVIX computation

## Core Formula

```
pVIX = 0.30×F1(funding) + 0.20×F2(OI_accel) + 0.20×F3(basis) + 0.20×F4(liquidation) + 0.10×F5(realized_vol)
```

Composite pVIX is OI-weighted across 16 perp markets. Each factor normalized to 0-100. Factors use percentile rank and z-scores against a rolling 30-day history window.

## Key Design Decisions

- **No axios** — uses native `fetch` everywhere (Node.js 22+). The axios library was compromised with malware (March 2026 supply chain attack).
- On-chain program uses bps and fixed-point integer math (0-10000 scale)
- PDA seed: `b"pvix-state"`; cranking is permissionless
- Regime thresholds: 0-25 low, 25-45 moderate, 45-65 elevated, 65-80 high, 80+ extreme
- Dashboard polls API every 10 seconds; collector polls Drift every 60 seconds
- Vite dev server proxies `/api` to Fastify on port 3099

## Tracked Markets

SOL, BTC, ETH, APT, BONK, PEPE, DOGE, BNB, SUI, WIF, JTO, AVAX, LINK, JUP, RNDR, TIA
