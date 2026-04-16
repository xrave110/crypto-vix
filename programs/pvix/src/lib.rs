use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

declare_id!("926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz");

pub const ORACLE_SEED: &[u8] = b"oracle";
pub const MARKET_SEED: &[u8] = b"market";
pub const YES_SEED: &[u8] = b"yes";
pub const NO_SEED: &[u8] = b"no";
pub const VAULT_SEED: &[u8] = b"vault";
pub const FAUCET_SEED: &[u8] = b"faucet";
pub const FAUCET_VAULT_SEED: &[u8] = b"faucet_vault";
pub const CLAIM_SEED: &[u8] = b"claim";

pub const COLLATERAL_DECIMALS: u8 = 6;
pub const FEE_BPS_DENOMINATOR: u64 = 10_000;
pub const MAX_FEE_BPS: u16 = 500;

#[cfg(not(feature = "test-utils"))]
pub const MIN_UPDATE_INTERVAL: i64 = 55 * 60;
#[cfg(feature = "test-utils")]
pub const MIN_UPDATE_INTERVAL: i64 = 10;

#[cfg(not(feature = "test-utils"))]
pub const MARKET_DURATION_SECS: i64 = 30 * 24 * 60 * 60;
#[cfg(feature = "test-utils")]
pub const MARKET_DURATION_SECS: i64 = 15;

#[cfg(not(feature = "test-utils"))]
pub const TRADING_BUFFER_SECS: i64 = 60 * 60;
#[cfg(feature = "test-utils")]
pub const TRADING_BUFFER_SECS: i64 = 3;

#[cfg(not(feature = "test-utils"))]
pub const ORACLE_STALENESS_MAX: i64 = 2 * 60 * 60;
#[cfg(feature = "test-utils")]
pub const ORACLE_STALENESS_MAX: i64 = 5;

#[cfg(not(feature = "test-utils"))]
pub const VOID_GRACE_SECS: i64 = 24 * 60 * 60;
#[cfg(feature = "test-utils")]
pub const VOID_GRACE_SECS: i64 = 10;

pub const SIDE_HIGHER: u8 = 0;
pub const SIDE_LOWER: u8 = 1;
pub const SIDE_VOID: u8 = 2;

#[program]
pub mod pvix {
    use super::*;

    pub fn initialize(
        ctx: Context<Initialize>,
        fee_bps: u16,
        collateral_mint: Pubkey,
        treasury: Pubkey,
    ) -> Result<()> {
        let oracle = &mut ctx.accounts.oracle;
        oracle.authority = ctx.accounts.authority.key();
        oracle.current_pvix = 0;
        oracle.regime = 0;
        oracle.last_updated = 0;
        oracle.update_count = 0;
        oracle.collateral_mint = collateral_mint;
        oracle.fee_bps = fee_bps;
        oracle.treasury = treasury;
        Ok(())
    }

    pub fn set_fee(ctx: Context<AdminOnly>, new_fee_bps: u16) -> Result<()> {
        let oracle = &mut ctx.accounts.oracle;
        require_keys_eq!(
            ctx.accounts.authority.key(),
            oracle.authority,
            PvixError::Unauthorized
        );
        require!(new_fee_bps <= MAX_FEE_BPS, PvixError::FeeTooHigh);
        oracle.fee_bps = new_fee_bps;
        Ok(())
    }

    pub fn set_treasury(ctx: Context<AdminOnly>, new_treasury: Pubkey) -> Result<()> {
        let oracle = &mut ctx.accounts.oracle;
        require_keys_eq!(
            ctx.accounts.authority.key(),
            oracle.authority,
            PvixError::Unauthorized
        );
        oracle.treasury = new_treasury;
        Ok(())
    }

    pub fn update_pvix(ctx: Context<UpdatePvix>, pvix_bps: u16, regime: u8) -> Result<()> {
        let oracle = &mut ctx.accounts.oracle;
        require_keys_eq!(
            ctx.accounts.authority.key(),
            oracle.authority,
            PvixError::Unauthorized
        );

        let now = Clock::get()?.unix_timestamp;
        if oracle.last_updated != 0 {
            require!(
                now.saturating_sub(oracle.last_updated) >= MIN_UPDATE_INTERVAL,
                PvixError::TooSoonToUpdate
            );
        }

        oracle.current_pvix = pvix_bps;
        oracle.regime = regime;
        oracle.last_updated = now;
        oracle.update_count = oracle
            .update_count
            .checked_add(1)
            .ok_or(PvixError::MathOverflow)?;
        Ok(())
    }

    pub fn create_market(
        ctx: Context<CreateMarket>,
        _market_id: u64,
        strike_bps: u16,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        market.market_id = _market_id;
        market.strike_bps = strike_bps;
        market.created_at = now;
        market.expiry = now
            .checked_add(MARKET_DURATION_SECS)
            .ok_or(PvixError::MathOverflow)?;
        market.settled = false;
        market.settlement_captured = false;
        market.settlement_pvix = 0;
        market.winning_side = 0;
        market.yes_mint = ctx.accounts.yes_mint.key();
        market.no_mint = ctx.accounts.no_mint.key();
        market.vault = ctx.accounts.vault.key();
        market.yes_supply = 0;
        market.no_supply = 0;
        market.total_collateral = 0;
        market.pool_after_fee = 0;
        market.bump = ctx.bumps.market;
        Ok(())
    }

    pub fn place_bet(
        ctx: Context<PlaceBet>,
        _market_id: u64,
        side: u8,
        amount: u64,
    ) -> Result<()> {
        require!(side == SIDE_HIGHER || side == SIDE_LOWER, PvixError::WrongSide);
        require!(amount > 0, PvixError::WrongSide);

        let market = &mut ctx.accounts.market;
        require!(!market.settled, PvixError::MarketAlreadySettled);

        let now = Clock::get()?.unix_timestamp;
        let close_at = market
            .expiry
            .checked_sub(TRADING_BUFFER_SECS)
            .ok_or(PvixError::MathOverflow)?;
        require!(now < close_at, PvixError::TradingClosed);

        let expected_mint = if side == SIDE_HIGHER {
            market.yes_mint
        } else {
            market.no_mint
        };
        require_keys_eq!(
            ctx.accounts.mint_to_issue.key(),
            expected_mint,
            PvixError::WrongSide
        );
        require_keys_eq!(
            ctx.accounts.vault.key(),
            market.vault,
            PvixError::WrongVault
        );

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_collateral_account.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            amount,
        )?;

        let market_id_bytes = market.market_id.to_le_bytes();
        let market_bump = market.bump;
        let seeds: &[&[u8]] = &[MARKET_SEED, market_id_bytes.as_ref(), &[market_bump]];
        let signer_seeds = &[seeds];

        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.mint_to_issue.to_account_info(),
                    to: ctx.accounts.user_token_account.to_account_info(),
                    authority: market.to_account_info(),
                },
                signer_seeds,
            ),
            amount,
        )?;

        if side == SIDE_HIGHER {
            market.yes_supply = market
                .yes_supply
                .checked_add(amount)
                .ok_or(PvixError::MathOverflow)?;
        } else {
            market.no_supply = market
                .no_supply
                .checked_add(amount)
                .ok_or(PvixError::MathOverflow)?;
        }
        market.total_collateral = market
            .total_collateral
            .checked_add(amount)
            .ok_or(PvixError::MathOverflow)?;

        Ok(())
    }

    pub fn capture_settlement(ctx: Context<CaptureSettlement>, _market_id: u64) -> Result<()> {
        let oracle = &ctx.accounts.oracle;
        let market = &mut ctx.accounts.market;

        require!(!market.settlement_captured, PvixError::AlreadyCaptured);
        require!(!market.settled, PvixError::MarketAlreadySettled);

        let now = Clock::get()?.unix_timestamp;
        let trading_close = market
            .expiry
            .checked_sub(TRADING_BUFFER_SECS)
            .ok_or(PvixError::MathOverflow)?;
        require!(now >= trading_close, PvixError::TradingStillOpen);

        let min_fresh = trading_close
            .checked_sub(ORACLE_STALENESS_MAX)
            .ok_or(PvixError::MathOverflow)?;
        require!(
            oracle.last_updated >= min_fresh && oracle.last_updated <= trading_close,
            PvixError::StaleOracle
        );

        market.settlement_pvix = oracle.current_pvix;
        market.settlement_captured = true;
        Ok(())
    }

    pub fn void_market(ctx: Context<VoidMarket>, _market_id: u64) -> Result<()> {
        let oracle = &ctx.accounts.oracle;
        let market = &mut ctx.accounts.market;

        require!(!market.settled, PvixError::MarketAlreadySettled);

        let now = Clock::get()?.unix_timestamp;
        let void_deadline = market
            .expiry
            .checked_add(VOID_GRACE_SECS)
            .ok_or(PvixError::MathOverflow)?;
        require!(now >= void_deadline, PvixError::VoidGraceNotElapsed);

        // Void is only valid when the capture path is truly dead:
        // oracle.last_updated is NOT in [trading_close - STALENESS, trading_close].
        let trading_close = market
            .expiry
            .checked_sub(TRADING_BUFFER_SECS)
            .ok_or(PvixError::MathOverflow)?;
        let min_fresh = trading_close
            .checked_sub(ORACLE_STALENESS_MAX)
            .ok_or(PvixError::MathOverflow)?;
        let capture_viable =
            oracle.last_updated >= min_fresh && oracle.last_updated <= trading_close;
        require!(!capture_viable, PvixError::CaptureStillViable);

        market.settled = true;
        market.winning_side = SIDE_VOID;
        market.pool_after_fee = market.total_collateral;
        market.settlement_pvix = 0;
        market.settlement_captured = true;
        Ok(())
    }

    pub fn settle_market(ctx: Context<SettleMarket>, _market_id: u64) -> Result<()> {
        let oracle = &ctx.accounts.oracle;
        let market = &mut ctx.accounts.market;

        require!(!market.settled, PvixError::MarketAlreadySettled);
        require!(market.settlement_captured, PvixError::NotCaptured);

        let now = Clock::get()?.unix_timestamp;
        require!(now >= market.expiry, PvixError::MarketNotExpired);

        let winning_side = if market.settlement_pvix > market.strike_bps {
            SIDE_HIGHER
        } else if market.settlement_pvix < market.strike_bps {
            SIDE_LOWER
        } else {
            SIDE_VOID
        };

        let mut fee: u64 = 0;
        if winning_side != SIDE_VOID && market.total_collateral > 0 && oracle.fee_bps > 0 {
            fee = (market.total_collateral as u128)
                .checked_mul(oracle.fee_bps as u128)
                .ok_or(PvixError::MathOverflow)?
                .checked_div(FEE_BPS_DENOMINATOR as u128)
                .ok_or(PvixError::MathOverflow)? as u64;
        }

        let pool_after_fee = market
            .total_collateral
            .checked_sub(fee)
            .ok_or(PvixError::MathOverflow)?;

        market.settled = true;
        market.winning_side = winning_side;
        market.pool_after_fee = pool_after_fee;

        if fee > 0 {
            let market_id_bytes = market.market_id.to_le_bytes();
            let market_bump = market.bump;
            let seeds: &[&[u8]] = &[MARKET_SEED, market_id_bytes.as_ref(), &[market_bump]];
            let signer = &[seeds];

            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.treasury_token_account.to_account_info(),
                        authority: market.to_account_info(),
                    },
                    signer,
                ),
                fee,
            )?;
        }

        Ok(())
    }

    pub fn init_faucet(
        ctx: Context<InitFaucet>,
        drip_amount: u64,
        cooldown_secs: i64,
    ) -> Result<()> {
        require!(drip_amount > 0, PvixError::FaucetBadConfig);
        require!(cooldown_secs > 0, PvixError::FaucetBadConfig);

        let faucet = &mut ctx.accounts.faucet;
        faucet.authority = ctx.accounts.authority.key();
        faucet.collateral_mint = ctx.accounts.collateral_mint.key();
        faucet.vault = ctx.accounts.faucet_vault.key();
        faucet.drip_amount = drip_amount;
        faucet.cooldown_secs = cooldown_secs;
        faucet.total_claims = 0;
        faucet.bump = ctx.bumps.faucet;
        Ok(())
    }

    pub fn fund_faucet(ctx: Context<FundFaucet>, amount: u64) -> Result<()> {
        require!(amount > 0, PvixError::FaucetBadConfig);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.funder_token_account.to_account_info(),
                    to: ctx.accounts.faucet_vault.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            amount,
        )?;
        Ok(())
    }

    pub fn close_faucet(ctx: Context<CloseFaucet>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.authority.key(),
            ctx.accounts.faucet.authority,
            PvixError::Unauthorized
        );

        let faucet_bump = ctx.accounts.faucet.bump;
        let seeds: &[&[u8]] = &[FAUCET_SEED, &[faucet_bump]];
        let signer = &[seeds];

        let vault_amount = ctx.accounts.faucet_vault.amount;
        if vault_amount > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.faucet_vault.to_account_info(),
                        to: ctx.accounts.authority_token_account.to_account_info(),
                        authority: ctx.accounts.faucet.to_account_info(),
                    },
                    signer,
                ),
                vault_amount,
            )?;
        }

        token::close_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            token::CloseAccount {
                account: ctx.accounts.faucet_vault.to_account_info(),
                destination: ctx.accounts.authority.to_account_info(),
                authority: ctx.accounts.faucet.to_account_info(),
            },
            signer,
        ))?;

        Ok(())
    }

    pub fn claim_faucet(ctx: Context<ClaimFaucet>) -> Result<()> {
        let faucet = &mut ctx.accounts.faucet;
        let claim = &mut ctx.accounts.claim_record;
        let now = Clock::get()?.unix_timestamp;

        if claim.last_claim != 0 {
            let elapsed = now.saturating_sub(claim.last_claim);
            require!(elapsed >= faucet.cooldown_secs, PvixError::FaucetCooldownActive);
        }

        require!(
            ctx.accounts.faucet_vault.amount >= faucet.drip_amount,
            PvixError::FaucetEmpty
        );

        let faucet_bump = faucet.bump;
        let seeds: &[&[u8]] = &[FAUCET_SEED, &[faucet_bump]];
        let signer = &[seeds];

        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.faucet_vault.to_account_info(),
                    to: ctx.accounts.claimer_token_account.to_account_info(),
                    authority: faucet.to_account_info(),
                },
                signer,
            ),
            faucet.drip_amount,
        )?;

        claim.claimer = ctx.accounts.claimer.key();
        claim.last_claim = now;
        claim.claim_count = claim.claim_count.checked_add(1).ok_or(PvixError::MathOverflow)?;
        claim.bump = ctx.bumps.claim_record;

        faucet.total_claims = faucet
            .total_claims
            .checked_add(1)
            .ok_or(PvixError::MathOverflow)?;
        Ok(())
    }

    pub fn redeem(ctx: Context<Redeem>, _market_id: u64, amount: u64) -> Result<()> {
        require!(amount > 0, PvixError::WrongSide);
        let market = &ctx.accounts.market;
        require!(market.settled, PvixError::MarketNotSettled);

        let burn_mint_key = ctx.accounts.burn_mint.key();

        let payout: u64 = if market.winning_side == SIDE_VOID {
            require!(
                burn_mint_key == market.yes_mint || burn_mint_key == market.no_mint,
                PvixError::WrongSide
            );
            amount
        } else {
            let (winning_mint, winning_supply) = if market.winning_side == SIDE_HIGHER {
                (market.yes_mint, market.yes_supply)
            } else {
                (market.no_mint, market.no_supply)
            };
            require_keys_eq!(burn_mint_key, winning_mint, PvixError::WrongSide);
            require!(winning_supply > 0, PvixError::WrongSide);

            (amount as u128)
                .checked_mul(market.pool_after_fee as u128)
                .ok_or(PvixError::MathOverflow)?
                .checked_div(winning_supply as u128)
                .ok_or(PvixError::MathOverflow)? as u64
        };

        token::burn(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Burn {
                    mint: ctx.accounts.burn_mint.to_account_info(),
                    from: ctx.accounts.user_token_account.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            amount,
        )?;

        if payout > 0 {
            let market_id_bytes = market.market_id.to_le_bytes();
            let market_bump = market.bump;
            let seeds: &[&[u8]] = &[MARKET_SEED, market_id_bytes.as_ref(), &[market_bump]];
            let signer = &[seeds];

            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.user_collateral_account.to_account_info(),
                        authority: market.to_account_info(),
                    },
                    signer,
                ),
                payout,
            )?;
        }

        Ok(())
    }
}

#[account]
pub struct OracleState {
    pub authority: Pubkey,
    pub current_pvix: u16,
    pub regime: u8,
    pub last_updated: i64,
    pub update_count: u64,
    pub collateral_mint: Pubkey,
    pub fee_bps: u16,
    pub treasury: Pubkey,
}

impl OracleState {
    pub const SIZE: usize = 8 + 32 + 2 + 1 + 8 + 8 + 32 + 2 + 32;
}

#[account]
pub struct Market {
    pub market_id: u64,
    pub strike_bps: u16,
    pub created_at: i64,
    pub expiry: i64,
    pub settled: bool,
    pub settlement_captured: bool,
    pub settlement_pvix: u16,
    pub winning_side: u8,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub vault: Pubkey,
    pub yes_supply: u64,
    pub no_supply: u64,
    pub total_collateral: u64,
    pub pool_after_fee: u64,
    pub bump: u8,
}

impl Market {
    pub const SIZE: usize = 8 + 8 + 2 + 8 + 8 + 1 + 1 + 2 + 1 + 32 + 32 + 32 + 8 + 8 + 8 + 8 + 1;
}

#[account]
pub struct FaucetState {
    pub authority: Pubkey,
    pub collateral_mint: Pubkey,
    pub vault: Pubkey,
    pub drip_amount: u64,
    pub cooldown_secs: i64,
    pub total_claims: u64,
    pub bump: u8,
}

impl FaucetState {
    pub const SIZE: usize = 8 + 32 + 32 + 32 + 8 + 8 + 8 + 1;
}

#[account]
pub struct ClaimRecord {
    pub claimer: Pubkey,
    pub last_claim: i64,
    pub claim_count: u64,
    pub bump: u8,
}

impl ClaimRecord {
    pub const SIZE: usize = 8 + 32 + 8 + 8 + 1;
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(
        init,
        payer = authority,
        space = OracleState::SIZE,
        seeds = [ORACLE_SEED],
        bump
    )]
    pub oracle: Account<'info, OracleState>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdatePvix<'info> {
    #[account(mut, seeds = [ORACLE_SEED], bump)]
    pub oracle: Account<'info, OracleState>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    #[account(mut, seeds = [ORACLE_SEED], bump)]
    pub oracle: Account<'info, OracleState>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct CreateMarket<'info> {
    #[account(
        seeds = [ORACLE_SEED],
        bump,
        has_one = authority @ PvixError::Unauthorized,
    )]
    pub oracle: Account<'info, OracleState>,

    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = Market::SIZE,
        seeds = [MARKET_SEED, market_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub market: Account<'info, Market>,

    #[account(
        init,
        payer = authority,
        mint::decimals = COLLATERAL_DECIMALS,
        mint::authority = market,
        seeds = [YES_SEED, market_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub yes_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = authority,
        mint::decimals = COLLATERAL_DECIMALS,
        mint::authority = market,
        seeds = [NO_SEED, market_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub no_mint: Account<'info, Mint>,

    #[account(address = oracle.collateral_mint @ PvixError::WrongCollateralMint)]
    pub collateral_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = authority,
        token::mint = collateral_mint,
        token::authority = market,
        seeds = [VAULT_SEED, market_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub vault: Account<'info, TokenAccount>,

    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct PlaceBet<'info> {
    #[account(
        mut,
        seeds = [MARKET_SEED, market_id.to_le_bytes().as_ref()],
        bump = market.bump,
    )]
    pub market: Account<'info, Market>,

    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,

    #[account(mut)]
    pub mint_to_issue: Account<'info, Mint>,

    #[account(
        mut,
        constraint = user_token_account.mint == mint_to_issue.key() @ PvixError::WrongSide,
        constraint = user_token_account.owner == user.key() @ PvixError::WrongSide,
    )]
    pub user_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = user_collateral_account.owner == user.key() @ PvixError::WrongSide,
    )]
    pub user_collateral_account: Account<'info, TokenAccount>,

    #[account(mut)]
    pub user: Signer<'info>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct CaptureSettlement<'info> {
    #[account(seeds = [ORACLE_SEED], bump)]
    pub oracle: Account<'info, OracleState>,

    #[account(
        mut,
        seeds = [MARKET_SEED, market_id.to_le_bytes().as_ref()],
        bump = market.bump,
    )]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct VoidMarket<'info> {
    #[account(seeds = [ORACLE_SEED], bump)]
    pub oracle: Account<'info, OracleState>,

    #[account(
        mut,
        seeds = [MARKET_SEED, market_id.to_le_bytes().as_ref()],
        bump = market.bump,
    )]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct SettleMarket<'info> {
    #[account(seeds = [ORACLE_SEED], bump)]
    pub oracle: Account<'info, OracleState>,

    #[account(
        mut,
        seeds = [MARKET_SEED, market_id.to_le_bytes().as_ref()],
        bump = market.bump,
    )]
    pub market: Account<'info, Market>,

    #[account(mut, address = market.vault @ PvixError::WrongVault)]
    pub vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = treasury_token_account.owner == oracle.treasury @ PvixError::WrongTreasury,
        constraint = treasury_token_account.mint == oracle.collateral_mint @ PvixError::WrongCollateralMint,
    )]
    pub treasury_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct Redeem<'info> {
    #[account(
        seeds = [MARKET_SEED, market_id.to_le_bytes().as_ref()],
        bump = market.bump,
    )]
    pub market: Account<'info, Market>,

    #[account(mut, address = market.vault @ PvixError::WrongVault)]
    pub vault: Account<'info, TokenAccount>,

    #[account(mut)]
    pub burn_mint: Account<'info, Mint>,

    #[account(
        mut,
        constraint = user_token_account.mint == burn_mint.key() @ PvixError::WrongSide,
        constraint = user_token_account.owner == user.key() @ PvixError::WrongSide,
    )]
    pub user_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = user_collateral_account.owner == user.key() @ PvixError::WrongSide,
        constraint = user_collateral_account.mint == vault.mint @ PvixError::WrongCollateralMint,
    )]
    pub user_collateral_account: Account<'info, TokenAccount>,

    pub user: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct InitFaucet<'info> {
    #[account(
        init,
        payer = authority,
        space = FaucetState::SIZE,
        seeds = [FAUCET_SEED],
        bump,
    )]
    pub faucet: Account<'info, FaucetState>,

    pub collateral_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = authority,
        token::mint = collateral_mint,
        token::authority = faucet,
        seeds = [FAUCET_VAULT_SEED],
        bump,
    )]
    pub faucet_vault: Account<'info, TokenAccount>,

    #[account(mut)]
    pub authority: Signer<'info>,

    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct FundFaucet<'info> {
    #[account(seeds = [FAUCET_SEED], bump = faucet.bump)]
    pub faucet: Account<'info, FaucetState>,

    #[account(
        mut,
        seeds = [FAUCET_VAULT_SEED],
        bump,
        constraint = faucet_vault.key() == faucet.vault @ PvixError::WrongVault,
    )]
    pub faucet_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = funder_token_account.owner == funder.key() @ PvixError::WrongSide,
        constraint = funder_token_account.mint == faucet.collateral_mint @ PvixError::WrongCollateralMint,
    )]
    pub funder_token_account: Account<'info, TokenAccount>,

    pub funder: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CloseFaucet<'info> {
    #[account(
        mut,
        close = authority,
        seeds = [FAUCET_SEED],
        bump = faucet.bump,
    )]
    pub faucet: Account<'info, FaucetState>,

    #[account(
        mut,
        seeds = [FAUCET_VAULT_SEED],
        bump,
        constraint = faucet_vault.key() == faucet.vault @ PvixError::WrongVault,
    )]
    pub faucet_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = authority_token_account.owner == authority.key() @ PvixError::WrongSide,
        constraint = authority_token_account.mint == faucet.collateral_mint @ PvixError::WrongCollateralMint,
    )]
    pub authority_token_account: Account<'info, TokenAccount>,

    #[account(mut)]
    pub authority: Signer<'info>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ClaimFaucet<'info> {
    #[account(mut, seeds = [FAUCET_SEED], bump = faucet.bump)]
    pub faucet: Account<'info, FaucetState>,

    #[account(
        mut,
        seeds = [FAUCET_VAULT_SEED],
        bump,
        constraint = faucet_vault.key() == faucet.vault @ PvixError::WrongVault,
    )]
    pub faucet_vault: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = claimer,
        space = ClaimRecord::SIZE,
        seeds = [CLAIM_SEED, claimer.key().as_ref()],
        bump,
    )]
    pub claim_record: Account<'info, ClaimRecord>,

    #[account(
        mut,
        constraint = claimer_token_account.owner == claimer.key() @ PvixError::WrongSide,
        constraint = claimer_token_account.mint == faucet.collateral_mint @ PvixError::WrongCollateralMint,
    )]
    pub claimer_token_account: Account<'info, TokenAccount>,

    #[account(mut)]
    pub claimer: Signer<'info>,

    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
}

#[error_code]
pub enum PvixError {
    #[msg("Caller is not the oracle authority")]
    Unauthorized,
    #[msg("Oracle was updated too recently (55 min rate-limit)")]
    TooSoonToUpdate,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Collateral mint does not match oracle configuration")]
    WrongCollateralMint,
    #[msg("Trading window for this market is closed")]
    TradingClosed,
    #[msg("Invalid side or mint for the requested bet")]
    WrongSide,
    #[msg("Vault account does not match market configuration")]
    WrongVault,
    #[msg("Market is already settled")]
    MarketAlreadySettled,
    #[msg("Market has not yet expired")]
    MarketNotExpired,
    #[msg("Market has not been settled yet")]
    MarketNotSettled,
    #[msg("Oracle data is too stale for settlement")]
    StaleOracle,
    #[msg("Treasury token account does not match oracle treasury")]
    WrongTreasury,
    #[msg("Requested fee exceeds MAX_FEE_BPS cap")]
    FeeTooHigh,
    #[msg("Settlement value already captured for this market")]
    AlreadyCaptured,
    #[msg("Trading is still open — capture can only happen after trading_close")]
    TradingStillOpen,
    #[msg("Settlement has not been captured — call capture_settlement first")]
    NotCaptured,
    #[msg("Void grace period has not elapsed")]
    VoidGraceNotElapsed,
    #[msg("Cannot void: oracle is still eligible for capture")]
    CaptureStillViable,
    #[msg("Faucet cooldown is still active for this wallet")]
    FaucetCooldownActive,
    #[msg("Faucet vault has insufficient balance for a claim")]
    FaucetEmpty,
    #[msg("Faucet drip amount or cooldown must be greater than zero")]
    FaucetBadConfig,
}
