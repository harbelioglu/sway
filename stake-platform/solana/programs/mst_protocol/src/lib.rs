//! MST protokolü
//!
//! - Token (MST) yalnızca bu programın kurallarıyla basılır veya yakılır; basma yetkisi
//!   programın `config` hesabındadır (PDA), hiçbir kişide değildir.
//! - Alım: kullanıcı USDT gönderir, USDT kasaya girer, program fiyat eğrisine göre MST basar.
//! - Satım: kullanıcının MST'si yakılır, karşılığı USDT kasadan ödenir.
//! - Fiyat eğrisi: kasa (R) ile arz (S) arasında R ~ S² ilişkisi korunur, anlık fiyat 2R/S'dir.
//!   Alım fiyatı yükseltir, satım düşürür. Ödemeler her zaman kasadan karşılanabilir:
//!   arzın tamamı satılsa bile ödenen toplam kasadaki USDT'yi aşamaz.
//! - Stake: kullanıcı MST'yi programa kilitler, ödül günlük orana göre program tarafından basılır.
//!   Basılan ödül arzı artırır, kasa değişmez; bu yüzden ödül basıldıkça fiyat düşer.
//! - Yönetici yalnızca planları, ücreti ve duraklatmayı değiştirebilir; token basamaz,
//!   kasadan para çekemez. Yönetici yetkisi kalıcı olarak bırakılabilir.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{
    self, Burn, Mint, MintTo, TokenAccount, TokenInterface, TokenMetadataInitialize, TransferChecked,
};

declare_id!("5TET1mcBVV1FWr1S78iH74t3bg3MMNmtYTggp9Dyu32W");

pub const DECIMALS: u8 = 6;
pub const DAY: i64 = 86_400;
pub const BPS: u128 = 10_000;
pub const MAX_PLANS: usize = 4;
pub const MAX_FEE_BPS: u16 = 500; // %5
pub const MAX_DAILY_BPS: u16 = 1_000; // günlük %10
pub const MAX_PENALTY_BPS: u16 = 5_000; // %50

const CONFIG_SEED: &[u8] = b"config";
const E18: u128 = 1_000_000_000_000_000_000;
const E12: u128 = 1_000_000_000_000;
const E9: u128 = 1_000_000_000;

#[program]
pub mod mst_protocol {
    use super::*;

    /// Token'ı, kasayı ve stake kasasını oluşturur. Bir kez çalışır.
    pub fn initialize(ctx: Context<Initialize>, args: InitArgs) -> Result<()> {
        require!(args.fee_bps <= MAX_FEE_BPS, MstError::InvalidFee);
        for p in args.plans.iter() {
            validate_plan(p)?;
        }
        require!(args.name.len() <= 32 && args.symbol.len() <= 10 && args.uri.len() <= 200, MstError::MetadataTooLong);

        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.payer.key();
        config.mint = ctx.accounts.mint.key();
        config.reserve_mint = ctx.accounts.reserve_mint.key();
        config.reserve_vault = ctx.accounts.reserve_vault.key();
        config.stake_vault = ctx.accounts.stake_vault.key();
        config.fee_recipient = ctx.accounts.fee_recipient.key();
        config.fee_bps = args.fee_bps;
        config.paused = false;
        config.liquidity_seeded = false;
        config.total_staked = 0;
        config.plans = args.plans;
        config.bump = ctx.bumps.config;

        // Token-2022 meta verisi (ad, sembol, logo adresi) token hesabının içinde tutulur.
        let extra = 12 + 80 + args.name.len() + args.symbol.len() + args.uri.len() + 64;
        let lamports = Rent::get()?.minimum_balance(extra);
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.payer.to_account_info(),
                    to: ctx.accounts.mint.to_account_info(),
                },
            ),
            lamports,
        )?;
        let seeds: &[&[u8]] = &[CONFIG_SEED, &[ctx.bumps.config]];
        token_interface::token_metadata_initialize(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TokenMetadataInitialize {
                    program_id: ctx.accounts.token_program.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    metadata: ctx.accounts.mint.to_account_info(),
                    mint_authority: ctx.accounts.config.to_account_info(),
                    update_authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            args.name,
            args.symbol,
            args.uri,
        )?;
        Ok(())
    }

    /// İlk likidite: yönetici kasaya USDT koyar, karşılığında MST alır. Başlangıç fiyatı
    /// 2 × reserve_amount / token_amount olur. Yalnızca bir kez, arz sıfırken çalışır.
    pub fn seed_liquidity(ctx: Context<SeedLiquidity>, reserve_amount: u64, token_amount: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.liquidity_seeded, MstError::AlreadySeeded);
        require!(ctx.accounts.mint.supply == 0, MstError::AlreadySeeded);
        require!(reserve_amount > 0 && token_amount > 0, MstError::ZeroAmount);

        transfer_reserve_in(
            &ctx.accounts.reserve_token_program,
            &ctx.accounts.admin_reserve,
            &ctx.accounts.reserve_vault,
            &ctx.accounts.reserve_mint,
            &ctx.accounts.admin,
            reserve_amount,
        )?;
        mint_tokens(
            &ctx.accounts.token_program,
            &ctx.accounts.mint,
            &ctx.accounts.admin_token.to_account_info(),
            &ctx.accounts.config,
            token_amount,
        )?;
        ctx.accounts.config.liquidity_seeded = true;
        Ok(())
    }

    /// USDT ile MST al. `min_tokens_out` fiyat kaymasına karşı korumadır.
    pub fn buy(ctx: Context<Buy>, reserve_in: u64, min_tokens_out: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.paused, MstError::Paused);
        require!(config.liquidity_seeded, MstError::NotSeeded);
        require!(reserve_in > 0, MstError::ZeroAmount);

        let fee = mul_div(reserve_in as u128, config.fee_bps as u128, BPS) as u64;
        let net = reserve_in - fee;
        let r = ctx.accounts.reserve_vault.amount;
        let s = ctx.accounts.mint.supply;
        let minted = tokens_for_reserve(r, s, net)?;
        require!(minted > 0, MstError::ZeroAmount);
        require!(minted >= min_tokens_out, MstError::Slippage);

        transfer_reserve_in(
            &ctx.accounts.reserve_token_program,
            &ctx.accounts.buyer_reserve,
            &ctx.accounts.reserve_vault,
            &ctx.accounts.reserve_mint,
            &ctx.accounts.buyer,
            net,
        )?;
        if fee > 0 {
            transfer_reserve_in(
                &ctx.accounts.reserve_token_program,
                &ctx.accounts.buyer_reserve,
                &ctx.accounts.fee_recipient,
                &ctx.accounts.reserve_mint,
                &ctx.accounts.buyer,
                fee,
            )?;
        }
        mint_tokens(
            &ctx.accounts.token_program,
            &ctx.accounts.mint,
            &ctx.accounts.buyer_token.to_account_info(),
            &ctx.accounts.config,
            minted,
        )?;
        emit!(TradeEvent {
            user: ctx.accounts.buyer.key(),
            is_buy: true,
            tokens: minted,
            reserve: reserve_in,
            fee,
            reserve_after: r + net,
            supply_after: s + minted,
            ts: Clock::get()?.unix_timestamp,
        });
        Ok(())
    }

    /// MST sat: token yakılır, karşılığı USDT kasadan ödenir. Duraklatma satışı engellemez.
    pub fn sell(ctx: Context<Sell>, tokens_in: u64, min_reserve_out: u64) -> Result<()> {
        require!(tokens_in > 0, MstError::ZeroAmount);
        let r = ctx.accounts.reserve_vault.amount;
        let s = ctx.accounts.mint.supply;
        let gross = reserve_for_tokens(r, s, tokens_in)?;
        let fee = mul_div(gross as u128, ctx.accounts.config.fee_bps as u128, BPS) as u64;
        let out = gross - fee;
        require!(out > 0, MstError::ZeroAmount);
        require!(out >= min_reserve_out, MstError::Slippage);

        token_interface::burn(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Burn {
                    mint: ctx.accounts.mint.to_account_info(),
                    from: ctx.accounts.seller_token.to_account_info(),
                    authority: ctx.accounts.seller.to_account_info(),
                },
            ),
            tokens_in,
        )?;
        transfer_reserve_out(
            &ctx.accounts.reserve_token_program,
            &ctx.accounts.reserve_vault,
            &ctx.accounts.seller_reserve,
            &ctx.accounts.reserve_mint,
            &ctx.accounts.config,
            out,
        )?;
        if fee > 0 {
            transfer_reserve_out(
                &ctx.accounts.reserve_token_program,
                &ctx.accounts.reserve_vault,
                &ctx.accounts.fee_recipient,
                &ctx.accounts.reserve_mint,
                &ctx.accounts.config,
                fee,
            )?;
        }
        emit!(TradeEvent {
            user: ctx.accounts.seller.key(),
            is_buy: false,
            tokens: tokens_in,
            reserve: gross,
            fee,
            reserve_after: r - gross,
            supply_after: s - tokens_in,
            ts: Clock::get()?.unix_timestamp,
        });
        Ok(())
    }

    /// MST'yi bir plana kilitle. `nonce` kullanıcının bu stake'e verdiği benzersiz sayıdır.
    pub fn stake(ctx: Context<Stake>, nonce: u64, plan_index: u8, amount: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.paused, MstError::Paused);
        let plan = *config.plans.get(plan_index as usize).ok_or(MstError::PlanNotFound)?;
        require!(plan.active, MstError::PlanNotFound);
        require!(amount > 0 && amount >= plan.min_amount, MstError::BelowMinimum);

        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.owner_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.stake_vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
            DECIMALS,
        )?;
        let now = Clock::get()?.unix_timestamp;
        let pos = &mut ctx.accounts.position;
        pos.owner = ctx.accounts.owner.key();
        pos.nonce = nonce;
        pos.plan_index = plan_index;
        pos.amount = amount;
        pos.daily_bps = plan.daily_bps;
        pos.penalty_bps = plan.penalty_bps;
        pos.start_ts = now;
        pos.unlock_ts = now + plan.lock_days as i64 * DAY;
        pos.last_ts = now;
        pos.claimed = 0;
        pos.bump = ctx.bumps.position;
        ctx.accounts.config.total_staked += amount;
        Ok(())
    }

    /// Biriken ödülü bas: cüzdana (`compound = false`) ya da stake'e ekle (`compound = true`).
    pub fn claim(ctx: Context<Claim>, compound: bool) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let reward = pending_reward(&ctx.accounts.position, now);
        require!(reward > 0, MstError::NothingToClaim);
        let dest = if compound {
            ctx.accounts.stake_vault.to_account_info()
        } else {
            ctx.accounts.owner_token.to_account_info()
        };
        mint_tokens(&ctx.accounts.token_program, &ctx.accounts.mint, &dest, &ctx.accounts.config, reward)?;
        let pos = &mut ctx.accounts.position;
        pos.last_ts = now.min(accrual_end(pos));
        pos.claimed += reward;
        if compound {
            pos.amount += reward;
            ctx.accounts.config.total_staked += reward;
        }
        emit!(ClaimEvent { owner: pos.owner, nonce: pos.nonce, reward, compound });
        Ok(())
    }

    /// Stake'i bitir. Vade dolduysa ana para + biriken ödül; dolmadıysa ana paradan ceza
    /// kesilip yakılır ve biriken ödül iptal olur.
    pub fn unstake(ctx: Context<Unstake>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let pos = &ctx.accounts.position;
        let amount = pos.amount;
        let early = now < pos.unlock_ts;
        let penalty = if early { mul_div(amount as u128, pos.penalty_bps as u128, BPS) as u64 } else { 0 };
        let reward = if early { 0 } else { pending_reward(pos, now) };
        let seeds: &[&[u8]] = &[CONFIG_SEED, &[ctx.accounts.config.bump]];

        if penalty > 0 {
            token_interface::burn(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Burn {
                        mint: ctx.accounts.mint.to_account_info(),
                        from: ctx.accounts.stake_vault.to_account_info(),
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    &[seeds],
                ),
                penalty,
            )?;
        }
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.stake_vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.owner_token.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            amount - penalty,
            DECIMALS,
        )?;
        if reward > 0 {
            mint_tokens(
                &ctx.accounts.token_program,
                &ctx.accounts.mint,
                &ctx.accounts.owner_token.to_account_info(),
                &ctx.accounts.config,
                reward,
            )?;
        }
        ctx.accounts.config.total_staked -= amount;
        emit!(UnstakeEvent { owner: pos.owner, nonce: pos.nonce, returned: amount - penalty, penalty, reward });
        Ok(())
    }

    // ------------------------------------------------------------------ yönetim

    /// Plan ekle/değiştir. Yalnızca yeni stake'leri etkiler.
    pub fn set_plan(ctx: Context<Admin>, index: u8, plan: Plan) -> Result<()> {
        validate_plan(&plan)?;
        let slot = ctx.accounts.config.plans.get_mut(index as usize).ok_or(MstError::PlanNotFound)?;
        *slot = plan;
        Ok(())
    }

    /// Alım ve yeni stake'i durdur/aç. Satış, ödül çekme ve stake bitirme her zaman açıktır.
    pub fn set_paused(ctx: Context<Admin>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        Ok(())
    }

    pub fn set_fee(ctx: Context<Admin>, fee_bps: u16) -> Result<()> {
        require!(fee_bps <= MAX_FEE_BPS, MstError::InvalidFee);
        ctx.accounts.config.fee_bps = fee_bps;
        Ok(())
    }

    /// Yöneticiyi devret. `Pubkey::default()` verilirse yönetici kalıcı olarak kaldırılır.
    pub fn transfer_admin(ctx: Context<Admin>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.admin = new_admin;
        Ok(())
    }
}

// ---------------------------------------------------------------------- hesaplar

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub mint: Pubkey,
    pub reserve_mint: Pubkey,
    pub reserve_vault: Pubkey,
    pub stake_vault: Pubkey,
    pub fee_recipient: Pubkey,
    pub fee_bps: u16,
    pub paused: bool,
    pub liquidity_seeded: bool,
    pub total_staked: u64,
    pub plans: [Plan; MAX_PLANS],
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace, PartialEq, Debug)]
pub struct Plan {
    pub lock_days: u16,
    /// Günlük getiri, baz puan (150 = günlük %1,5)
    pub daily_bps: u16,
    /// Vade dolmadan çıkışta ana paradan kesilip yakılan oran
    pub penalty_bps: u16,
    pub min_amount: u64,
    pub active: bool,
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub nonce: u64,
    pub plan_index: u8,
    pub amount: u64,
    pub daily_bps: u16,
    pub penalty_bps: u16,
    pub start_ts: i64,
    pub unlock_ts: i64,
    pub last_ts: i64,
    pub claimed: u64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitArgs {
    pub name: String,
    pub symbol: String,
    pub uri: String,
    pub fee_bps: u16,
    pub plans: [Plan; MAX_PLANS],
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init,
        payer = payer,
        seeds = [b"mint"],
        bump,
        mint::decimals = DECIMALS,
        mint::authority = config,
        mint::token_program = token_program,
        extensions::metadata_pointer::authority = config,
        extensions::metadata_pointer::metadata_address = mint,
    )]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mint::token_program = reserve_token_program)]
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init,
        payer = payer,
        seeds = [b"reserve"],
        bump,
        token::mint = reserve_mint,
        token::authority = config,
        token::token_program = reserve_token_program,
    )]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init,
        payer = payer,
        seeds = [b"stake_vault"],
        bump,
        token::mint = mint,
        token::authority = config,
        token::token_program = token_program,
    )]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(token::mint = reserve_mint, token::token_program = reserve_token_program)]
    pub fee_recipient: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token2022>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SeedLiquidity<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ MstError::Unauthorized,
        has_one = mint,
        has_one = reserve_mint,
        has_one = reserve_vault,
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = reserve_mint, token::authority = admin, token::token_program = reserve_token_program)]
    pub admin_reserve: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = admin,
        associated_token::mint = mint,
        associated_token::authority = admin,
        associated_token::token_program = token_program,
    )]
    pub admin_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token2022>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Buy<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = mint,
        has_one = reserve_mint,
        has_one = reserve_vault,
        has_one = fee_recipient,
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub fee_recipient: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = reserve_mint, token::authority = buyer, token::token_program = reserve_token_program)]
    pub buyer_reserve: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = buyer,
        associated_token::mint = mint,
        associated_token::authority = buyer,
        associated_token::token_program = token_program,
    )]
    pub buyer_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token2022>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Sell<'info> {
    #[account(mut)]
    pub seller: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = mint,
        has_one = reserve_mint,
        has_one = reserve_vault,
        has_one = fee_recipient,
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub fee_recipient: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = seller, token::token_program = token_program)]
    pub seller_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = reserve_mint, token::authority = seller, token::token_program = reserve_token_program)]
    pub seller_reserve: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token2022>,
    pub reserve_token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct Stake<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = mint, has_one = stake_vault)]
    pub config: Box<Account<'info, Config>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner, token::token_program = token_program)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init,
        payer = owner,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"position", owner.key().as_ref(), &nonce.to_le_bytes()],
        bump,
    )]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = mint, has_one = stake_vault)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner, token::token_program = token_program)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        seeds = [b"position", owner.key().as_ref(), &position.nonce.to_le_bytes()],
        bump = position.bump,
        has_one = owner @ MstError::Unauthorized,
    )]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token2022>,
}

#[derive(Accounts)]
pub struct Unstake<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = mint, has_one = stake_vault)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner, token::token_program = token_program)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        close = owner,
        seeds = [b"position", owner.key().as_ref(), &position.nonce.to_le_bytes()],
        bump = position.bump,
        has_one = owner @ MstError::Unauthorized,
    )]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token2022>,
}

#[derive(Accounts)]
pub struct Admin<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ MstError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
}

// ---------------------------------------------------------------------- olaylar

#[event]
pub struct TradeEvent {
    pub user: Pubkey,
    pub is_buy: bool,
    pub tokens: u64,
    pub reserve: u64,
    pub fee: u64,
    pub reserve_after: u64,
    pub supply_after: u64,
    pub ts: i64,
}

#[event]
pub struct ClaimEvent {
    pub owner: Pubkey,
    pub nonce: u64,
    pub reward: u64,
    pub compound: bool,
}

#[event]
pub struct UnstakeEvent {
    pub owner: Pubkey,
    pub nonce: u64,
    pub returned: u64,
    pub penalty: u64,
    pub reward: u64,
}

#[error_code]
pub enum MstError {
    #[msg("Bu işlem için yetkiniz yok")]
    Unauthorized,
    #[msg("Ücret en fazla %5 olabilir")]
    InvalidFee,
    #[msg("Plan ayarları geçersiz")]
    InvalidPlan,
    #[msg("Token adı, sembolü veya adresi çok uzun")]
    MetadataTooLong,
    #[msg("İlk likidite zaten eklendi")]
    AlreadySeeded,
    #[msg("Henüz likidite yok")]
    NotSeeded,
    #[msg("Miktar sıfırdan büyük olmalı")]
    ZeroAmount,
    #[msg("Fiyat kayması sınırı aşıldı")]
    Slippage,
    #[msg("Alım ve yeni stake geçici olarak durduruldu")]
    Paused,
    #[msg("Plan bulunamadı veya kapalı")]
    PlanNotFound,
    #[msg("Plan için en az miktarın altında")]
    BelowMinimum,
    #[msg("Çekilecek ödül yok")]
    NothingToClaim,
    #[msg("Arzın tamamı satılamaz")]
    SupplyExhausted,
    #[msg("Hesaplama taşması")]
    MathOverflow,
}

// ---------------------------------------------------------------------- yardımcılar

fn validate_plan(p: &Plan) -> Result<()> {
    if p.active {
        require!(p.daily_bps <= MAX_DAILY_BPS, MstError::InvalidPlan);
        require!(p.penalty_bps <= MAX_PENALTY_BPS, MstError::InvalidPlan);
        require!(p.lock_days <= 1825, MstError::InvalidPlan);
    }
    Ok(())
}

fn mul_div(a: u128, b: u128, c: u128) -> u128 {
    a * b / c
}

fn mul_div_up(a: u128, b: u128, c: u128) -> u128 {
    (a * b + c - 1) / c
}

/// Tam sayı karekök (aşağı yuvarlar).
pub fn isqrt(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    let mut x = 1u128 << ((128 - n.leading_zeros() + 1) / 2);
    loop {
        let y = (x + n / x) / 2;
        if y >= x {
            return x;
        }
        x = y;
    }
}

/// Kasaya `net` USDT eklenince basılacak MST: S' = S × √((R + net) / R). Aşağı yuvarlar.
pub fn tokens_for_reserve(r: u64, s: u64, net: u64) -> Result<u64> {
    require!(r > 0 && s > 0, MstError::NotSeeded);
    let ratio = mul_div(r as u128 + net as u128, E18, r as u128);
    let root = isqrt(ratio); // √oran × 1e9
    let new_s = mul_div(s as u128, root, E9);
    let minted = new_s.checked_sub(s as u128).ok_or(MstError::MathOverflow)?;
    u64::try_from(minted).map_err(|_| error!(MstError::MathOverflow))
}

/// `tokens` MST yakılınca kasadan ödenecek USDT: R' = R × (S' / S)². Ödeme aşağı yuvarlanır,
/// böylece kasa her zaman yeterli kalır.
pub fn reserve_for_tokens(r: u64, s: u64, tokens: u64) -> Result<u64> {
    require!(r > 0 && s > 0, MstError::NotSeeded);
    require!(tokens < s, MstError::SupplyExhausted);
    let new_s = (s - tokens) as u128;
    let q = mul_div_up(new_s, E12, s as u128); // (S'/S) × 1e12, yukarı
    let new_r = mul_div_up(mul_div_up(r as u128, q, E12), q, E12).min(r as u128);
    require!(new_r > 0, MstError::SupplyExhausted);
    Ok((r as u128 - new_r) as u64)
}

fn accrual_end(p: &Position) -> i64 {
    if p.unlock_ts > p.start_ts { p.unlock_ts } else { i64::MAX }
}

/// Son ödemeden bu yana biriken ödül. Kilitli planlarda ödül vade sonunda durur.
pub fn pending_reward(p: &Position, now: i64) -> u64 {
    let end = now.min(accrual_end(p));
    if end <= p.last_ts {
        return 0;
    }
    let dt = (end - p.last_ts) as u128;
    (p.amount as u128 * p.daily_bps as u128 * dt / (BPS * DAY as u128)) as u64
}

fn mint_tokens<'info>(
    token_program: &Program<'info, Token2022>,
    mint: &InterfaceAccount<'info, Mint>,
    to: &AccountInfo<'info>,
    config: &Account<'info, Config>,
    amount: u64,
) -> Result<()> {
    let seeds: &[&[u8]] = &[CONFIG_SEED, &[config.bump]];
    token_interface::mint_to(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            MintTo { mint: mint.to_account_info(), to: to.clone(), authority: config.to_account_info() },
            &[seeds],
        ),
        amount,
    )
}

fn transfer_reserve_in<'info>(
    program: &Interface<'info, TokenInterface>,
    from: &InterfaceAccount<'info, TokenAccount>,
    to: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    authority: &Signer<'info>,
    amount: u64,
) -> Result<()> {
    token_interface::transfer_checked(
        CpiContext::new(
            program.to_account_info(),
            TransferChecked {
                from: from.to_account_info(),
                mint: mint.to_account_info(),
                to: to.to_account_info(),
                authority: authority.to_account_info(),
            },
        ),
        amount,
        mint.decimals,
    )
}

fn transfer_reserve_out<'info>(
    program: &Interface<'info, TokenInterface>,
    from: &InterfaceAccount<'info, TokenAccount>,
    to: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    config: &Account<'info, Config>,
    amount: u64,
) -> Result<()> {
    let seeds: &[&[u8]] = &[CONFIG_SEED, &[config.bump]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            program.to_account_info(),
            TransferChecked {
                from: from.to_account_info(),
                mint: mint.to_account_info(),
                to: to.to_account_info(),
                authority: config.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        mint.decimals,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn karekok() {
        for n in [0u128, 1, 2, 3, 4, 15, 16, 17, 1_000_000, u64::MAX as u128, E18 * 4] {
            let r = isqrt(n);
            assert!(r * r <= n && (r + 1) * (r + 1) > n, "{n}");
        }
    }

    #[test]
    fn alim_fiyati_yukseltir_satim_kasayi_asmaz() {
        // Başlangıç: 5.000 USDT kasa, 100.000 MST arz -> fiyat 2R/S = 0,1
        let (mut r, mut s) = (5_000_000_000u64, 100_000_000_000u64);
        let got = tokens_for_reserve(r, s, 1_000_000_000).unwrap(); // 1.000 USDT
        assert!(got > 9_000_000_000 && got < 10_000_000_000, "{got}"); // 0,1'den biraz pahalı
        r += 1_000_000_000;
        s += got;
        // Aldığını hemen satan, verdiğinden fazlasını alamaz
        let back = reserve_for_tokens(r, s, got).unwrap();
        assert!(back <= 1_000_000_000, "{back}");
        assert!(back >= 999_990_000, "{back}");
        // Arzın neredeyse tamamı satılsa bile ödeme kasayı aşmaz
        let all = reserve_for_tokens(r, s, s - 1).unwrap();
        assert!(all < r);
    }

    #[test]
    fn odul_vade_sonunda_durur() {
        let p = Position {
            owner: Pubkey::default(),
            nonce: 0,
            plan_index: 0,
            amount: 1_000_000_000, // 1.000 MST
            daily_bps: 150,
            penalty_bps: 1500,
            start_ts: 0,
            unlock_ts: 30 * DAY,
            last_ts: 0,
            claimed: 0,
            bump: 0,
        };
        assert_eq!(pending_reward(&p, DAY), 15_000_000); // günlük 15 MST
        assert_eq!(pending_reward(&p, 30 * DAY), 450_000_000);
        assert_eq!(pending_reward(&p, 90 * DAY), 450_000_000);
    }
}
