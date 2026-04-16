# pVIX — The Fear Index for Crypto

> **A real-time volatility and fear gauge for crypto, computed from on-chain perpetual futures and published as a Solana oracle. Tradeable as binary-options markets.**

**🟢 Live app:** <https://vix-pi.vercel.app/>

---

## The financial problem pVIX solves

Traditional finance has the **VIX** — a single number that tells everyone, from retail traders to hedge funds to CNBC anchors, how scared the market is. It's derived from S&P 500 options and it's the single most-referenced sentiment indicator in the world.

**Crypto has nothing equivalent.** Its options markets are thin, fragmented across venues like Deribit, and unrepresentative of the wider market. There's no agreed-upon, transparent, always-on way to answer a basic question:

> _"How scared is the crypto market right now?"_

Without a fear index, crypto is missing the entire stack of instruments that sit on top of one:

- No volatility benchmark for risk models
- No regime-aware hedging signals for funds
- No retail-accessible way to bet on volatility itself
- No programmable sentiment primitive for DeFi protocols

**pVIX fills that gap** by sourcing volatility from where crypto's real price discovery happens: perpetual futures. Perps carry hundreds of billions in open interest — orders of magnitude more depth than crypto options — and their funding rates, basis divergences, and liquidations are the most direct measurements of trader stress that exist on-chain.

One number. Five regimes. 24/7 on-chain.

- **0–25** calm · **25–45** moderate · **45–65** elevated · **65–80** high fear · **80+** extreme capitulation/euphoria

---

## Why this belongs on Solana

pVIX isn't a Solana app because Solana is trendy — it's on Solana because the instrument itself requires what only Solana can deliver at this price point:

| Requirement                                        | Why pVIX needs it                                                                                                                          | Why Solana                                                                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Frequent oracle updates**                        | A fear index loses meaning if it lags the market. pVIX pushes hourly now, and must eventually go sub-minute.                               | Sub-second block times and ~$0.00025 tx fees make continuous publication economically viable. Ethereum L1 would cost dollars per push. |
| **Composability for derivatives**                  | The value of a volatility index is the stack of products built on it — options, vaults, swaps.                                             | Anchor's account model and SPL tokens make building YES/NO markets on top of a PDA oracle a single-program design.                     |
| **Retail-grade UX**                                | Binary options are a retail product. Users won't wait 12 seconds and pay $8 to place a bet.                                                | Wallet-adapter + fast finality = the bet feels like using a web app, not signing a mortgage.                                           |
| **Deepest Solana-native perp liquidity ecosystem** | pVIX aggregates Hyperliquid, Aster, and **Pacifica** (Solana's top perp DEX). Solana hosts one of the three primary data sources natively. | After the Drift Protocol April 2026 exploit, Pacifica became the definitive on-chain Solana perps venue — and it's natively readable.  |

Ethereum L1 is too slow and expensive for continuous oracle publication. L2s fragment liquidity and delay finality. CEX-hosted indices (DVOL, BVIV) are custodial black boxes — you cannot build an on-chain derivative on top of a number you can't verify. Solana is the only chain where a programmable, continuously-updated, composable volatility primitive is both technically and economically possible today.

---

## Who it's for

| User                    | What pVIX gives them                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Active traders**      | A glance-readable sentiment gauge. Time entries/exits by regime. Confirm or reject narrative calls ("is everyone actually bullish?").                                 |
| **Funds & quants**      | A citeable volatility benchmark for risk models, volatility-targeted strategies, and regime-aware position sizing. Free, reproducible, vendor-independent.            |
| **DeFi protocols**      | An on-chain oracle to drive dynamic fees, LP incentives, liquidation buffers, or margin requirements. Any Solana program can CPI into the pVIX PDA.                   |
| **Retail speculators**  | A simple way to bet on crypto volatility itself via YES/NO binary-options markets — a primitive previously available only to options traders on sophisticated venues. |
| **Researchers & media** | A transparent, on-chain-verifiable sentiment benchmark to cite in reports, dashboards, and commentary.                                                                |

---

## How it works

### Data → index (off-chain)

Every 60 seconds, a collector polls three independent perp DEXes in parallel and aggregates their data for the top-5 crypto assets by market cap:

**Assets:** BTC · ETH · XRP · BNB · SOL
**Sources:** Hyperliquid (own L1) · Aster (BNB Chain / multi-chain) · **Pacifica (Solana)**
**Spot reference:** CoinGecko

Per-asset snapshots from each venue are collapsed into a virtual aggregate snapshot using **open-interest-weighted averaging** — the market's real money decides what matters. If one venue is down, the other two still produce a valid reading (per-source failures tolerated via `Promise.allSettled`).

### The six-factor model

```
pVIX_asset = 0.30·F1 + 0.20·F2 + 0.20·F3 + 0.20·F4 + 0.10·F5  (+ F6 volume spike)

pVIX = Σ (pVIX_asset × OI_weight_asset)
```

| Factor                        | Weight | What it captures                                         |
| ----------------------------- | ------ | -------------------------------------------------------- |
| **F1 — Funding rate**         | 30%    | Directional leverage imbalance and trader desperation    |
| **F2 — OI acceleration**      | 20%    | Sudden positioning build-up or unwind                    |
| **F3 — Basis divergence**     | 20%    | Perp-vs-spot spread stress                               |
| **F4 — Liquidation pressure** | 20%    | Forced unwinds and cascade risk                          |
| **F5 — Realized volatility**  | 10%    | Annualized price variance (auto-adapts to poll interval) |
| **F6 — Volume flow**          | bonus  | Capitulation / euphoria spike detection                  |

Each factor is **percentile-ranked or z-scored against its own historical distribution**, so the index auto-calibrates to each asset's native volatility regime — no hand-tuned thresholds that go stale.

### Publication → on-chain (Solana · Anchor)

A separate off-chain **pusher** service writes SQLite → Solana via CPI every hour:

- `OracleState` PDA (`seeds=["oracle"]`) holds `current_pvix: u16` (bps, value × 100), `regime: u8`, `last_updated`, `fee_bps`, `collateral_mint`, `treasury`
- Rate-limited (55-min cooldown), staleness-checked
- Any Solana program can read it via standard account deserialization

### Binary-options markets (on-chain financial mechanics)

The same Anchor program lets anyone bet on pVIX directly:

1. **Create market** — admin specifies a strike ("will pVIX be above 50 on May 15?") and a 30-day expiry.
2. **Place bet** — users mint YES or NO SPL tokens at 1:1 against USDC collateral. Two PDA-authority mints per market, program-owned USDC vault.
3. **Settle** — permissionless after expiry. Requires oracle freshness (`last_updated ≥ expiry − 2h`). Fee skimmed to treasury; winning pool frozen into `pool_after_fee`.
4. **Redeem** — winners burn their tokens for a pro-rata share: `amount × pool_after_fee / winning_supply`. Ties void and refund 1:1.

YES/NO tokens are standard SPL mints, so they can be traded on any Solana DEX or integrated as collateral elsewhere — the market is a composable primitive, not a walled garden.

#### From binary markets to a market-priced index (not implemented)

The off-chain pVIX reading is a _statistical_ number — computed from perp data. But binary-options markets generate a second, complementary signal: a **market-priced expectation** of pVIX at a future date, set by everyone willing to put collateral behind their view.

Because each YES token pays out 1 USDC if pVIX closes above the strike and 0 otherwise, the secondary-market price of a YES token is, by no-arbitrage, the **market-implied probability** that pVIX > strike at expiry:

```
price(YES @ strike K, expiry T) ≈ P( pVIX_T > K )
```

Running a ladder of markets at the same expiry but different strikes (e.g. K = 20, 30, 40, 50, 60, 70, 80) lets us read the full implied cumulative distribution of pVIX directly off-chain:

```
strike K:     20    30    40    50    60    70    80
YES price:   0.92  0.78  0.55  0.34  0.18  0.08  0.03
             └──────── market-implied CDF of pVIX_T ────────┘
```

From that CDF we can derive a single number — an **implied pVIX forward**, the market's expected value of pVIX at expiry:

```
pVIX_forward(T) = ∫ P(pVIX_T > K) dK   ≈ Σ (K_{i+1} − K_i) · YES_price(K_i)
```

Rolled across consecutive monthly expiries, this produces a **continuous market-priced pVIX curve** — exactly analogous to how traditional VIX derives its value from a strip of S&P 500 option strikes, and how the VIX futures curve itself is market-priced.

That gives pVIX two readings side-by-side:

| Index variant            | Source                               | Analogous to                                                 |
| ------------------------ | ------------------------------------ | ------------------------------------------------------------ |
| **pVIX (spot / oracle)** | 6-factor formula over live perp data | Realized/statistical volatility, VIX calculation methodology |
| **pVIX forward**         | Strip of on-chain binary markets     | VIX futures, options-implied forward vol                     |

Spread between the two = the **volatility risk premium**: how much traders are willing to pay to be long or short future volatility versus what the data currently shows. A tradeable, on-chain VRP is itself a new financial primitive — and the foundation for variance swaps, volatility perps, and regime-triggered structured products down the road.

A single binary market is a bet. A strike ladder of binary markets is **a price discovery mechanism for an index that doesn't yet have a cash market.**

---

## Live application

**Dashboard & markets:** <https://vix-pi.vercel.app/>

- Real-time pVIX composite chart with regime coloring
- Per-asset factor breakdown with source-level drill-down
- Active binary-options markets with live YES/NO pricing
- Wallet-adapter integration for betting directly from the UI

---

## Running locally

Full stack runs in three terminals, all against public free endpoints — **no API keys required**.

```bash
npm install
npm run collect                # polls 3 perp DEXes + CoinGecko every 60s
npm run api                    # Fastify API on :3099
npm run dev:dashboard          # React dashboard on :5173
```

### On-chain devnet flow

```bash
solana airdrop 2 --url devnet
npm run anchor:build           # production features
anchor deploy --provider.cluster devnet
# copy program id from `anchor keys list` → .env PVIX_PROGRAM_ID
npm run e2e:devnet             # init → bet → settle → redeem
npm run push                   # hourly SQLite → oracle
FAUCET_FUND_USDC=50 npm run init-faucet   # 1 USDC / 1h faucet for the UI
```

---

## Deployed on devnet

The program is live, upgradeable, and open — no allowlist, no access tokens. Anyone can read state, place bets, claim from the faucet, or CPI the oracle from their own program.

| Account                     | Address                                          | What it is                                                                                                                                                               |
| --------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Program**                 | `926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz`   | Anchor program (oracle + markets + faucet). [explorer](https://explorer.solana.com/address/926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz?cluster=devnet) · [solscan](https://solscan.io/account/926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz?cluster=devnet) |
| **Upgrade authority**       | `2MJvnQSjXVJ8CeXExFkUp9oxiiMGKWWCdbfhFVKE7tsv`   | Admin wallet (also oracle authority + test-USDC mint authority).                                                                                                         |
| **On-chain IDL**            | `AqVrXdx2jp1jUEgFmDDRHzVcjqgE7xQW9XahqPSkgjGP`   | Published on-chain — Anchor clients can fetch it without a local copy.                                                                                                   |
| **OracleState PDA**         | `7GspgzCqqHgnNffFVkj8tPhyAbZhJQQeQyjFK5FWFcLp`   | `seeds=["oracle"]` — stores `current_pvix` (bps), `regime`, `last_updated`, `fee_bps`, `collateral_mint`, `treasury`.                                                    |
| **Collateral mint (USDC)**  | `Ew5hVtMEFnSZVshEeCFUBagi1afuNz43LcnkvVxAfDYL`   | Test-USDC used by markets + faucet. 6 decimals. Admin is mint authority (devnet only).                                                                                   |
| **FaucetState PDA**         | `9AmyJXXDxmtvTNnfeTABNnqou4mgdysrEarJX52StLjz`   | `seeds=["faucet"]` — `drip_amount=1 USDC`, `cooldown_secs=3600`.                                                                                                         |
| **Faucet vault**            | `3XVnZYtrWhzDScCWjpWgkGqz2LcF2ShMwpBtSi7AQxRi`   | `seeds=["faucet_vault"]` — program-owned ATA holding the USDC dispensed by `claim_faucet`.                                                                               |
| **Binary-options markets**  | live list: <https://vix-pi.vercel.app/markets>   | Each market has its own `Market` PDA + YES/NO SPL mints + vault, all derived from the `market_id`.                                                                       |

Per-market PDAs derive deterministically from `market_id: u64`:

- `Market` — `seeds=["market", market_id.to_le_bytes()]`
- YES mint — `seeds=["yes", market_id.to_le_bytes()]`
- NO mint — `seeds=["no", market_id.to_le_bytes()]`
- Vault — `seeds=["vault", market_id.to_le_bytes()]`

User-specific PDAs:

- Faucet claim record — `seeds=["claim", claimer_pubkey]` (per-wallet cooldown state)

Upgrade history is tracked in [DEPLOYMENT.md](DEPLOYMENT.md).

---

## Architecture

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

## Repository layout

```
src/
├── engine/          # 6-factor engine, OI-weighted aggregation
├── fetcher/         # hyperliquid.ts · aster.ts · pacifica.ts · coingecko.ts
├── db/              # SQLite schema + queries (better-sqlite3, WAL)
├── api/             # Fastify REST server
├── dashboard/       # React + Vite + lightweight-charts + wallet-adapter
├── onchain/         # pusher.ts (hourly push) · keeper.ts · client.ts
└── collector.ts     # 60s poll loop

programs/pvix/       # Anchor program: oracle + markets + betting
scripts/             # e2e-devnet.ts · verify-push.ts · create-monthly-market.ts
tests/               # 15-test Anchor suite (phases 2–6)
docs/                # PRODUCT_OVERVIEW.md + architecture diagrams
```

## Key design decisions

- **No axios** — native `fetch` everywhere (Node 20+). axios was compromised in a March 2026 supply-chain attack.
- **Drift removed** — the April 2026 $285M North-Korean exploit made its metrics unreliable. Replaced with Pacifica.
- **Multi-source aggregation from day one** — single-venue indices are brittle.
- **Auto-calibrating statistics** — percentile ranks and z-scores mean the index works in any regime, any era, without hand-tuning.
- **Rate-limited, staleness-checked oracle** — 55-min cooldown on updates; settlement requires fresh readings within 2h of expiry.
- **Per-source failure tolerance** — if Aster is down, Hyperliquid + Pacifica still produce a valid pVIX.

## Tracked assets

BTC, ETH, XRP, BNB, SOL — top 5 by market cap, all available on all three perp DEX sources.

## Regime thresholds

| pVIX  | Regime   | Typical daily move | What traders do                 |
| ----- | -------- | ------------------ | ------------------------------- |
| 0–25  | Low      | ~1%                | Sell vol, collect funding       |
| 25–45 | Moderate | ~1.5%              | Balanced, monitor               |
| 45–65 | Elevated | ~2.5%              | Reduce leverage                 |
| 65–80 | High     | ~3.5%              | Defensive, preserve capital     |
| 80+   | Extreme  | ~5%+               | Crisis — contrarian opportunity |

---

## The vision

> Every mature financial market eventually gets a fear index. For equities, it's VIX. For bonds, MOVE. For FX, CVIX. For crypto, it's **pVIX**.

pVIX is the foundation for an entire volatility derivatives stack on Solana. Binary options today. Variance swaps, volatility perps, regime-triggered vaults, and structured products tomorrow.

**One number. Every asset. Every venue. On-chain.**

See [docs/PRODUCT_OVERVIEW.md](docs/PRODUCT_OVERVIEW.md) for the long-form product narrative.

## License

MIT
