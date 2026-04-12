// ============================================================
// pVIX On-Chain Oracle — Anchor Program (Solana)
//
// This is the Anchor/Rust program that would run on-chain.
// It reads Drift perp market accounts, computes the 5-factor
// pVIX index, and writes the result to a PDA that any other
// program (including a pVIX-PERP market on Drift) can read.
//
// NOTE: This is a reference implementation / skeleton.
// Production deployment requires Drift SDK Rust bindings
// and proper account deserialization.
// ============================================================

use anchor_lang::prelude::*;

declare_id!("PViXorac1e11111111111111111111111111111111111");

// ---- Constants ----

const MAX_MARKETS: usize = 20;
const HISTORY_WINDOW: usize = 720; // 30 days of hourly snapshots
const WEIGHTS: [u16; 5] = [3000, 2000, 2000, 2000, 1000]; // bps, sum = 10000

// ---- State Accounts ----

#[account]
pub struct PVIXState {
    pub authority: Pubkey,
    pub bump: u8,

    // Current composite pVIX (0-10000 = 0.00-100.00)
    pub composite_pvix: u16,
    pub regime: u8, // 0=low, 1=moderate, 2=elevated, 3=high, 4=extreme
    pub last_updated: i64,
    pub update_count: u64,

    // Per-asset data (sorted by OI weight descending)
    pub num_markets: u8,
    pub markets: [MarketPVIX; MAX_MARKETS],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default)]
pub struct MarketPVIX {
    pub market_index: u16,
    pub pvix: u16,               // 0-10000 (0.00-100.00)
    pub oi_weight_bps: u16,      // 0-10000 (share of total OI)
    pub components: [u16; 5],    // F1-F5, each 0-10000

    // Raw snapshot data (latest)
    pub funding_rate_ann_bps: i32,  // annualized funding in bps (can be negative)
    pub oi_total_usd: u64,          // total OI in USD (no decimals)
    pub basis_bps: i16,             // (mark - oracle) / oracle * 10000
    pub oracle_price: u64,          // oracle price × 1e6
}

// Historical ring buffer per market (separate account for space)
#[account]
pub struct MarketHistory {
    pub market_index: u16,
    pub head: u16, // ring buffer head pointer
    pub count: u16,
    pub funding_rates: [u16; HISTORY_WINDOW],   // |funding| annualized bps
    pub oi_values: [u64; HISTORY_WINDOW],       // OI in USD
    pub basis_values: [u16; HISTORY_WINDOW],    // |basis| bps
    pub liq_fees: [u64; HISTORY_WINDOW],        // cumulative liq fees
    pub prices: [u64; HISTORY_WINDOW],          // oracle price × 1e6
}

// ---- Instructions ----

#[program]
pub mod pvix_oracle {
    use super::*;

    /// Initialize the pVIX oracle state PDA
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let state = &mut ctx.accounts.pvix_state;
        state.authority = ctx.accounts.authority.key();
        state.bump = ctx.bumps.pvix_state;
        state.composite_pvix = 0;
        state.regime = 0;
        state.last_updated = 0;
        state.update_count = 0;
        state.num_markets = 0;
        msg!("pVIX Oracle initialized");
        Ok(())
    }

    /// Crank: update the pVIX index
    ///
    /// Called by a permissionless cranker (anyone can call this).
    /// Reads Drift perp market accounts passed as remaining_accounts,
    /// computes F1-F5 for each, and updates the PDA.
    ///
    /// remaining_accounts layout:
    ///   For each market: [PerpMarketAccount, OracleAccount]
    pub fn crank_update(ctx: Context<CrankUpdate>) -> Result<()> {
        let state = &mut ctx.accounts.pvix_state;
        let clock = Clock::get()?;

        // ---- 1. Read Drift market accounts ----
        // In production, this would deserialize each Drift PerpMarketAccount
        // from remaining_accounts and extract:
        //   - amm.last_funding_rate
        //   - amm.base_asset_amount_long / short
        //   - amm.last_mark_price_twap
        //   - amm.total_liquidation_fee
        //   - oracle price from the oracle account

        // Pseudocode for the deserialization loop:
        //
        // let num_markets = ctx.remaining_accounts.len() / 2;
        // for i in 0..num_markets {
        //     let market_acct = &ctx.remaining_accounts[i * 2];
        //     let oracle_acct = &ctx.remaining_accounts[i * 2 + 1];
        //
        //     let market: DriftPerpMarket = deserialize(market_acct)?;
        //     let oracle_price = read_pyth_price(oracle_acct)?;
        //
        //     let funding_ann_bps = compute_annualized_funding(market.amm.last_funding_rate);
        //     let oi_usd = compute_oi_usd(market.amm, oracle_price);
        //     let basis_bps = compute_basis(market.amm.last_mark_price_twap, oracle_price);
        //     let liq_fee = market.amm.total_liquidation_fee;
        //
        //     // Push to history ring buffer
        //     push_history(&mut history, funding_ann_bps, oi_usd, basis_bps, liq_fee, oracle_price);
        //
        //     // Compute F1-F5
        //     let f1 = compute_f1_funding(funding_ann_bps, &history);
        //     let f2 = compute_f2_oi_accel(&history);
        //     let f3 = compute_f3_basis(basis_bps, &history);
        //     let f4 = compute_f4_liquidation(&history);
        //     let f5 = compute_f5_realized_vol(&history);
        //
        //     let pvix = weighted_sum(f1, f2, f3, f4, f5);
        //     state.markets[i] = MarketPVIX { market_index, pvix, ... };
        // }

        // ---- 2. Compute OI-weighted composite ----
        // let total_oi: u64 = state.markets[..num_markets].iter().map(|m| m.oi_total_usd).sum();
        // let composite: u64 = state.markets[..num_markets].iter()
        //     .map(|m| (m.pvix as u64) * m.oi_total_usd / total_oi)
        //     .sum();
        // state.composite_pvix = composite as u16;

        // ---- 3. Classify regime ----
        state.regime = classify_regime(state.composite_pvix);
        state.last_updated = clock.unix_timestamp;
        state.update_count += 1;

        msg!("pVIX updated: composite={}, regime={}", state.composite_pvix, state.regime);
        Ok(())
    }
}

// ---- Compute helpers (on-chain, integer math) ----

fn classify_regime(pvix: u16) -> u8 {
    if pvix < 2500 { 0 }      // low
    else if pvix < 4500 { 1 } // moderate
    else if pvix < 6500 { 2 } // elevated
    else if pvix < 8000 { 3 } // high
    else { 4 }                // extreme
}

/// Weighted sum of 5 factors (all in 0-10000 range)
/// Returns composite in 0-10000 range
fn weighted_sum(factors: [u16; 5]) -> u16 {
    let mut sum: u32 = 0;
    for i in 0..5 {
        sum += (factors[i] as u32) * (WEIGHTS[i] as u32);
    }
    // Divide by 10000 (sum of weights) to normalize
    (sum / 10000) as u16
}

/// F1: Funding rate intensity
/// Input: |annualized funding rate| in bps
/// Uses median of historical window for normalization
fn compute_f1_funding(abs_funding_bps: u16, history: &[u16]) -> u16 {
    if history.is_empty() {
        // Without history, use absolute scale: 10000 bps (100%) = score 10000
        return core::cmp::min(abs_funding_bps, 10000);
    }

    // Find median of historical funding rates
    let mut sorted: Vec<u16> = history.to_vec();
    sorted.sort();
    let median = sorted[sorted.len() / 2];

    if median == 0 {
        return core::cmp::min((abs_funding_bps as u32 * 2) as u16, 10000);
    }

    // Ratio to median × 2500 (ratio of 1 = ~25, ratio of 4 = ~100)
    let ratio = (abs_funding_bps as u32 * 2500) / (median as u32);
    core::cmp::min(ratio as u16, 10000)
}

/// F2: OI acceleration
/// Compares current OI to OI 24 periods ago
fn compute_f2_oi_accel(oi_now: u64, oi_24h_ago: u64) -> u16 {
    if oi_24h_ago == 0 { return 2500; } // neutral

    let change_bps = if oi_now > oi_24h_ago {
        ((oi_now - oi_24h_ago) * 10000 / oi_24h_ago) as u16
    } else {
        ((oi_24h_ago - oi_now) * 10000 / oi_24h_ago) as u16
    };

    // 0-5% change (0-500 bps) = low, 15%+ (1500+ bps) = extreme
    // Scale: change_bps * 4, capped at 10000
    core::cmp::min((change_bps as u32 * 4) as u16, 10000)
}

/// F3: Basis stress
/// Uses percentile rank against historical |basis| values
fn compute_f3_basis(abs_basis_bps: u16, history: &[u16]) -> u16 {
    if history.is_empty() {
        // Without history: 200 bps = score 10000
        return core::cmp::min((abs_basis_bps as u32 * 50) as u16, 10000);
    }

    // Count how many historical values are below current
    let below = history.iter().filter(|&&v| v < abs_basis_bps).count();
    ((below as u32 * 10000) / (history.len() as u32)) as u16
}

/// F5: Realized volatility from price returns
/// Computes annualized vol from last 24 hourly prices
fn compute_f5_realized_vol(prices: &[u64], lookback: usize) -> u16 {
    if prices.len() < lookback + 1 { return 2500; } // neutral

    let start = prices.len() - lookback - 1;
    let mut sum_sq: u128 = 0;

    for i in (start + 1)..prices.len() {
        // Log return approximation: (p1 - p0) / p0 in bps
        let ret_bps = if prices[i] > prices[i - 1] {
            ((prices[i] - prices[i - 1]) * 10000 / prices[i - 1]) as i64
        } else {
            -(((prices[i - 1] - prices[i]) * 10000 / prices[i - 1]) as i64)
        };
        sum_sq += (ret_bps * ret_bps) as u128;
    }

    // Variance in bps² per period
    let variance = sum_sq / (lookback as u128);
    // Annualize: × 8760 hours, take sqrt
    // sqrt(variance * 8760) in bps
    let ann_variance = variance * 8760;
    let ann_vol_bps = isqrt(ann_variance) as u16;

    // Scale: 5000 bps (50% annual vol) = score 5000
    // This gives a 1:1 mapping (vol in % = score in %)
    core::cmp::min(ann_vol_bps, 10000)
}

/// Integer square root (Newton's method)
fn isqrt(n: u128) -> u64 {
    if n == 0 { return 0; }
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    x as u64
}

// ---- Account Contexts ----

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(
        init,
        payer = authority,
        space = 8 + std::mem::size_of::<PVIXState>(),
        seeds = [b"pvix-state"],
        bump,
    )]
    pub pvix_state: Account<'info, PVIXState>,

    #[account(mut)]
    pub authority: Signer<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CrankUpdate<'info> {
    #[account(
        mut,
        seeds = [b"pvix-state"],
        bump = pvix_state.bump,
    )]
    pub pvix_state: Account<'info, PVIXState>,

    // Cranker (permissionless — anyone can call)
    pub cranker: Signer<'info>,

    // Drift market accounts are passed via remaining_accounts
    // Layout: [PerpMarket0, Oracle0, PerpMarket1, Oracle1, ...]
}

// ---- Error Codes ----

#[error_code]
pub enum PVIXError {
    #[msg("Insufficient market accounts provided")]
    InsufficientMarkets,
    #[msg("Failed to deserialize Drift market account")]
    DeserializationFailed,
    #[msg("Oracle price is stale or invalid")]
    InvalidOracle,
    #[msg("Arithmetic overflow in pVIX computation")]
    MathOverflow,
}
