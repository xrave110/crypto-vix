# pVIX — The Fear Index for Crypto

> **A real-time, on-chain volatility and fear gauge for the crypto market — computed from perpetual futures, published as a Solana oracle, and tradeable as a binary options market.**

---

## 1. The Elevator Pitch

Wall Street has the **VIX** — the "fear index" derived from S&P 500 options. Traders, funds, and media rely on it daily to read market sentiment.

Crypto has nothing equivalent. Options markets are thin, fragmented, and unrepresentative.

**pVIX changes that.** It is the first composite volatility index for crypto built natively from **on-chain perpetual futures data** — the deepest, most liquid derivatives market in crypto. It transforms funding rates, open interest, basis, liquidations, realized volatility, and volume flows across multiple DEXes into a single, easy-to-read number from **0 to 100+**.

- **0–25** — calm markets
- **25–45** — moderate volatility
- **45–65** — elevated stress
- **65–80** — high fear
- **80+** — extreme capitulation / euphoria

One number. Five regimes. A language the entire market can speak.

---

## 2. Why Now

1. **Perps are crypto's true price discovery venue.** Hundreds of billions in open interest vs. a fraction of that in options. Perp signals reach a **wider, more representative market** than any options-only index ever could.
2. **The top 3 perp DEXes are fully on-chain and transparent.** Hyperliquid, Aster, and Pacifica expose real-time data via public APIs — no custodial black boxes, no broker gating.
3. **Drift's April 2026 $285M exploit** exposed the risk of single-venue indices. pVIX aggregates across **three independent DEXes**, making it resilient to any one venue's failures.
4. **A sentiment gauge unlocks an entire new derivatives surface** — volatility trading, regime-based strategies, prediction markets — all of which crypto is missing.

---

## 3. What pVIX Does Differently

| Traditional VIX | pVIX |
|---|---|
| Options-implied volatility (S&P 500) | Perp-derived volatility (top 5 crypto) |
| Single exchange (CBOE) | Multi-DEX, OI-weighted aggregation |
| Trading-hours only | **24/7 real-time** |
| Centralized calculation | **On-chain oracle on Solana** |
| No direct retail access | **Tradeable via binary options on Solana** |

pVIX is not a port of the VIX — it's a redesign from the ground up for crypto's market structure.

---

## 4. How It Works — The Six-Factor Model

pVIX aggregates data from **Hyperliquid, Aster, and Pacifica** across **BTC, ETH, XRP, BNB, SOL** every 60 seconds, then blends six orthogonal fear signals into a single composite:

| Factor | Weight | What it captures |
|---|---|---|
| **F1 — Funding Rate** | 30% | Directional leverage imbalance and trader desperation |
| **F2 — OI Acceleration** | 20% | Sudden positioning build-up or unwind |
| **F3 — Basis Divergence** | 20% | Perp–spot spread stress |
| **F4 — Liquidation Pressure** | 20% | Forced unwinds and cascade risk |
| **F5 — Realized Volatility** | 10% | Annualized price variance |
| **F6 — Volume Flow** | bonus | Capitulation / euphoria spike detection |

Each factor is **percentile-ranked or z-scored against its own historical distribution**, so the index automatically calibrates to each asset's native volatility regime. The composite is then **OI-weighted across all five assets** — the market's real money decides what matters.

### Aggregation philosophy

- Per-asset snapshots from each DEX are **collapsed into a virtual venue** via OI-weighted averaging.
- Per-source failures are tolerated: if one DEX is down, the index still ships.
- No single exchange can manipulate the reading.

---

## 5. The Full Stack

pVIX is not just a number — it's a **complete product**:

### 5.1 Data Pipeline (off-chain)
- **Collector service** polls 3 perp DEX APIs + CoinGecko every 60s
- **Engine** computes the 6-factor model and composite pVIX
- **SQLite + WAL** persists tick-level history for factor calibration
- **No API keys, no paid feeds** — fully public, reproducible data

### 5.2 REST API
Fastify server exposing:
- `/api/pvix` — current reading + regime
- `/api/dashboard` — composite + per-asset breakdown
- `/api/markets/:asset/sources` — per-DEX granularity
- `/api/weighted/history` — full historical series

### 5.3 Web Dashboard
- React + Vite + lightweight-charts
- Live composite chart with regime coloring
- Per-asset drill-down with source-level transparency
- Polls every 10 seconds

### 5.4 On-Chain Oracle (Solana · Anchor)
- `OracleState` PDA publishes `current_pvix` (bps) and `regime` on-chain
- Hourly push service (`pusher.ts`) writes SQLite → Solana via CPI
- Rate-limited (55-min cooldown) and staleness-checked
- **Anyone can integrate pVIX into their own Solana programs**

### 5.5 pVIX Binary Options Markets
Fully built, auditable, and tested (15-test suite):
- **Create market** — admin specifies a strike (e.g. "will pVIX be above 50 on May 15?")
- **Place bet** — users mint YES or NO SPL tokens at 1:1 with USDC collateral
- **Settle** — permissionless after expiry; oracle reading determines winner
- **Redeem** — winners burn tokens for pro-rata share of the pool (minus protocol fee)

First derivatives product natively written against a crypto volatility index.

---

## 6. Architecture at a Glance

```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ Hyperliquid  │  │    Aster     │  │   Pacifica   │
│   (own L1)   │  │  (BNB Chain) │  │   (Solana)   │
└──────┬───────┘  └──────┬───────┘  └──────┬───────┘
       └──────────┬──────┴──────────┬──────┘
                  ▼                 ▼
         ┌─────────────────────────────────┐
         │  Collector (Node.js, 60s poll)  │
         │  Promise.allSettled → tolerant  │
         └────────────────┬────────────────┘
                          ▼
         ┌─────────────────────────────────┐
         │   6-Factor Engine + SQLite      │
         │   OI-weighted, percentile-calib │
         └──────┬────────────────┬─────────┘
                │                │
                ▼                ▼
       ┌────────────────┐  ┌──────────────────┐
       │ Fastify REST   │  │ Solana Pusher    │
       │ + React UI     │  │ (hourly CPI)     │
       └────────────────┘  └────────┬─────────┘
                                    ▼
                          ┌────────────────────┐
                          │ pVIX Oracle (PDA)  │
                          │ + Binary Markets   │
                          │ (YES/NO SPL tokens)│
                          └────────────────────┘
```

---

## 7. Who It's For

- **Traders** — read market sentiment at a glance; time entries and exits by regime.
- **Funds & quants** — regime-aware risk models, volatility-targeted strategies, hedging signals.
- **DeFi protocols** — consume the on-chain oracle for dynamic fees, margin requirements, LP incentives.
- **Researchers & media** — a citeable, transparent crypto sentiment benchmark.
- **Retail speculators** — bet directly on crypto volatility via binary options markets.

---

## 8. What Makes pVIX Defensible

1. **Multi-DEX aggregation from day one** — single-venue indices are brittle; pVIX isn't.
2. **Auto-calibrating statistical design** — percentile ranks and z-scores mean the index works in any regime, any era.
3. **Fully on-chain primitive** — every other "crypto VIX" attempt has been a centralized webpage. pVIX is a programmable Solana oracle with a live derivatives market on top.
4. **Zero API-key dependencies** — entirely public data, entirely reproducible.
5. **Resilience by design** — per-source failure tolerance, rate-limiting, staleness checks, warm-up guards.

---

## 9. Current Status

- ✅ Production collector polling 3 perp DEXes live
- ✅ 6-factor engine with OI-weighted aggregation across BTC/ETH/XRP/BNB/SOL
- ✅ Fastify API + React dashboard with per-source drill-down
- ✅ Solana Anchor program deployed to devnet (oracle + markets + betting)
- ✅ 15-test Anchor suite covering full market lifecycle
- ✅ End-to-end devnet flow: init → bet → settle → redeem
- ✅ Hourly oracle pusher service

**Next milestones:** mainnet deployment, public dashboard launch, SDK for protocol integrations, market-making program for binary options.

---

## 10. The Vision

> Every mature financial market eventually gets a fear index. For equities, it's VIX. For bonds, it's MOVE. For FX, it's CVIX. For crypto, it's **pVIX**.

pVIX is not just a metric — it's **the foundation for an entire volatility derivatives stack on Solana**. Binary options today. Variance swaps, volatility perps, regime-triggered vaults, and structured products tomorrow.

One number. Every asset. Every venue. On-chain.

**This is how crypto finally learns to measure its own fear.**

---

### Appendix — Key Facts & Figures

- **Assets tracked:** 5 (BTC, ETH, XRP, BNB, SOL — top 5 by market cap)
- **Data sources:** 3 perp DEXes (Hyperliquid, Aster, Pacifica) + CoinGecko spot
- **Update frequency:** 60s off-chain · 1h on-chain oracle push
- **Factors:** 6 (funding, OI acceleration, basis, liquidations, realized vol, volume)
- **Regimes:** 5 (low / moderate / elevated / high / extreme)
- **Stack:** Node.js 20 · TypeScript · Fastify · React · Vite · SQLite · Anchor · Solana
- **Dependencies:** native `fetch` (no axios — post-2026 supply-chain audit)
- **License / access:** fully public data, no API keys required
