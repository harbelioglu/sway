//! MST protokolü
//!
//! - Token (MST) yalnızca bu programın kurallarıyla basılır veya yakılır; basma yetkisi
//!   programın `config` hesabındadır (PDA), hiçbir kişide değildir.
//! - Alım: kullanıcı USDT gönderir, USDT kasaya girer, program fiyat eğrisine göre MST basar.
//! - Satım: kullanıcının MST'si yakılır, karşılığı USDT kasadan ödenir.
//! - Fiyat eğrisi: kasa (R), arz (S) ve ilk likiditede bir kez belirlenen sanal arz (V) arasında
//!   R = k × ((S + V)² − V²) ilişkisi korunur; anlık fiyat 2k(S + V) = 2R(S + V) / (S(S + 2V)).
//!   V büyüdükçe eğri yatıklaşır ve her alım-satım fiyatı daha az oynatır (V = 0: R ~ S²).
//!   Alım fiyatı yükseltir, satım düşürür. Ödemeler her zaman kasadan karşılanabilir:
//!   arzın tamamı satılsa bile ödenen toplam kasadaki USDT'yi aşamaz.
//! - Stake: kullanıcı MST'yi programa kilitler, ödül günlük orana göre program tarafından basılır.
//!   Basılan ödül arzı artırır, kasa değişmez; bu yüzden ödül basıldıkça fiyat düşer.
//! - Kurucu (geliştirici) payı: ilk likiditeden önce, yalnızca bir kez, en az 90 gün kilitli bir kurucu stake'i
//!   açılabilir. Kilit bitene kadar hiçbir token basılmaz (arz ve fiyat etkilenmez); kilit bitince
//!   pay ve kilit boyunca biriken ödül birlikte basılır. Miktar, oran ve tarih zincirde herkese açıktır.
//! - Referans: bir üyenin davet edeni zincirde bir kez kaydedilir. Davet edilenin referanslı ilk
//!   alımında, basılan MST'nin %10'u kadar MST davet edenin adına basılır ve 1 numaralı planın
//!   (plan 0) koşullarıyla kilitli stake olarak açılır. Bu stake vade dolmadan bozdurulamaz.
//! - Çok müşterili: tek program birden çok tokeni barındırır. Her token kendi `config` hesabı
//!   (tohumu kurucunun seçtiği `market` anahtarı) ve ona bağlı basım, kasa, stake ve kayıt hesaplarıyla
//!   tamamen ayrıdır.
//! - Yönetici yalnızca planları, ücreti ve duraklatmayı değiştirebilir; token basamaz,
//!   kasadan para çekemez. Yönetici yetkisi kalıcı olarak bırakılabilir.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{
    self, Burn, Mint, MintTo, TokenAccount, TokenInterface, TokenMetadataInitialize, TransferChecked,
};

declare_id!("4CJmhwVj423Nhwz1p8FVBAZZt8bd1gm31PmdNXvi546v");

pub const DECIMALS: u8 = 6;
pub const DAY: i64 = 86_400;
pub const BPS: u128 = 10_000;
pub const MAX_PLANS: usize = 4;
pub const MAX_FEE_BPS: u16 = 500; // %5
pub const MAX_DAILY_BPS: u16 = 1_000; // günlük %10
pub const MAX_PENALTY_BPS: u16 = 5_000; // %50
/// Kurucu payı en az bu kadar gün kilitli kalır
pub const MIN_FOUNDER_LOCK_DAYS: u16 = 90;
/// Kurucu payı üst sınırı (1 milyar MST)
pub const MAX_FOUNDER_AMOUNT: u64 = 1_000_000_000 * 1_000_000;
/// Sanal arz üst sınırı (10 milyar MST): (S + V)² hesabı taşmasın diye
/// Referans ödülü: davet edilenin ilk alımında basılan MST'nin %10'u
pub const REFERRAL_BPS: u128 = 1000;
/// Referans ödülünün açıldığı plan
pub const REFERRAL_PLAN: usize = 0;
pub const MAX_VIRTUAL_SUPPLY: u64 = 10_000_000_000 * 1_000_000;
/// Kurucu payından tek seferde basılabilecek en fazla miktar: dolaşımdaki arzın %1'i.
/// Basım arzı artırıp fiyatı düşürdüğü için büyük pay bir anda değil, parça parça basılır.
pub const FOUNDER_MINT_CAP_BPS: u64 = 100;
/// Kurucu payından iki basım arasında en az geçmesi gereken süre (saniye)
pub const FOUNDER_MINT_INTERVAL: i64 = 3600;

const CONFIG_SEED: &[u8] = b"config";
const REFERRAL_AUTH_SEED: &[u8] = b"referral_auth";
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

        require!(args.market != Pubkey::default(), MstError::InvalidMarket);
        let config = &mut ctx.accounts.config;
        config.market = args.market;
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
        let market = args.market;
        let seeds: &[&[u8]] = &[CONFIG_SEED, market.as_ref(), &[ctx.bumps.config]];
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

    /// Kurucu payını kilitli stake olarak açar. Yalnızca yönetici, yalnızca bir kez ve yalnızca ilk
    /// likiditeden önce çağırabilir; böylece alıcılar payı ilk günden görür ve sonradan eklenemez.
    /// Hiçbir token şimdi basılmaz.
    pub fn create_founder_stake(
        ctx: Context<CreateFounderStake>,
        beneficiary: Pubkey,
        amount: u64,
        lock_days: u16,
        daily_bps: u16,
    ) -> Result<()> {
        require!(!ctx.accounts.config.liquidity_seeded, MstError::FounderAfterSeed);
        require!(amount > 0 && amount <= MAX_FOUNDER_AMOUNT, MstError::InvalidFounderStake);
        require!((MIN_FOUNDER_LOCK_DAYS..=1825).contains(&lock_days), MstError::InvalidFounderStake);
        require!(daily_bps <= MAX_DAILY_BPS, MstError::InvalidFounderStake);
        require!(beneficiary != Pubkey::default(), MstError::InvalidFounderStake);
        let now = Clock::get()?.unix_timestamp;
        let f = &mut ctx.accounts.founder;
        f.beneficiary = beneficiary;
        f.amount = amount;
        f.daily_bps = daily_bps;
        f.start_ts = now;
        f.unlock_ts = now + lock_days as i64 * DAY;
        f.released = false;
        f.reward_claimed = 0;
        f.principal_minted = 0;
        f.last_mint_ts = 0;
        f.bump = ctx.bumps.founder;
        founder_total(f)?; // toplam u64'e sığmalı
        Ok(())
    }

    /// Kilit bitince kurucu payını ve kilit boyunca biriken ödülü kurucunun cüzdanına basar. Bir kez çalışır.
    pub fn release_founder(ctx: Context<ReleaseFounder>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now >= ctx.accounts.founder.unlock_ts, MstError::FounderLocked);
        founder_mint(ctx, now, true)
    }

    /// Kurucu payının kilit sürerken biriken ödülünü basar; pay kilitli kalır.
    /// Diğer stake'ler gibi ödül saniye saniye birikir ve kilit bitince durur.
    /// Tek seferde en fazla arzın %1'i, saatte bir basılır.
    pub fn claim_founder_reward(ctx: Context<ReleaseFounder>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        founder_mint(ctx, now, false)
    }

    /// İlk likidite: yönetici kasaya USDT koyar, karşılığında MST alır ve eğrinin sanal arzını
    /// belirler. Başlangıç fiyatı 2R(S + V) / (S(S + 2V)) olur; V sonradan değiştirilemez.
    /// Yalnızca bir kez, arz sıfırken çalışır.
    pub fn seed_liquidity(
        ctx: Context<SeedLiquidity>,
        reserve_amount: u64,
        token_amount: u64,
        virtual_supply: u64,
    ) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.liquidity_seeded, MstError::AlreadySeeded);
        require!(ctx.accounts.mint.supply == 0, MstError::AlreadySeeded);
        require!(reserve_amount > 0 && token_amount > 0, MstError::ZeroAmount);
        require!(virtual_supply <= MAX_VIRTUAL_SUPPLY, MstError::InvalidCurve);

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
        ctx.accounts.config.virtual_supply = virtual_supply;
        ctx.accounts.config.liquidity_seeded = true;
        Ok(())
    }

    /// USDT ile MST al. `min_tokens_out` fiyat kaymasına karşı korumadır.
    pub fn buy(ctx: Context<Buy>, reserve_in: u64, min_tokens_out: u64) -> Result<()> {
        let a = ctx.accounts;
        execute_buy(
            &a.config, &a.mint, &a.reserve_mint, &a.reserve_vault, &a.fee_recipient, &a.buyer_reserve, &a.buyer_token,
            &a.buyer, &a.token_program, &a.reserve_token_program, reserve_in, min_tokens_out,
        )?;
        Ok(())
    }

    /// Davet edenini zincire kaydet (bir üye için yalnızca bir kez). Kendini davet edemezsin.
    /// Davet kayıtlarını onaylayacak anahtarı belirler (yalnızca yönetici). Bu anahtar sitenin
    /// sunucusunda durur ve yalnızca davet kaydına ortak imza atabilir; para hareket ettiremez.
    /// `Pubkey::default()` verilirse yeni davet kaydı açılamaz.
    pub fn set_referral_authority(ctx: Context<SetReferralAuthority>, authority: Pubkey) -> Result<()> {
        let a = &mut ctx.accounts.referral_authority;
        a.authority = authority;
        a.bump = ctx.bumps.referral_authority;
        Ok(())
    }

    /// Davet kaydı: yalnızca referans yetkilisi ortak imza atarsa açılır. Böylece biri programı
    /// doğrudan çağırıp kendi cüzdanlarıyla ödül toplayamaz.
    pub fn register_referrer(ctx: Context<RegisterReferrer>, referrer: Pubkey) -> Result<()> {
        require!(referrer != ctx.accounts.buyer.key(), MstError::SelfReferral);
        let r = &mut ctx.accounts.referral;
        r.buyer = ctx.accounts.buyer.key();
        r.referrer = referrer;
        r.rewarded = false;
        r.bump = ctx.bumps.referral;
        Ok(())
    }

    /// Referanslı alım: normal alım + davet edene, basılan MST'nin %10'u kadar kilitli stake.
    /// Her üye için yalnızca bir kez ödül verilir. `nonce` davet edenin yeni stake kaydı içindir.
    pub fn buy_referred(ctx: Context<BuyReferred>, reserve_in: u64, min_tokens_out: u64, nonce: u64) -> Result<()> {
        require!(!ctx.accounts.referral.rewarded, MstError::ReferralUsed);
        let minted = {
            let a = &ctx.accounts;
            execute_buy(
                &a.config, &a.mint, &a.reserve_mint, &a.reserve_vault, &a.fee_recipient, &a.buyer_reserve, &a.buyer_token,
                &a.buyer, &a.token_program, &a.reserve_token_program, reserve_in, min_tokens_out,
            )?
        };
        let bonus = mul_div(minted as u128, REFERRAL_BPS, BPS) as u64;
        ctx.accounts.referral.rewarded = true;
        if bonus == 0 {
            return Ok(());
        }
        mint_tokens(
            &ctx.accounts.token_program,
            &ctx.accounts.mint,
            &ctx.accounts.stake_vault.to_account_info(),
            &ctx.accounts.config,
            bonus,
        )?;
        let plan = ctx.accounts.config.plans[REFERRAL_PLAN];
        let now = Clock::get()?.unix_timestamp;
        let pos = &mut ctx.accounts.position;
        pos.owner = ctx.accounts.referral.referrer;
        pos.config = ctx.accounts.config.key();
        pos.nonce = nonce;
        pos.plan_index = REFERRAL_PLAN as u8;
        pos.amount = bonus;
        pos.daily_bps = plan.daily_bps;
        pos.penalty_bps = plan.penalty_bps;
        pos.start_ts = now;
        pos.unlock_ts = now + plan.lock_days as i64 * DAY;
        pos.last_ts = now;
        pos.claimed = 0;
        pos.bump = ctx.bumps.position;
        pos.locked = true;
        ctx.accounts.config.total_staked += bonus;
        emit!(ReferralEvent { buyer: ctx.accounts.buyer.key(), referrer: pos.owner, bonus, nonce });
        Ok(())
    }

    /// MST sat: token yakılır, karşılığı USDT kasadan ödenir. Duraklatma satışı engellemez.
    pub fn sell(ctx: Context<Sell>, tokens_in: u64, min_reserve_out: u64) -> Result<()> {
        require!(tokens_in > 0, MstError::ZeroAmount);
        let r = ctx.accounts.reserve_vault.amount;
        let s = ctx.accounts.mint.supply;
        let gross = reserve_for_tokens(r, s, ctx.accounts.config.virtual_supply, tokens_in)?;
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
        pos.config = ctx.accounts.config.key();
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
        pos.locked = false;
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
        require!(!(early && pos.locked), MstError::StakeLocked);
        let penalty = if early { mul_div(amount as u128, pos.penalty_bps as u128, BPS) as u64 } else { 0 };
        let reward = if early { 0 } else { pending_reward(pos, now) };
        let market = ctx.accounts.config.market;
        let seeds: &[&[u8]] = &[CONFIG_SEED, market.as_ref(), &[ctx.accounts.config.bump]];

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
    /// Bu tokenin tohum anahtarı (config PDA'sı [b"config", market])
    pub market: Pubkey,
    pub admin: Pubkey,
    pub mint: Pubkey,
    pub reserve_mint: Pubkey,
    pub reserve_vault: Pubkey,
    pub stake_vault: Pubkey,
    pub fee_recipient: Pubkey,
    pub fee_bps: u16,
    pub paused: bool,
    pub liquidity_seeded: bool,
    /// Fiyat eğrisinin sanal arzı (ilk likiditede bir kez belirlenir)
    pub virtual_supply: u64,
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
    pub config: Pubkey,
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
    /// true: vade dolmadan bozdurulamaz (referans ödülü)
    pub locked: bool,
}

/// Davet kaydı: üye başına bir tane. Ödül verilince `rewarded` olur.
#[account]
#[derive(InitSpace)]
pub struct Referral {
    pub buyer: Pubkey,
    pub referrer: Pubkey,
    pub rewarded: bool,
    pub bump: u8,
}

/// Davet kayıtlarına ortak imza atan anahtar (tek kayıt).
#[account]
#[derive(InitSpace)]
pub struct ReferralAuthority {
    pub authority: Pubkey,
    pub bump: u8,
}

/// Kilitli kurucu payı. Token kilit bitene kadar basılmaz.
#[account]
#[derive(InitSpace)]
pub struct FounderStake {
    pub beneficiary: Pubkey,
    pub amount: u64,
    pub daily_bps: u16,
    pub start_ts: i64,
    pub unlock_ts: i64,
    pub released: bool,
    pub bump: u8,
    /// Kilit sürerken çekilmiş ödül (pay kilitli kalır, ödül diğer stake'ler gibi çekilebilir)
    pub reward_claimed: u64,
    /// Kilit açıldıktan sonra basılmış pay
    pub principal_minted: u64,
    /// Son basım zamanı (basımlar arasında en az FOUNDER_MINT_INTERVAL geçer)
    pub last_mint_ts: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitArgs {
    pub market: Pubkey,
    pub name: String,
    pub symbol: String,
    pub uri: String,
    pub fee_bps: u16,
    pub plans: [Plan; MAX_PLANS],
}

#[derive(Accounts)]
#[instruction(args: InitArgs)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED, args.market.as_ref()], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init,
        payer = payer,
        seeds = [b"mint", config.key().as_ref()],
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
        seeds = [b"reserve", config.key().as_ref()],
        bump,
        token::mint = reserve_mint,
        token::authority = config,
        token::token_program = reserve_token_program,
    )]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init,
        payer = payer,
        seeds = [b"stake_vault", config.key().as_ref()],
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
        seeds = [CONFIG_SEED, config.market.as_ref()],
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
        seeds = [CONFIG_SEED, config.market.as_ref()],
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
pub struct RegisterReferrer<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    /// Sitenin referans yetkilisi; ortak imzası olmadan davet kaydı açılmaz.
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED, config.market.as_ref()], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [REFERRAL_AUTH_SEED, config.key().as_ref()], bump = referral_authority.bump,
        constraint = referral_authority.authority == authority.key() @ MstError::Unauthorized)]
    pub referral_authority: Box<Account<'info, ReferralAuthority>>,
    #[account(init, payer = buyer, space = 8 + Referral::INIT_SPACE, seeds = [b"referral", config.key().as_ref(), buyer.key().as_ref()], bump)]
    pub referral: Box<Account<'info, Referral>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(reserve_in: u64, min_tokens_out: u64, nonce: u64)]
pub struct BuyReferred<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED, config.market.as_ref()],
        bump = config.bump,
        has_one = mint,
        has_one = reserve_mint,
        has_one = reserve_vault,
        has_one = fee_recipient,
        has_one = stake_vault,
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub reserve_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub reserve_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub fee_recipient: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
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
    #[account(mut, seeds = [b"referral", config.key().as_ref(), buyer.key().as_ref()], bump = referral.bump, has_one = buyer @ MstError::Unauthorized)]
    pub referral: Box<Account<'info, Referral>>,
    #[account(
        init,
        payer = buyer,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"position", config.key().as_ref(), referral.referrer.as_ref(), &nonce.to_le_bytes()],
        bump,
    )]
    pub position: Box<Account<'info, Position>>,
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
        seeds = [CONFIG_SEED, config.market.as_ref()],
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
    #[account(mut, seeds = [CONFIG_SEED, config.market.as_ref()], bump = config.bump, has_one = mint, has_one = stake_vault)]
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
        seeds = [b"position", config.key().as_ref(), owner.key().as_ref(), &nonce.to_le_bytes()],
        bump,
    )]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED, config.market.as_ref()], bump = config.bump, has_one = mint, has_one = stake_vault)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = owner, token::token_program = token_program)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        seeds = [b"position", config.key().as_ref(), owner.key().as_ref(), &position.nonce.to_le_bytes()],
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
    #[account(mut, seeds = [CONFIG_SEED, config.market.as_ref()], bump = config.bump, has_one = mint, has_one = stake_vault)]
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
        seeds = [b"position", config.key().as_ref(), owner.key().as_ref(), &position.nonce.to_le_bytes()],
        bump = position.bump,
        has_one = owner @ MstError::Unauthorized,
    )]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token2022>,
}

#[derive(Accounts)]
pub struct CreateFounderStake<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED, config.market.as_ref()], bump = config.bump, has_one = admin @ MstError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + FounderStake::INIT_SPACE, seeds = [b"founder", config.key().as_ref()], bump)]
    pub founder: Box<Account<'info, FounderStake>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReleaseFounder<'info> {
    #[account(mut)]
    pub beneficiary: Signer<'info>,
    #[account(seeds = [CONFIG_SEED, config.market.as_ref()], bump = config.bump, has_one = mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [b"founder", config.key().as_ref()], bump = founder.bump, has_one = beneficiary @ MstError::Unauthorized)]
    pub founder: Box<Account<'info, FounderStake>>,
    #[account(
        init_if_needed,
        payer = beneficiary,
        associated_token::mint = mint,
        associated_token::authority = beneficiary,
        associated_token::token_program = token_program,
    )]
    pub beneficiary_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetReferralAuthority<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED, config.market.as_ref()], bump = config.bump, has_one = admin @ MstError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(init_if_needed, payer = admin, space = 8 + ReferralAuthority::INIT_SPACE, seeds = [REFERRAL_AUTH_SEED, config.key().as_ref()], bump)]
    pub referral_authority: Box<Account<'info, ReferralAuthority>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Admin<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED, config.market.as_ref()], bump = config.bump, has_one = admin @ MstError::Unauthorized)]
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

#[event]
pub struct FounderReleaseEvent {
    pub beneficiary: Pubkey,
    pub amount: u64,
    pub reward: u64,
}

#[event]
pub struct ReferralEvent {
    pub buyer: Pubkey,
    pub referrer: Pubkey,
    pub bonus: u64,
    pub nonce: u64,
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
    #[msg("Sanal arz çok büyük")]
    InvalidCurve,
    #[msg("Kurucu payı yalnızca ilk likiditeden önce açılabilir")]
    FounderAfterSeed,
    #[msg("Kurucu payı ayarları geçersiz")]
    InvalidFounderStake,
    #[msg("Kurucu payının kilidi henüz açılmadı")]
    FounderLocked,
    #[msg("Geliştirici payından saatte bir basım yapılabilir")]
    MintCooldown,
    #[msg("Kurucu payı zaten serbest bırakıldı")]
    FounderReleased,
    #[msg("Kendinizi davet edemezsiniz")]
    SelfReferral,
    #[msg("Bu üyenin referans ödülü zaten verildi")]
    ReferralUsed,
    #[msg("Bu stake vade dolmadan bozdurulamaz")]
    StakeLocked,
    #[msg("Token anahtarı geçersiz")]
    InvalidMarket,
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

/// a × b / c, ara çarpım 256 bit olarak tutulur. `up` ise yukarı yuvarlar.
/// Sonuç u128'e sığmazsa None döner.
pub fn mul_div_wide(a: u128, b: u128, c: u128, up: bool) -> Option<u128> {
    if c == 0 {
        return None;
    }
    const M: u128 = u64::MAX as u128;
    let (a0, a1, b0, b1) = (a & M, a >> 64, b & M, b >> 64);
    let (p0, p1, p2, p3) = (a0 * b0, a0 * b1, a1 * b0, a1 * b1);
    let mid = (p0 >> 64) + (p1 & M) + (p2 & M);
    let lo = (p0 & M) | (mid << 64);
    let hi = p3 + (p1 >> 64) + (p2 >> 64) + (mid >> 64);
    let (q, rem) = if hi == 0 {
        (lo / c, lo % c)
    } else {
        if hi >= c {
            return None;
        }
        // 256 bit / 128 bit uzun bölme (bit bit)
        let (mut q, mut rem) = (0u128, hi);
        for i in (0..128).rev() {
            let carry = rem >> 127;
            rem = (rem << 1) | ((lo >> i) & 1);
            q <<= 1;
            if carry == 1 || rem >= c {
                rem = rem.wrapping_sub(c);
                q |= 1;
            }
        }
        (q, rem)
    };
    if up && rem != 0 { q.checked_add(1) } else { Some(q) }
}

/// Eğrinin "alan" terimi: (S + V)² − V² = S(S + 2V)
fn curve_area(s: u128, v: u128) -> u128 {
    s * (s + 2 * v)
}

/// Kasaya `net` USDT eklenince basılacak MST. R / ((S+V)² − V²) sabit kalacak şekilde:
/// (S' + V)² = (S + V)² + net × S(S + 2V) / R. Aşağı yuvarlar (kasanın lehine).
pub fn tokens_for_reserve(r: u64, s: u64, v: u64, net: u64) -> Result<u64> {
    require!(r > 0 && s > 0, MstError::NotSeeded);
    let (s, v) = (s as u128, v as u128);
    let w = s + v;
    let extra = mul_div_wide(net as u128, curve_area(s, v), r as u128, false).ok_or(MstError::MathOverflow)?;
    let w2 = (w * w).checked_add(extra).ok_or(MstError::MathOverflow)?;
    let minted = isqrt(w2).checked_sub(w).ok_or(MstError::MathOverflow)?;
    u64::try_from(minted).map_err(|_| error!(MstError::MathOverflow))
}

/// `tokens` MST yakılınca kasadan ödenecek USDT: R' = R × S'(S' + 2V) / (S(S + 2V)).
/// Kalan kasa yukarı yuvarlanır, böylece kasa her zaman yeterli kalır.
pub fn reserve_for_tokens(r: u64, s: u64, v: u64, tokens: u64) -> Result<u64> {
    require!(r > 0 && s > 0, MstError::NotSeeded);
    require!(tokens < s, MstError::SupplyExhausted);
    let (s2, v) = ((s - tokens) as u128, v as u128);
    let new_r = mul_div_wide(r as u128, curve_area(s2, v), curve_area(s as u128, v), true)
        .ok_or(MstError::MathOverflow)?
        .min(r as u128);
    require!(new_r > 0, MstError::SupplyExhausted);
    Ok((r as u128 - new_r) as u64)
}

/// Kurucu payının kilit boyunca biriktirdiği ödül
/// Kurucu payından basım: önce birikmiş ödül, kilit açıldıysa sonra pay.
/// Tek seferde en fazla arzın %1'i ve saatte bir; fiyat sert değil kademeli düşer.
fn founder_mint(ctx: Context<ReleaseFounder>, now: i64, with_principal: bool) -> Result<()> {
    let f = &ctx.accounts.founder;
    require!(!f.released, MstError::FounderReleased);
    require!(now >= f.last_mint_ts.saturating_add(FOUNDER_MINT_INTERVAL), MstError::MintCooldown);
    let reward_due = founder_accrued(f, now).saturating_sub(f.reward_claimed);
    let principal_due = if with_principal { f.amount.saturating_sub(f.principal_minted) } else { 0 };
    require!(reward_due > 0 || principal_due > 0, MstError::NothingToClaim);
    let supply = ctx.accounts.mint.supply;
    let cap = ((supply as u128 * FOUNDER_MINT_CAP_BPS as u128 / BPS) as u64).max(1);
    let reward = reward_due.min(cap);
    let principal = principal_due.min(cap - reward);
    let total = reward + principal;
    require!(total > 0, MstError::NothingToClaim);
    mint_tokens(
        &ctx.accounts.token_program,
        &ctx.accounts.mint,
        &ctx.accounts.beneficiary_token.to_account_info(),
        &ctx.accounts.config,
        total,
    )?;
    let f = &mut ctx.accounts.founder;
    f.reward_claimed = f.reward_claimed.saturating_add(reward);
    f.principal_minted = f.principal_minted.saturating_add(principal);
    f.last_mint_ts = now;
    if now >= f.unlock_ts && f.principal_minted >= f.amount && f.reward_claimed >= founder_reward(f) {
        f.released = true;
    }
    emit!(FounderReleaseEvent { beneficiary: ctx.accounts.beneficiary.key(), amount: principal, reward });
    Ok(())
}

pub fn founder_reward(f: &FounderStake) -> u64 {
    let dt = (f.unlock_ts - f.start_ts).max(0) as u128;
    (f.amount as u128 * f.daily_bps as u128 * dt / (BPS * DAY as u128)) as u64
}

/// `now` anına kadar biriken toplam kurucu ödülü (kilit bitince durur)
pub fn founder_accrued(f: &FounderStake, now: i64) -> u64 {
    let dt = (now.min(f.unlock_ts) - f.start_ts).max(0) as u128;
    (f.amount as u128 * f.daily_bps as u128 * dt / (BPS * DAY as u128)) as u64
}

/// Kilit açılınca basılacak toplam: pay + ödül
pub fn founder_total(f: &FounderStake) -> Result<u64> {
    f.amount.checked_add(founder_reward(f)).ok_or(error!(MstError::MathOverflow))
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

/// Alımın ortak kısmı: ücret ve net USDT'yi aktarır, MST basar, basılan miktarı döner.
#[allow(clippy::too_many_arguments)]
fn execute_buy<'info>(
    config: &Account<'info, Config>,
    mint: &InterfaceAccount<'info, Mint>,
    reserve_mint: &InterfaceAccount<'info, Mint>,
    reserve_vault: &InterfaceAccount<'info, TokenAccount>,
    fee_recipient: &InterfaceAccount<'info, TokenAccount>,
    buyer_reserve: &InterfaceAccount<'info, TokenAccount>,
    buyer_token: &InterfaceAccount<'info, TokenAccount>,
    buyer: &Signer<'info>,
    token_program: &Program<'info, Token2022>,
    reserve_token_program: &Interface<'info, TokenInterface>,
    reserve_in: u64,
    min_tokens_out: u64,
) -> Result<u64> {
    require!(!config.paused, MstError::Paused);
    require!(config.liquidity_seeded, MstError::NotSeeded);
    require!(reserve_in > 0, MstError::ZeroAmount);

    let fee = mul_div(reserve_in as u128, config.fee_bps as u128, BPS) as u64;
    let net = reserve_in - fee;
    let r = reserve_vault.amount;
    let s = mint.supply;
    let minted = tokens_for_reserve(r, s, config.virtual_supply, net)?;
    require!(minted > 0, MstError::ZeroAmount);
    require!(minted >= min_tokens_out, MstError::Slippage);

    transfer_reserve_in(reserve_token_program, buyer_reserve, reserve_vault, reserve_mint, buyer, net)?;
    if fee > 0 {
        transfer_reserve_in(reserve_token_program, buyer_reserve, fee_recipient, reserve_mint, buyer, fee)?;
    }
    mint_tokens(token_program, mint, &buyer_token.to_account_info(), config, minted)?;
    emit!(TradeEvent {
        user: buyer.key(),
        is_buy: true,
        tokens: minted,
        reserve: reserve_in,
        fee,
        reserve_after: r + net,
        supply_after: s + minted,
        ts: Clock::get()?.unix_timestamp,
    });
    Ok(minted)
}

fn mint_tokens<'info>(
    token_program: &Program<'info, Token2022>,
    mint: &InterfaceAccount<'info, Mint>,
    to: &AccountInfo<'info>,
    config: &Account<'info, Config>,
    amount: u64,
) -> Result<()> {
    let market = config.market;
    let seeds: &[&[u8]] = &[CONFIG_SEED, market.as_ref(), &[config.bump]];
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
    let market = config.market;
    let seeds: &[&[u8]] = &[CONFIG_SEED, market.as_ref(), &[config.bump]];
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
    fn genis_carpim_bolme() {
        assert_eq!(mul_div_wide(7, 3, 2, false), Some(10));
        assert_eq!(mul_div_wide(7, 3, 2, true), Some(11));
        let big = u128::MAX / 3;
        assert_eq!(mul_div_wide(big, 6, 6, false), Some(big));
        assert_eq!(mul_div_wide(big, big, big, false), Some(big));
        assert_eq!(mul_div_wide(1u128 << 100, 1u128 << 100, (1u128 << 90) + 1, true), Some((1u128 << 110) - (1u128 << 20) + 1));
        assert_eq!(mul_div_wide(u128::MAX, u128::MAX, 1, false), None);
    }

    fn price(r: u64, s: u64, v: u64) -> f64 {
        let (r, s, v) = (r as f64, s as f64, v as f64);
        2.0 * r * (s + v) / (s * (s + 2.0 * v))
    }

    #[test]
    fn sanal_arz_sifirken_eski_egri() {
        // Başlangıç: 5.000 USDT kasa, 100.000 MST arz, V = 0 -> fiyat 2R/S = 0,1
        let (mut r, mut s) = (5_000_000_000u64, 100_000_000_000u64);
        let got = tokens_for_reserve(r, s, 0, 1_000_000_000).unwrap(); // 1.000 USDT
        assert!(got > 9_000_000_000 && got < 10_000_000_000, "{got}"); // 0,1'den biraz pahalı
        r += 1_000_000_000;
        s += got;
        let back = reserve_for_tokens(r, s, 0, got).unwrap();
        assert!(back <= 1_000_000_000 && back >= 999_990_000, "{back}");
        let all = reserve_for_tokens(r, s, 0, s - 1).unwrap();
        assert!(all < r);
    }

    #[test]
    fn sanal_arz_fiyati_az_oynatir_kasa_yeter() {
        // 9.900 USDT kasa, 100.000 MST arz, 4,9 milyon sanal arz -> fiyat 0,1
        let v = 4_900_000_000_000u64;
        let (mut r, mut s) = (9_900_000_000u64, 100_000_000_000u64);
        assert!((price(r, s, v) - 0.1).abs() < 1e-12);
        // 495 USDT net alım (500 USDT - %1 ücret): fiyat yaklaşık %0,1 yükselir
        let got = tokens_for_reserve(r, s, v, 495_000_000).unwrap();
        assert!(got > 4_940_000_000 && got < 4_950_000_000, "{got}");
        let p0 = price(r, s, v);
        r += 495_000_000;
        s += got;
        let rise = price(r, s, v) / p0 - 1.0;
        assert!(rise > 0.0009 && rise < 0.0011, "{rise}");
        // Aldığını hemen satan verdiğinden fazlasını alamaz
        let back = reserve_for_tokens(r, s, v, got).unwrap();
        assert!(back <= 495_000_000 && back >= 494_990_000, "{back}");
        // Arzın neredeyse tamamı satılsa bile ödeme kasayı aşmaz
        let all = reserve_for_tokens(r, s, v, s - 1).unwrap();
        assert!(all < r);
        // Çok büyük değerlerde taşma yerine hata
        assert!(tokens_for_reserve(u64::MAX, u64::MAX / 2, MAX_VIRTUAL_SUPPLY, u64::MAX / 2).is_ok());
    }

    #[test]
    fn kurucu_payi_odulu() {
        let f = FounderStake {
            beneficiary: Pubkey::default(),
            amount: 1_000_000 * 1_000_000, // 1 milyon MST
            daily_bps: 100,
            start_ts: 0,
            unlock_ts: 365 * DAY,
            released: false,
            bump: 0,
            reward_claimed: 0,
            principal_minted: 0,
            last_mint_ts: 0,
        };
        assert_eq!(founder_reward(&f), 3_650_000 * 1_000_000);
        assert_eq!(founder_accrued(&f, 10 * DAY), 100_000 * 1_000_000);
        assert_eq!(founder_accrued(&f, 1000 * DAY), founder_reward(&f));
        assert_eq!(founder_accrued(&f, -5), 0);
        assert_eq!(founder_total(&f).unwrap(), 4_650_000 * 1_000_000);
    }

    #[test]
    fn odul_vade_sonunda_durur() {
        let p = Position {
            owner: Pubkey::default(),
            config: Pubkey::default(),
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
            locked: false,
        };
        assert_eq!(pending_reward(&p, DAY), 15_000_000); // günlük 15 MST
        assert_eq!(pending_reward(&p, 30 * DAY), 450_000_000);
        assert_eq!(pending_reward(&p, 90 * DAY), 450_000_000);
    }
}
