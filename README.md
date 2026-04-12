# pVIX — Perp-Based Crypto Volatility Index

A VIX-like fear gauge for crypto, computed entirely from on-chain perpetual futures data on Solana (Drift Protocol). No options market needed.

## What is pVIX?

The VIX measures stock market fear by looking at S&P 500 option prices. Crypto doesn't have deep enough on-chain options markets to do the same — but it has massive perp DEX liquidity. pVIX extracts the same "fear signal" from perp data:

| Signal | What it measures | VIX equivalent |
|--------|-----------------|----------------|
| **Funding rate intensity** | Cost of leveraged positioning | Option premium level |
| **OI acceleration** | New leveraged money piling in | Options open interest |
| **Basis stress** | Perp vs spot divergence | Put/call skew |
| **Liquidation spike** | Forced position closures | *(unique to crypto)* |
| **Realized volatility** | Backward-looking price moves | Historical vol |

## The Formula

```
pVIX_asset = 0.30 × F1_funding + 0.20 × F2_oiAccel + 0.20 × F3_basis + 0.20 × F4_liquidation + 0.10 × F5_realizedVol

pVIX_composite = Σ (pVIX_asset_i × OI_weight_i)   (across 16 perp markets)
```

Each factor is normalized to 0-100 using rolling 30-day z-scores and percentile ranks. The composite is weighted by each asset's share of total open interest (BTC and ETH dominate).

## Tracked Markets

SOL, BTC, ETH, APT, BONK, PEPE, DOGE, BNB, SUI, WIF, JTO, AVAX, LINK, JUP, RNDR, TIA

## Regimes

| pVIX | Regime | Daily move | Strategy |
|------|--------|-----------|----------|
| 0-25 | Low | ~1% | Sell vol, collect funding, IL-free LP |
| 25-45 | Moderate | ~1.5% | Balanced, monitor for shifts |
| 45-65 | Elevated | ~2.5% | Reduce leverage, increase PT allocation |
| 65-80 | High | ~3.5% | Defensive, capital preservation |
| 80+ | Extreme | ~5%+ | Crisis — contrarian opportunity |

## Quick Start

```bash
# Install
npm install

# Demo mode (no RPC needed — uses realistic simulated data)
npm run demo             # trending market
npm run demo:calm        # calm market
npm run demo:volatile    # volatile market
npm run demo:crisis      # crisis / liquidation cascade

# JSON output (pipe to other tools)
npm run demo:json

# Live mode (requires Solana RPC)
SOLANA_RPC_URL=https://your-rpc.com npx ts-node src/index.ts

# Live polling every 60 seconds
SOLANA_RPC_URL=https://your-rpc.com npx ts-node src/index.ts --interval 60
```

## Architecture

```
src/
├── types.ts          # Market data types, tracked markets, component definitions
├── historical.ts     # Rolling 30-day window with z-score, percentile, realized vol
├── pvix-engine.ts    # Core formula: 5 factors → per-asset pVIX → OI-weighted composite
├── drift-fetcher.ts  # Reads Drift perp market accounts on-chain via SDK
├── mock-data.ts      # Realistic mock data across 4 market regimes
├── display.ts        # Terminal dashboard with ANSI colors and strategy signals
└── index.ts          # CLI entry point: demo mode + live Drift polling
```

## Data Sources

All data comes from Drift Protocol on-chain accounts:

- `PerpMarketAccount.amm.lastFundingRate` → F1 funding intensity
- `PerpMarketAccount.amm.baseAssetAmountLong/Short` → F2 OI acceleration
- `PerpMarketAccount.amm.lastMarkPriceTwap` vs oracle → F3 basis stress
- `PerpMarketAccount.amm.totalLiquidationFee` → F4 liquidation spike
- Oracle price time series → F5 realized volatility

## Next Steps

1. **Solana program**: Port the computation to an Anchor program that writes pVIX to a PDA
2. **pVIX-PERP**: Propose a pVIX perp market on Drift using the PDA as oracle
3. **FEAR vault**: Vault token that holds long pVIX perp positions for retail users
4. **Backtesting**: Correlate pVIX against DVOL and historical drawdown events

## License

MIT
