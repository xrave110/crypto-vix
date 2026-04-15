# Plan: On-chain pVIX Oracle + Higher/Lower Options Market

## Context

The repo currently computes a composite pVIX (0–100) every 60 seconds off-chain in [src/collector.ts](src/collector.ts) → [src/engine/pvix-engine.ts](src/engine/pvix-engine.ts), storing results in SQLite. There is a stub Rust file [pvix_oracle.rs](pvix_oracle.rs) but no wired Solana program, no Anchor workspace, no Solana deps in [package.json](package.json).

Goal: publish pVIX on-chain hourly and let users bet higher/lower on its future value with options tokens that mature 30 days after bet creation.

**Design decisions (confirmed with user):**
- Anchor framework, Solana **devnet** only for MVP.
- Oracle authority: single admin keypair.
- Market creation: admin-only.
- Bet type: user picks strike `X` and direction (pVIX at expiry `>` or `<` X). Binary.
- Maturity: per-market 30-day rolling timestamp set at creation.
- Collateral: SPL token (USDC-devnet). Each bet mints SPL option tokens (YES / NO mints per market).
- Settlement: pro-rata pool split. Winners burn option tokens, claim share of combined pool minus protocol fee.

## Architecture

```
VIX/
├── programs/
│   └── pvix/
│       ├── Cargo.toml
│       └── src/lib.rs           # Anchor program: oracle + markets + betting
├── Anchor.toml
├── tests/
│   └── pvix.ts                  # anchor test suite
├── src/
│   ├── onchain/
│   │   ├── client.ts            # @coral-xyz/anchor client wrapper
│   │   ├── pusher.ts            # hourly pVIX push job
│   │   └── idl.ts               # generated IDL re-export
│   └── collector.ts             # add optional hourly push tick
```

## On-chain program (`programs/pvix/src/lib.rs`)

### Accounts (PDAs)

- **`OracleState`** — seed `["oracle"]`
  - `authority: Pubkey`, `current_pvix: u16` (bps, pVIX×100), `regime: u8`, `last_updated: i64`, `update_count: u64`, `collateral_mint: Pubkey`, `fee_bps: u16`, `treasury: Pubkey`.
- **`Market`** — seed `["market", market_id.to_le_bytes()]`
  - `market_id: u64`, `strike_bps: u16`, `created_at: i64`, `expiry: i64` (= created_at + 30d), `settled: bool`, `settlement_pvix: u16`, `winning_side: u8` (0=HIGHER,1=LOWER,2=TIE_VOID), `yes_mint: Pubkey`, `no_mint: Pubkey`, `vault: Pubkey` (ATA holding USDC pool), `yes_supply: u64`, `no_supply: u64`, `total_collateral: u64`.
- **YES/NO SPL mints** — PDAs with mint authority = program (seeds `["yes", market_id]`, `["no", market_id]`), 6 decimals matching USDC.
- **`vault`** — ATA owned by a PDA (`["vault", market_id]`) that custodies deposited USDC.

### Instructions

1. `initialize(fee_bps, collateral_mint, treasury)` — creates `OracleState`. One-shot, admin only.
2. `update_pvix(pvix_bps, regime)` — admin writes latest value + timestamp. Rejects if `now - last_updated < 55 min` (rate-limit to ~hourly).
3. `create_market(market_id, strike_bps)` — admin creates `Market`, YES/NO mints, vault. `expiry = now + 30*86400`.
4. `place_bet(market_id, side, amount)` — user transfers USDC to vault; program mints `amount` YES or NO tokens 1:1 to user's ATA. Rejects if `now >= expiry - buffer` (e.g. close trading 1h before expiry).
5. `settle_market(market_id)` — permissionless after `now >= expiry`. Reads `OracleState.current_pvix` (requires `last_updated >= expiry - 2h` freshness). Sets `winning_side` by comparing to `strike_bps`; marks settled. Skims `fee_bps` from pool to treasury.
6. `redeem(market_id, amount)` — user burns winning-side tokens, receives `amount * (pool_after_fee / winning_supply)` USDC from vault. Void/tie refunds both sides 1:1.

### Errors
`Unauthorized`, `TooSoonToUpdate`, `MarketNotExpired`, `MarketAlreadySettled`, `StaleOracle`, `TradingClosed`, `WrongSide`, `MathOverflow`.

## Off-chain push job (`src/onchain/pusher.ts`)

- Load admin keypair from `PVIX_ADMIN_KEYPAIR` env (path to JSON) + `PVIX_RPC_URL` (default `https://api.devnet.solana.com`) + `PVIX_PROGRAM_ID`.
- Query latest row: reuse `getLatestPVIX()` in [src/db/queries.ts](src/db/queries.ts).
- Convert `composite_smoothed` (0–100 float) → `u16` bps via `Math.round(value * 100)`; map regime string → `u8` (0..4).
- Call `update_pvix` via anchor client. Log signature + slot.
- Scheduler: `setInterval(push, 3_600_000)` started from a new `npm run push` script in [package.json](package.json). Keep it as a separate process — does not block the 60s collector. Collector itself is untouched.

## Files to create / modify

**Create:**
- `Anchor.toml`, `Cargo.toml` (workspace), `programs/pvix/Cargo.toml`, `programs/pvix/src/lib.rs`
- `tests/pvix.ts` (anchor mocha tests: init → create_market → place_bet both sides → update_pvix → settle → redeem)
- `src/onchain/client.ts`, `src/onchain/pusher.ts`, `src/onchain/idl.ts`
- `.env.example` additions: `PVIX_RPC_URL`, `PVIX_PROGRAM_ID`, `PVIX_ADMIN_KEYPAIR`, `PVIX_COLLATERAL_MINT` (devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`).

**Modify:**
- [package.json](package.json) — add deps `@coral-xyz/anchor`, `@solana/web3.js`, `@solana/spl-token`; add scripts `push`, `anchor:build`, `anchor:deploy`, `anchor:test`.
- [CLAUDE.md](CLAUDE.md) — add on-chain section under Architecture.

**Reuse (do not duplicate):**
- `getLatestPVIX()` / history queries from [src/db/queries.ts](src/db/queries.ts).
- Regime string→number mapping; add tiny helper rather than reimplementing thresholds (source: [src/engine/pvix-engine.ts](src/engine/pvix-engine.ts)).
- [pvix_oracle.rs](pvix_oracle.rs) — salvage the `PVIXState` struct layout and constants as a reference when defining `OracleState`, but it will be rewritten as an Anchor `#[account]`.

## Verification

1. `anchor build && anchor test` — local validator runs the full flow: initialize → create_market → two bets on opposite sides → fast-forward clock (or use shorter expiry override via `#[cfg(feature="test")]`) → update_pvix → settle → redeem winners → assert winner received `deposit + loser_pool*(1-fee)` pro-rata.
2. Deploy to devnet: `anchor deploy --provider.cluster devnet`.
3. Airdrop devnet SOL + USDC-dev to a test wallet; run `npm run push` and confirm `OracleState.current_pvix` updates hourly (inspect via `solana account <pda>` or a small read script).
4. Manually create a market with a strike near current pVIX, place YES + NO bets from two wallets, wait 30d (or use a short-expiry test market), call `settle_market`, then `redeem`, verifying token balance changes.
5. Run existing `npm run collect` and `npm run api` in parallel — ensure pusher process does not interfere.

## Out of scope (for MVP, explicitly)

- Dashboard UI for betting (API + React additions can come later).
- Secondary market / AMM for option tokens (they're SPL so transferable, but no pool is bootstrapped).
- Mainnet deployment, audit, multisig oracle, staleness insurance.
- Hourly push reliability (retries, alerting) beyond basic logging.
