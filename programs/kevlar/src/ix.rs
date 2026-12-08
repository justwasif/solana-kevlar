//! Instruction handlers. Account order is fixed; dynamic Phoenix tails
//! (`gti`, then `atb`) follow the prefix. See `docs/PROGRESS.md`.

use kevlar_math::{
    Bucket, CapReject, LevTier, MathError, QuoteInput, Side as MathSide, Tenor, VolAcc,
    bucket_of_symbol, check_caps, clamp_price, clamp_vol, equity_session_open, floor_micro,
    funding_paid, funding_reserve_micro, leverage_for_size, margin_top_up, new_gross,
    price_within_bps, quote, realized_pnl, risk_notional, settle_payout, spans_closed_session,
    tail_liability_micro, utilization, MAX_SLIPPAGE_BPS,
};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Seed;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::clock::Clock;
use pinocchio::sysvars::Sysvar;
use pinocchio::{ProgramResult, msg};

use crate::error::{KevlarError, fail};
use crate::market_view;
use crate::params::{self, AmountArgs, CloseArgs, InitMarketArgs, InitializeArgs, OpenArgs, PendingArgs};
use crate::pda;
use crate::phoenix::{self, Fill};
use crate::state::{self, Config, Market, Pending, Position, Vault, CONFIG_SIZE, GAP_SIZE, MARKET_SIZE, PENDING_SIZE, POSITION_SIZE, STATUS_OPEN, STATUS_SETTLED, STATUS_TAILED, STOP_BPS, VAULT_SIZE, VOL_SIZE};
use crate::token::{self, key_bytes};

const TAG_INITIALIZE: u8 = 0;
const TAG_INIT_MARKET: u8 = 1;
const TAG_VAULT_DEPOSIT: u8 = 2;
const TAG_VAULT_WITHDRAW: u8 = 3;
const TAG_RECORD_HOURLY: u8 = 4;
const TAG_RECORD_GAP: u8 = 5;
const TAG_OPEN: u8 = 6;
const TAG_CLOSE_EARLY: u8 = 7;
const TAG_SETTLE: u8 = 8;
const TAG_TAIL: u8 = 9;
const TAG_STAGE: u8 = 10;
const TAG_EXECUTE: u8 = 11;
const TAG_REFUND: u8 = 12;

const HOUR_GAP_SECS: i64 = 3300;
const PENDING_SLOTS: u64 = 30;
const DEFAULT_STALENESS: u32 = 60;
const MAX_STALENESS: u32 = 7 * 24 * 60 * 60;
const DEFAULT_SLIPPAGE: u16 = 100;
const MAX_BOUNTY: u64 = 1_000_000;
const MAX_BUILDER_FEE: u16 = 200;
const MARGIN_NUM: u128 = 55;
const MARGIN_DEN: u128 = 100;
/// BPFLoaderUpgradeab1e11111111111111111111111
const BPF_LOADER_UPGRADEABLE: [u8; 32] = [
    2, 168, 246, 145, 78, 136, 161, 176, 226, 16, 21, 62, 247, 99, 174, 43, 0, 194, 185, 61, 22,
    193, 36, 210, 192, 83, 122, 16, 4, 128, 0, 0,
];

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (tag, rest) = data.split_first().ok_or_else(|| fail(KevlarError::InvalidInstruction))?;
    match *tag {
        TAG_INITIALIZE => initialize(accounts, &parse::<InitializeArgs>(rest)?),
        TAG_INIT_MARKET => init_market(accounts, &parse::<InitMarketArgs>(rest)?),
        TAG_VAULT_DEPOSIT => vault_deposit(accounts, &parse::<AmountArgs>(rest)?),
        TAG_VAULT_WITHDRAW => vault_withdraw(accounts, &parse::<AmountArgs>(rest)?),
        TAG_RECORD_HOURLY => record_hourly(accounts),
        TAG_RECORD_GAP => record_gap(accounts),
        TAG_OPEN => open(accounts, &parse::<OpenArgs>(rest)?),
        TAG_CLOSE_EARLY => close(accounts, &parse::<CloseArgs>(rest)?, CloseKind::Early),
        TAG_SETTLE => close(accounts, &parse::<CloseArgs>(rest)?, CloseKind::Settle),
        TAG_TAIL => close(accounts, &parse::<CloseArgs>(rest)?, CloseKind::Tail),
        TAG_STAGE => stage_open(accounts, &parse::<OpenArgs>(rest)?),
        TAG_EXECUTE => execute_fill(accounts, &parse::<PendingArgs>(rest)?),
        TAG_REFUND => refund_pending(accounts, &parse::<PendingArgs>(rest)?),
        _ => Err(fail(KevlarError::InvalidInstruction)),
    }
}

fn parse<T: borsh::BorshDeserialize>(data: &[u8]) -> Result<T, ProgramError> {
    params::parse(data).map_err(fail)
}

#[derive(Clone, Copy)]
enum CloseKind {
    Early,
    Settle,
    Tail,
}

fn initialize(accounts: &[AccountInfo], args: &InitializeArgs) -> ProgramResult {
    let [payer, config_ai, vault_ai, token_ai, lp_ai, usdc, system, token_program, trader_ai, program_ai, program_data, map_ai, builder_ai] =
        need(accounts, 13)?;
    signer(payer)?;
    system_ok(system)?;
    token_ok(token_program)?;
    require_upgrade_authority(program_ai, program_data, payer)?;
    if args.max_position_notional == 0
        || args.launch_sigma_crypto <= 0
        || args.launch_sigma_equity <= 0
        || args.launch_sigma_fx <= 0
        || args.lambda_crypto < 0
        || args.lambda_equity < 0
        || args.lambda_fx < 0
        || args.mu_crypto < 0
        || args.mu_equity < 0
        || args.mu_fx < 0
        || args.weekend_gap_per_1k < 0
        || args.crank_bounty > MAX_BOUNTY
        || args.staleness_secs > MAX_STALENESS
    {
        return Err(fail(KevlarError::Math));
    }
    let slippage = if args.max_slippage_bps == 0 {
        DEFAULT_SLIPPAGE
    } else {
        args.max_slippage_bps
    };
    if slippage == 0 || slippage > MAX_SLIPPAGE_BPS {
        return Err(fail(KevlarError::Slippage));
    }
    let builder_fee = if args.max_builder_fee_bps == 0 {
        100
    } else {
        args.max_builder_fee_bps
    };
    if builder_fee == 0 || builder_fee > MAX_BUILDER_FEE {
        return Err(fail(KevlarError::Math));
    }
    usdc_mint_ok(usdc)?;
    if map_ai.owner().as_ref() != phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID.as_ref() {
        return Err(fail(KevlarError::Phoenix));
    }
    let (config_key, config_bump) = pda::config_pda();
    let (vault_key, vault_bump) = pda::vault_pda();
    let (token_key, token_bump) = pda::vault_token_pda();
    let (lp_key, lp_bump) = pda::lp_mint_pda();
    let (trader_key, trader_bump) = pda::trader_pda();
    same_key(config_ai, &config_key)?;
    same_key(vault_ai, &vault_key)?;
    same_key(token_ai, &token_key)?;
    same_key(lp_ai, &lp_key)?;
    same_key(trader_ai, &trader_key)?;
    if usdc.owner().as_ref() != token_program.key().as_ref() {
        return Err(fail(KevlarError::InvalidMint));
    }

    create(payer, config_ai, CONFIG_SIZE, &[b"config"], config_bump, &crate::ID)?;
    create(payer, vault_ai, VAULT_SIZE, &[b"tail-vault"], vault_bump, &crate::ID)?;
    // Mint and token account must be owned by the token program before init.
    create(payer, lp_ai, 82, &[b"lp-mint"], lp_bump, token_program.key())?;
    create(payer, token_ai, 165, &[b"vault-token"], token_bump, token_program.key())?;
    create(payer, trader_ai, 8, &[b"kevlar-trader"], trader_bump, &crate::ID)?;

    token::init_mint(lp_ai, 6, &config_key)?;
    token::init_token_account(token_ai, usdc, &trader_key)?;

    let staleness = if args.staleness_secs == 0 {
        DEFAULT_STALENESS
    } else {
        args.staleness_secs
    };
    let config = Config {
        bump: config_bump,
        trader_bump,
        next_subaccount: 1,
        staleness_secs: staleness,
        max_position: args.max_position_notional,
        crank_bounty: args.crank_bounty,
        launch_crypto: args.launch_sigma_crypto,
        launch_equity: args.launch_sigma_equity,
        launch_fx: args.launch_sigma_fx,
        lambda_crypto: args.lambda_crypto,
        lambda_equity: args.lambda_equity,
        lambda_fx: args.lambda_fx,
        mu_crypto: args.mu_crypto,
        mu_equity: args.mu_equity,
        mu_fx: args.mu_fx,
        weekend_gap: args.weekend_gap_per_1k,
        usdc_mint: key_bytes(usdc.key()),
        vault: key_bytes(&vault_key),
        lp_mint: key_bytes(&lp_key),
        trader: key_bytes(&trader_key),
        parent_trader: phoenix::parent_trader(&trader_key),
        perp_asset_map: key_bytes(map_ai.key()),
        max_slippage_bps: slippage,
        max_builder_fee_bps: builder_fee,
        builder_authority: key_bytes(builder_ai.key()),
    };
    let vault = Vault {
        bump: vault_bump,
        token_bump,
        lp_bump,
        usdc_mint: config.usdc_mint,
        vault_token: config.usdc_mint, // replaced below
        lp_mint: config.lp_mint,
        total_assets: 0,
        user_escrow: 0,
        locked_liability: 0,
        lp_supply: 0,
        margin_posted: 0,
        crypto_g: 0,
        equity_g: 0,
        fx_g: 0,
    };
    let mut vault = vault;
    vault.vault_token = key_bytes(&token_key);
    state::write_account(config_ai, &config.pack())?;
    state::write_account(vault_ai, &vault.pack())?;
    msg!("kevlar: initialized");
    Ok(())
}

fn init_market(accounts: &[AccountInfo], args: &InitMarketArgs) -> ProgramResult {
    if accounts.len() < 13 + args.gti_count as usize || args.gti_count == 0 {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let payer = &accounts[0];
    let config_ai = &accounts[1];
    let market_ai = &accounts[2];
    let vol_ai = &accounts[3];
    let gap_ai = &accounts[4];
    let system = &accounts[5];
    let phoenix_ai = &accounts[6];
    let log_ai = &accounts[7];
    let global_ai = &accounts[8];
    let trader_ai = &accounts[9];
    let parent_ai = &accounts[10];
    let child_ai = &accounts[11];
    let map_ai = &accounts[12];
    let gti = &accounts[13..13 + args.gti_count as usize];
    signer(payer)?;
    system_ok(system)?;
    phoenix_ok(phoenix_ai)?;
    let mut config = load_config(config_ai)?;
    authenticate_map(&config, map_ai)?;
    same_key(trader_ai, &pubkey_from(config.trader))?;
    if parent_ai.key().as_ref() != config.parent_trader.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let symbol = args.symbol;
    let name = symbol_str(&symbol);
    let bucket = bucket_of_symbol(name).ok_or_else(|| fail(KevlarError::BucketNotAllowed))?;
    let listed = {
        let data = map_ai
            .try_borrow_data()
            .map_err(|_| fail(KevlarError::InvalidAccount))?;
        market_view::find_symbol(&data, &symbol)?
    };
    if listed.tick_size == 0 {
        return Err(fail(KevlarError::UnknownMarket));
    }
    let (market_key, market_bump) = pda::market_pda(listed.asset_id);
    let (vol_key, vol_bump) = pda::vol_pda(listed.asset_id);
    let (gap_key, _gap_bump) = pda::gap_pda(listed.asset_id);
    same_key(market_ai, &market_key)?;
    same_key(vol_ai, &vol_key)?;
    same_key(gap_ai, &gap_key)?;
    let sub = config.next_subaccount;
    if sub == 0 || sub == 255 {
        return Err(fail(KevlarError::Subaccount));
    }
    let child = phoenix::child_trader(trader_ai.key(), sub);
    if child_ai.key().as_ref() != child.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let spline = phoenix::spline_of(&listed.orderbook)?;
    let asset_le = listed.asset_id.to_le_bytes();
    create(payer, market_ai, MARKET_SIZE, &[b"market", &asset_le], market_bump, &crate::ID)?;
    create(payer, vol_ai, VOL_SIZE, &[b"vol", &asset_le], vol_bump, &crate::ID)?;
    create(payer, gap_ai, GAP_SIZE, &[b"gap", &asset_le], _gap_bump, &crate::ID)?;
    {
        let mut data = vol_ai
            .try_borrow_mut_data()
            .map_err(|_| fail(KevlarError::InvalidAccount))?;
        state::vol_init_in(&mut data, vol_bump);
    }
    state::write_account(gap_ai, &state::gap_init())?;

    phoenix::register_child(
        phoenix_ai,
        log_ai,
        global_ai,
        payer,
        trader_ai,
        child_ai,
        system,
        sub,
        config.trader_bump,
    )?;
    phoenix::sync_child(
        phoenix_ai,
        log_ai,
        global_ai,
        trader_ai,
        parent_ai,
        child_ai,
        gti,
        config.trader_bump,
    )?;

    let market = Market {
        bucket: bucket as u8,
        subaccount_index: sub,
        base_lot_decimals: listed.base_lot_decimals,
        bump: market_bump,
        asset_id: listed.asset_id,
        symbol,
        orderbook: listed.orderbook,
        spline,
        child_trader: child,
        tick_size: listed.tick_size,
        gross_long: 0,
        gross_short: 0,
        max_leverage: listed.max_leverage.max(1),
        risk_long: 0,
        risk_short: 0,
    };
    state::write_account(market_ai, &market.pack())?;
    config.next_subaccount = sub + 1;
    state::write_account(config_ai, &config.pack())?;
    msg!("kevlar: market initialized");
    Ok(())
}

fn vault_deposit(accounts: &[AccountInfo], args: &AmountArgs) -> ProgramResult {
    let [user, config_ai, vault_ai, vault_token, user_usdc, lp_mint, user_lp, usdc, token_program, trader_ai] =
        need(accounts, 10)?;
    signer(user)?;
    token_ok(token_program)?;
    if args.amount == 0 {
        return Err(fail(KevlarError::ZeroAmount));
    }
    let config = load_config(config_ai)?;
    let mut vault = load_vault(vault_ai)?;
    check_vault_accounts(&config, &vault, vault_ai, vault_token, lp_mint, usdc, trader_ai)?;
    token_owned_by(user_usdc, usdc.key(), user.key())?;
    token_owned_by(user_lp, lp_mint.key(), user.key())?;
    let shares = if vault.lp_supply == 0 {
        args.amount
    } else {
        if vault.total_assets == 0 {
            return Err(fail(KevlarError::Math));
        }
        u64::try_from((args.amount as u128) * (vault.lp_supply as u128) / (vault.total_assets as u128))
            .map_err(|_| fail(KevlarError::Overflow))?
    };
    if shares == 0 {
        return Err(fail(KevlarError::ZeroAmount));
    }
    let decimals = token::mint_decimals(usdc)?;
    token::transfer(user_usdc, usdc, vault_token, user, args.amount, decimals, None)?;
    mint_lp(lp_mint, user_lp, config_ai, shares, config.bump)?;
    vault.total_assets = vault
        .total_assets
        .checked_add(args.amount)
        .ok_or_else(|| fail(KevlarError::Overflow))?;
    vault.lp_supply = vault
        .lp_supply
        .checked_add(shares)
        .ok_or_else(|| fail(KevlarError::Overflow))?;
    state::write_account(vault_ai, &vault.pack())?;
    Ok(())
}

fn vault_withdraw(accounts: &[AccountInfo], args: &AmountArgs) -> ProgramResult {
    let [user, config_ai, vault_ai, vault_token, user_usdc, lp_mint, user_lp, usdc, token_program, trader_ai] =
        need(accounts, 10)?;
    signer(user)?;
    token_ok(token_program)?;
    if args.amount == 0 {
        return Err(fail(KevlarError::ZeroAmount));
    }
    let config = load_config(config_ai)?;
    let mut vault = load_vault(vault_ai)?;
    check_vault_accounts(&config, &vault, vault_ai, vault_token, lp_mint, usdc, trader_ai)?;
    token_owned_by(user_usdc, usdc.key(), user.key())?;
    token_owned_by(user_lp, lp_mint.key(), user.key())?;
    if args.amount > vault.lp_supply || vault.lp_supply == 0 {
        return Err(fail(KevlarError::InsufficientLiquidity));
    }
    let assets = u64::try_from(
        (args.amount as u128) * (vault.total_assets as u128) / (vault.lp_supply as u128),
    )
    .map_err(|_| fail(KevlarError::Overflow))?;
    if assets == 0 {
        return Err(fail(KevlarError::ZeroAmount));
    }
    if vault.total_assets - assets < vault.locked_liability {
        return Err(fail(KevlarError::LockedLiability));
    }
    if token::token_amount(vault_token)? < assets {
        return Err(fail(KevlarError::InsufficientLiquidity));
    }
    token::burn(user_lp, lp_mint, user, args.amount)?;
    transfer_vault(vault_token, usdc, user_usdc, trader_ai, assets, config.trader_bump)?;
    vault.total_assets -= assets;
    vault.lp_supply -= args.amount;
    state::write_account(vault_ai, &vault.pack())?;
    Ok(())
}

fn record_hourly(accounts: &[AccountInfo]) -> ProgramResult {
    let [payer, config_ai, market_ai, vol_ai, map_ai] = need(accounts, 5)?;
    signer(payer)?;
    let config = load_config(config_ai)?;
    let market = load_market(market_ai)?;
    same_vol(&market, vol_ai)?;
    let clock = clock()?;
    let (ticks, _slot, _cum) = read_market_mark(&config, map_ai, market.asset_id)?;
    let price = mul_price(ticks, market.tick_size)?;
    let mut data = vol_ai
        .try_borrow_mut_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    let (count, cursor, last_ts, last_price) = state::vol_unpack_header(&data)?;
    if last_ts != 0 && clock.unix_timestamp.saturating_sub(last_ts) < HOUR_GAP_SECS {
        return Err(fail(KevlarError::RateLimited));
    }
    if market.bucket == Bucket::Equity as u8 && !equity_session_open(clock.unix_timestamp) {
        msg!("kevlar: skipped closed-session equity mark");
        return Ok(());
    }
    let stored = if last_price == 0 {
        price
    } else {
        clamp_price(last_price, price).map_err(math_err)?
    };
    let idx = if (count as usize) < state::VOL_SLOTS {
        count as usize
    } else {
        cursor as usize % state::VOL_SLOTS
    };
    state::vol_set_slot(&mut data, idx, clock.unix_timestamp, stored);
    let count2 = (count as usize + 1).min(state::VOL_SLOTS) as u16;
    let cursor2 = if count as usize + 1 >= state::VOL_SLOTS {
        ((idx + 1) % state::VOL_SLOTS) as u16
    } else {
        0
    };
    state::vol_write_header(&mut data, count2, cursor2, clock.unix_timestamp, stored);
    Ok(())
}

fn record_gap(accounts: &[AccountInfo]) -> ProgramResult {
    let [payer, config_ai, market_ai, gap_ai, map_ai] = need(accounts, 5)?;
    signer(payer)?;
    let config = load_config(config_ai)?;
    let market = load_market(market_ai)?;
    if market.bucket != Bucket::Equity as u8 {
        return Err(fail(KevlarError::GapNotEquity));
    }
    let (gap_key, _) = pda::gap_pda(market.asset_id);
    same_key(gap_ai, &gap_key)?;
    let (ticks, _, _) = read_market_mark(&config, map_ai, market.asset_id)?;
    let price = mul_price(ticks, market.tick_size)?;
    let now = clock()?.unix_timestamp;
    let day = now.div_euclid(86_400);
    let weekday = (day + 4).rem_euclid(7);
    let sec = now.rem_euclid(86_400);
    let mut data = gap_ai
        .try_borrow_mut_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    state::gap_check(&data)?;
    if weekday == 5 && sec >= 21 * 3600 {
        let week = day as u64;
        let idx = gap_index(&data, week);
        let (_, _, reopen) = state::gap_slot(&data, idx);
        state::gap_set_slot(&mut data, idx, week, price, reopen);
        msg!("kevlar: friday close recorded");
    } else if equity_session_open(now) {
        if let Some(idx) = gap_awaiting_reopen(&data) {
            let (week, friday, _) = state::gap_slot(&data, idx);
            state::gap_set_slot(&mut data, idx, week, friday, price);
            msg!("kevlar: reopen recorded");
        }
    }
    Ok(())
}

struct Terms {
    notional: u64,
    mark_qpl: u64,
    limit_ticks: u64,
    premium: u64,
    floor: u64,
    reserve: u64,
    margin: u64,
    cum: i64,
    open_ts: i64,
    expiry_ts: i64,
    bucket: u8,
    floor_bps: u32,
    slip: u16,
}

fn open(accounts: &[AccountInfo], args: &OpenArgs) -> ProgramResult {
    let ctx = OpenCtx::load(accounts, args.gti_count, args.atb_count)?;
    signer(ctx.user)?;
    phoenix::check_compliance(ctx.user, ctx.user_trader)?;
    let config = load_config(ctx.config)?;
    let mut vault = load_vault(ctx.vault)?;
    let mut market = load_market(ctx.market)?;
    check_trade_accounts(&config, &vault, &market, &ctx)?;
    let terms = underwrite(&config, &vault, &market, ctx.vol, ctx.gap, ctx.map, args, true)?;
    reserve_oi(&mut vault, &mut market, args.side, terms.notional, terms.floor_bps)?;
    pull_user(&ctx, &config, terms.floor, terms.premium, terms.reserve)?;
    book_open(&mut vault, terms.premium, terms.floor, terms.reserve, terms.margin);
    post_margin(&ctx, &config, terms.margin)?;
    let fill = place(
        &ctx,
        &market,
        args.side,
        args.base_lots,
        terms.limit_ticks,
        args.client_order_id(),
        &config,
    )?;
    require_full_fill(&fill, args.base_lots, &market, args.side, terms.limit_ticks)?;
    require_band(fill.qpl, terms.mark_qpl, terms.slip)?;
    let actual = mul_notional(args.base_lots, fill.qpl)?;
    let (_floor, premium, reserve, refund) =
        shrink_to_fill(&mut vault, &mut market, args.side, &terms, actual)?;
    if refund > 0 {
        transfer_vault(
            ctx.vault_token,
            ctx.usdc,
            ctx.user_usdc,
            ctx.trader,
            refund,
            config.trader_bump,
        )?;
    }
    state::write_account(ctx.vault, &vault.pack())?;
    state::write_account(ctx.market, &market.pack())?;
    top_up_after_open(&ctx, &config, &market, args.base_lots)?;
    let (pos_key, pos_bump) = pda::position_pda(ctx.user.key(), ctx.market.key(), args.nonce);
    same_key(ctx.position, &pos_key)?;
    let nonce_le = args.nonce.to_le_bytes();
    let user_b = key_bytes(ctx.user.key());
    let market_b = key_bytes(ctx.market.key());
    create(
        ctx.user,
        ctx.position,
        POSITION_SIZE,
        &[b"pos", &user_b, &market_b, &nonce_le],
        pos_bump,
        &crate::ID,
    )?;
    let position = Position {
        status: STATUS_OPEN,
        side: args.side,
        bucket: terms.bucket,
        bump: pos_bump,
        floor_bps: terms.floor_bps,
        stop_bps: STOP_BPS,
        owner: user_b,
        market: market_b,
        base_lots: args.base_lots,
        notional: actual,
        p_open: fill.qpl,
        cum_funding_open: terms.cum,
        premium,
        funding_reserve: reserve,
        margin_posted: terms.margin,
        open_ts: terms.open_ts,
        expiry_ts: terms.expiry_ts,
        nonce: args.nonce,
    };
    state::write_account(ctx.position, &position.pack())?;
    msg!("kevlar: opened");
    Ok(())
}

fn stage_open(accounts: &[AccountInfo], args: &OpenArgs) -> ProgramResult {
    if accounts.len() < 14 {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let user = &accounts[0];
    let user_trader = &accounts[1];
    let config_ai = &accounts[2];
    let market_ai = &accounts[3];
    let vol_ai = &accounts[4];
    let gap_ai = &accounts[5];
    let vault_ai = &accounts[6];
    let vault_token = &accounts[7];
    let user_usdc = &accounts[8];
    let usdc = &accounts[9];
    let pending_ai = &accounts[10];
    let _system = &accounts[11];
    let token_program = &accounts[12];
    let map_ai = &accounts[13];
    signer(user)?;
    token_ok(token_program)?;
    phoenix::check_compliance(user, user_trader)?;
    let config = load_config(config_ai)?;
    let mut vault = load_vault(vault_ai)?;
    let mut market = load_market(market_ai)?;
    same_key(vault_ai, &pubkey_from(config.vault))?;
    same_key(vault_token, &pubkey_from(vault.vault_token))?;
    same_key(usdc, &pubkey_from(config.usdc_mint))?;
    token_owned_by(user_usdc, usdc.key(), user.key())?;
    let (mkey, _) = pda::market_pda(market.asset_id);
    same_key(market_ai, &mkey)?;
    let terms = underwrite(&config, &vault, &market, vol_ai, gap_ai, map_ai, args, true)?;
    reserve_oi(&mut vault, &mut market, args.side, terms.notional, terms.floor_bps)?;
    let decimals = token::mint_decimals(usdc)?;
    let pay = terms
        .floor
        .checked_add(terms.premium)
        .and_then(|v| v.checked_add(terms.reserve))
        .ok_or_else(|| fail(KevlarError::Overflow))?;
    token::transfer(user_usdc, usdc, vault_token, user, pay, decimals, None)?;
    book_open(&mut vault, terms.premium, terms.floor, terms.reserve, 0);
    let (pkey, pbump) = pda::pending_pda(user.key(), args.nonce);
    same_key(pending_ai, &pkey)?;
    let nonce_le = args.nonce.to_le_bytes();
    let user_b = key_bytes(user.key());
    create(user, pending_ai, PENDING_SIZE, &[b"pending", &user_b, &nonce_le], pbump, &crate::ID)?;
    let slot = clock()?.slot;
    let pending = Pending {
        bump: pbump,
        side: args.side,
        bucket: terms.bucket,
        tenor: args.tenor,
        floor_bps: terms.floor_bps,
        owner: user_b,
        market: key_bytes(market_ai.key()),
        base_lots: args.base_lots,
        notional: terms.notional,
        mark_qpl: terms.mark_qpl,
        limit_ticks: terms.limit_ticks,
        cum_funding: terms.cum,
        premium: terms.premium,
        floor_micro: terms.floor,
        reserve: terms.reserve,
        margin: terms.margin,
        open_ts: terms.open_ts,
        expiry_ts: terms.expiry_ts,
        slot_expiry: slot.saturating_add(PENDING_SLOTS),
        nonce: args.nonce,
        client_hi: args.client_order_id_hi,
        client_lo: args.client_order_id_lo,
    };
    state::write_account(vault_ai, &vault.pack())?;
    state::write_account(market_ai, &market.pack())?;
    state::write_account(pending_ai, &pending.pack())?;
    msg!("kevlar: staged");
    Ok(())
}

fn execute_fill(accounts: &[AccountInfo], args: &PendingArgs) -> ProgramResult {
    let ctx = ExecCtx::load(accounts, args.gti_count, args.atb_count)?;
    signer(ctx.payer)?;
    let config = load_config(ctx.config)?;
    let vault = load_vault(ctx.vault)?;
    let market = load_market(ctx.market)?;
    let pending = load_pending(ctx.pending)?;
    if pending.nonce != args.nonce {
        return Err(fail(KevlarError::BadNonce));
    }
    let (pkey, _) = pda::pending_pda(&pubkey_from(pending.owner), pending.nonce);
    same_key(ctx.pending, &pkey)?;
    if ctx.market.key().as_ref() != pending.market.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let slot = clock()?.slot;
    if slot >= pending.slot_expiry {
        return Err(fail(KevlarError::PendingExpired));
    }
    check_exec_accounts(&config, &vault, &market, &ctx)?;
    let mut vault_m = vault;
    let mut market_m = market;
    vault_m.margin_posted = vault_m
        .margin_posted
        .checked_add(pending.margin)
        .ok_or_else(|| fail(KevlarError::Overflow))?;
    post_margin_exec(&ctx, &config, pending.margin)?;
    let client = ((pending.client_hi as u128) << 64) | pending.client_lo as u128;
    let fill = place_exec(
        &ctx,
        &market_m,
        pending.side,
        pending.base_lots,
        pending.limit_ticks,
        client,
        &config,
    )?;
    require_full_fill(&fill, pending.base_lots, &market_m, pending.side, pending.limit_ticks)?;
    require_band(fill.qpl, pending.mark_qpl, config.max_slippage_bps)?;
    let actual = mul_notional(pending.base_lots, fill.qpl)?;
    let staged = Terms {
        notional: pending.notional,
        mark_qpl: pending.mark_qpl,
        limit_ticks: pending.limit_ticks,
        premium: pending.premium,
        floor: pending.floor_micro,
        reserve: pending.reserve,
        margin: pending.margin,
        cum: pending.cum_funding,
        open_ts: pending.open_ts,
        expiry_ts: pending.expiry_ts,
        bucket: pending.bucket,
        floor_bps: pending.floor_bps,
        slip: config.max_slippage_bps,
    };
    let (_floor, premium, reserve, refund) =
        shrink_to_fill(&mut vault_m, &mut market_m, pending.side, &staged, actual)?;
    if refund > 0 {
        token_owned_by(ctx.user_usdc, ctx.usdc.key(), &pubkey_from(pending.owner))?;
        transfer_vault(
            ctx.vault_token,
            ctx.usdc,
            ctx.user_usdc,
            ctx.trader,
            refund,
            config.trader_bump,
        )?;
    }
    state::write_account(ctx.vault, &vault_m.pack())?;
    state::write_account(ctx.market, &market_m.pack())?;
    top_up_exec(&ctx, &config, &market_m, pending.base_lots)?;
    let owner = pubkey_from(pending.owner);
    let (pos_key, pos_bump) = pda::position_pda(&owner, ctx.market.key(), pending.nonce);
    same_key(ctx.position, &pos_key)?;
    let nonce_le = pending.nonce.to_le_bytes();
    create(
        ctx.payer,
        ctx.position,
        POSITION_SIZE,
        &[b"pos", &pending.owner, &pending.market, &nonce_le],
        pos_bump,
        &crate::ID,
    )?;
    let position = Position {
        status: STATUS_OPEN,
        side: pending.side,
        bucket: pending.bucket,
        bump: pos_bump,
        floor_bps: pending.floor_bps,
        stop_bps: STOP_BPS,
        owner: pending.owner,
        market: pending.market,
        base_lots: pending.base_lots,
        notional: actual,
        p_open: fill.qpl,
        cum_funding_open: pending.cum_funding,
        premium,
        funding_reserve: reserve,
        margin_posted: pending.margin,
        open_ts: pending.open_ts,
        expiry_ts: pending.expiry_ts,
        nonce: pending.nonce,
    };
    state::write_account(ctx.position, &position.pack())?;
    close_account(ctx.pending, ctx.payer)?;
    msg!("kevlar: fill executed");
    Ok(())
}

fn refund_pending(accounts: &[AccountInfo], args: &PendingArgs) -> ProgramResult {
    let [cranker, pending_ai, vault_ai, vault_token, user_usdc, usdc, config_ai, market_ai, token_program, trader_ai] =
        need(accounts, 10)?;
    signer(cranker)?;
    token_ok(token_program)?;
    let config = load_config(config_ai)?;
    let mut vault = load_vault(vault_ai)?;
    let mut market = load_market(market_ai)?;
    let pending = load_pending(pending_ai)?;
    if pending.nonce != args.nonce {
        return Err(fail(KevlarError::BadNonce));
    }
    let (pkey, _) = pda::pending_pda(&pubkey_from(pending.owner), pending.nonce);
    same_key(pending_ai, &pkey)?;
    if clock()?.slot < pending.slot_expiry {
        return Err(fail(KevlarError::PendingLive));
    }
    same_key(vault_ai, &pubkey_from(config.vault))?;
    same_key(vault_token, &pubkey_from(vault.vault_token))?;
    same_key(usdc, &pubkey_from(config.usdc_mint))?;
    same_key(trader_ai, &pubkey_from(config.trader))?;
    if market_ai.key().as_ref() != pending.market.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    token_owned_by(user_usdc, usdc.key(), &pubkey_from(pending.owner))?;
    release_oi(&mut vault, &mut market, pending.side, pending.notional, pending.floor_bps)?;
    vault.total_assets = vault.total_assets.saturating_sub(pending.premium);
    vault.user_escrow = vault
        .user_escrow
        .saturating_sub(pending.floor_micro.saturating_add(pending.reserve));
    let pay = pending
        .floor_micro
        .saturating_add(pending.premium)
        .saturating_add(pending.reserve);
    transfer_vault(vault_token, usdc, user_usdc, trader_ai, pay, config.trader_bump)?;
    state::write_account(vault_ai, &vault.pack())?;
    state::write_account(market_ai, &market.pack())?;
    close_account(pending_ai, cranker)?;
    msg!("kevlar: pending refunded");
    Ok(())
}

fn close(accounts: &[AccountInfo], args: &CloseArgs, kind: CloseKind) -> ProgramResult {
    let ctx = CloseCtx::load(accounts, args.gti_count, args.atb_count)?;
    signer(ctx.signer)?;
    let config = load_config(ctx.config)?;
    let mut vault = load_vault(ctx.vault)?;
    let mut market = load_market(ctx.market)?;
    let mut position = load_position(ctx.position)?;
    if position.status != STATUS_OPEN {
        return Err(fail(KevlarError::PositionClosed));
    }
    if ctx.market.key().as_ref() != position.market.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    check_close_accounts(&config, &vault, &market, &ctx)?;
    let (ticks, mark_slot, cum) = read_market_mark(&config, ctx.map, market.asset_id)?;
    let mark_qpl = mul_price(ticks, market.tick_size)?;
    let now = clock()?;
    match kind {
        CloseKind::Early => {
            if ctx.signer.key().as_ref() != position.owner.as_ref() {
                return Err(fail(KevlarError::NotOwner));
            }
            check_stale(now.slot, mark_slot, config.staleness_secs)?;
            if !above_floor(&position, mark_qpl, cum) {
                return Err(fail(KevlarError::FloorBreached));
            }
        }
        CloseKind::Settle => {
            if now.unix_timestamp < position.expiry_ts {
                return Err(fail(KevlarError::NotExpired));
            }
        }
        CloseKind::Tail => {
            check_stale(now.slot, mark_slot, config.staleness_secs)?;
            if !tail_hit(position.side, mark_qpl, position.p_open, position.stop_bps) {
                return Err(fail(KevlarError::TailNotBreached));
            }
        }
    }
    let side = phoenix::close_side(position.side)?;
    let slip = match kind {
        CloseKind::Early => bound_slippage(&config, args.slippage_bps)?,
        CloseKind::Settle | CloseKind::Tail => crank_slippage(&config),
    };
    let limit = phoenix::limit_ticks(ticks, slip, side_is_bid(position.side == 1))?;
    let fill = place_close(
        &ctx,
        &market,
        side,
        position.base_lots,
        limit,
        args.client_order_id(),
        &config,
    )?;
    require_full_fill_close(&fill, position.base_lots)?;
    require_band(fill.qpl, mark_qpl, slip)?;
    if matches!(kind, CloseKind::Early) && !above_floor(&position, fill.qpl, cum) {
        return Err(fail(KevlarError::FloorBreached));
    }
    rebalance_after_close(&ctx, &config, &mut vault, &market, position.base_lots)?;
    let pnl = realized_pnl(math_side(position.side)?, position.base_lots, position.p_open, fill.qpl);
    let funding = funding_paid(math_side(position.side)?, position.base_lots, position.cum_funding_open, cum);
    let floor = floor_micro(position.notional, position.floor_bps).map_err(math_err)?;
    let bounty_cap = match kind {
        CloseKind::Tail => config.crank_bounty,
        _ => 0,
    };
    let payout = settle_payout(floor, position.funding_reserve, pnl, funding, bounty_cap).map_err(math_err)?;
    if payout.user_micro > 0 {
        token_owned_by(ctx.user_usdc, ctx.usdc.key(), &pubkey_from(position.owner))?;
        transfer_vault(
            ctx.vault_token,
            ctx.usdc,
            ctx.user_usdc,
            ctx.trader,
            payout.user_micro,
            config.trader_bump,
        )?;
    }
    if payout.bounty_micro > 0 {
        if token::token_mint(ctx.bounty)? != key_bytes(ctx.usdc.key()) {
            return Err(fail(KevlarError::InvalidMint));
        }
        transfer_vault(
            ctx.vault_token,
            ctx.usdc,
            ctx.bounty,
            ctx.trader,
            payout.bounty_micro,
            config.trader_bump,
        )?;
    }
    release_oi(&mut vault, &mut market, position.side, position.notional, position.floor_bps)?;
    let escrow = floor.saturating_add(position.funding_reserve);
    vault.user_escrow = vault.user_escrow.saturating_sub(escrow);
    let paid = payout.user_micro.saturating_add(payout.bounty_micro);
    let beyond = paid.saturating_sub(escrow.min(paid));
    // Profit paid from the token account is still inside Phoenix whenever the
    // withdraw did not return it. Rebalance already reduced margin_posted by
    // whatever cash did come back, so the whole excess is the missing piece.
    vault.margin_posted = vault.margin_posted.saturating_add(beyond);
    if payout.vault_pnl_micro < 0 {
        vault.total_assets = vault
            .total_assets
            .saturating_sub(payout.vault_pnl_micro.unsigned_abs() as u64);
    }
    position.status = match kind {
        CloseKind::Tail => STATUS_TAILED,
        _ => STATUS_SETTLED,
    };
    state::write_account(ctx.vault, &vault.pack())?;
    state::write_account(ctx.market, &market.pack())?;
    state::write_account(ctx.position, &position.pack())?;
    msg!("kevlar: position closed");
    Ok(())
}

fn side_is_bid(is_bid: bool) -> bool {
    is_bid
}

struct OpenCtx<'a> {
    user: &'a AccountInfo,
    user_trader: &'a AccountInfo,
    config: &'a AccountInfo,
    market: &'a AccountInfo,
    vol: &'a AccountInfo,
    gap: &'a AccountInfo,
    vault: &'a AccountInfo,
    vault_token: &'a AccountInfo,
    user_usdc: &'a AccountInfo,
    usdc: &'a AccountInfo,
    position: &'a AccountInfo,
    phoenix: &'a AccountInfo,
    hawkeye: &'a AccountInfo,
    log: &'a AccountInfo,
    global: &'a AccountInfo,
    trader: &'a AccountInfo,
    child: &'a AccountInfo,
    map: &'a AccountInfo,
    orderbook: &'a AccountInfo,
    spline: &'a AccountInfo,
    global_vault: &'a AccountInfo,
    flight: &'a AccountInfo,
    builder_authority: &'a AccountInfo,
    builder_trader: &'a AccountInfo,
    flight_global: &'a AccountInfo,
    flight_builder: &'a AccountInfo,
    token_program: &'a AccountInfo,
    gti: &'a [AccountInfo],
    atb: &'a [AccountInfo],
    all: &'a [AccountInfo],
}

impl<'a> OpenCtx<'a> {
    fn load(accounts: &'a [AccountInfo], gti_n: u8, atb_n: u8) -> Result<Self, ProgramError> {
        const N: usize = 28;
        let (gti, atb) = tail(accounts, N, gti_n, atb_n)?;
        Ok(Self {
            user: &accounts[0],
            user_trader: &accounts[1],
            config: &accounts[2],
            market: &accounts[3],
            vol: &accounts[4],
            gap: &accounts[5],
            vault: &accounts[6],
            vault_token: &accounts[7],
            user_usdc: &accounts[8],
            usdc: &accounts[9],
            position: &accounts[10],
            phoenix: &accounts[13],
            hawkeye: &accounts[14],
            log: &accounts[15],
            global: &accounts[16],
            trader: &accounts[17],
            child: &accounts[18],
            map: &accounts[19],
            orderbook: &accounts[20],
            spline: &accounts[21],
            global_vault: &accounts[22],
            flight: &accounts[23],
            builder_authority: &accounts[24],
            builder_trader: &accounts[25],
            flight_global: &accounts[26],
            flight_builder: &accounts[27],
            token_program: &accounts[12],
            gti,
            atb,
            all: accounts,
        })
    }
}

struct ExecCtx<'a> {
    payer: &'a AccountInfo,
    config: &'a AccountInfo,
    market: &'a AccountInfo,
    vault: &'a AccountInfo,
    vault_token: &'a AccountInfo,
    pending: &'a AccountInfo,
    position: &'a AccountInfo,
    user_usdc: &'a AccountInfo,
    usdc: &'a AccountInfo,
    phoenix: &'a AccountInfo,
    hawkeye: &'a AccountInfo,
    log: &'a AccountInfo,
    global: &'a AccountInfo,
    trader: &'a AccountInfo,
    child: &'a AccountInfo,
    map: &'a AccountInfo,
    orderbook: &'a AccountInfo,
    spline: &'a AccountInfo,
    global_vault: &'a AccountInfo,
    flight: &'a AccountInfo,
    builder_authority: &'a AccountInfo,
    builder_trader: &'a AccountInfo,
    flight_global: &'a AccountInfo,
    flight_builder: &'a AccountInfo,
    token_program: &'a AccountInfo,
    system: &'a AccountInfo,
    gti: &'a [AccountInfo],
    atb: &'a [AccountInfo],
    all: &'a [AccountInfo],
}

impl<'a> ExecCtx<'a> {
    fn load(accounts: &'a [AccountInfo], gti_n: u8, atb_n: u8) -> Result<Self, ProgramError> {
        const N: usize = 26;
        let (gti, atb) = tail(accounts, N, gti_n, atb_n)?;
        Ok(Self {
            payer: &accounts[0],
            config: &accounts[1],
            market: &accounts[2],
            vault: &accounts[3],
            vault_token: &accounts[4],
            pending: &accounts[5],
            position: &accounts[6],
            user_usdc: &accounts[7],
            usdc: &accounts[9],
            phoenix: &accounts[10],
            hawkeye: &accounts[11],
            log: &accounts[12],
            global: &accounts[13],
            trader: &accounts[14],
            child: &accounts[15],
            map: &accounts[16],
            orderbook: &accounts[17],
            spline: &accounts[18],
            global_vault: &accounts[19],
            flight: &accounts[20],
            builder_authority: &accounts[21],
            builder_trader: &accounts[22],
            flight_global: &accounts[23],
            flight_builder: &accounts[24],
            token_program: &accounts[8],
            system: &accounts[25],
            gti,
            atb,
            all: accounts,
        })
    }
}

struct CloseCtx<'a> {
    signer: &'a AccountInfo,
    config: &'a AccountInfo,
    market: &'a AccountInfo,
    vault: &'a AccountInfo,
    vault_token: &'a AccountInfo,
    position: &'a AccountInfo,
    user_usdc: &'a AccountInfo,
    bounty: &'a AccountInfo,
    usdc: &'a AccountInfo,
    phoenix: &'a AccountInfo,
    hawkeye: &'a AccountInfo,
    log: &'a AccountInfo,
    global: &'a AccountInfo,
    trader: &'a AccountInfo,
    child: &'a AccountInfo,
    map: &'a AccountInfo,
    orderbook: &'a AccountInfo,
    spline: &'a AccountInfo,
    global_vault: &'a AccountInfo,
    withdraw_queue: &'a AccountInfo,
    flight: &'a AccountInfo,
    builder_authority: &'a AccountInfo,
    builder_trader: &'a AccountInfo,
    flight_global: &'a AccountInfo,
    flight_builder: &'a AccountInfo,
    gti: &'a [AccountInfo],
    atb: &'a [AccountInfo],
    all: &'a [AccountInfo],
}

impl<'a> CloseCtx<'a> {
    fn load(accounts: &'a [AccountInfo], gti_n: u8, atb_n: u8) -> Result<Self, ProgramError> {
        const N: usize = 26;
        let (gti, atb) = tail(accounts, N, gti_n, atb_n)?;
        Ok(Self {
            signer: &accounts[0],
            config: &accounts[1],
            market: &accounts[2],
            vault: &accounts[3],
            vault_token: &accounts[4],
            position: &accounts[5],
            user_usdc: &accounts[6],
            bounty: &accounts[7],
            usdc: &accounts[8],
            phoenix: &accounts[10],
            hawkeye: &accounts[11],
            log: &accounts[12],
            global: &accounts[13],
            trader: &accounts[14],
            child: &accounts[15],
            map: &accounts[16],
            orderbook: &accounts[17],
            spline: &accounts[18],
            global_vault: &accounts[19],
            withdraw_queue: &accounts[20],
            flight: &accounts[21],
            builder_authority: &accounts[22],
            builder_trader: &accounts[23],
            flight_global: &accounts[24],
            flight_builder: &accounts[25],
            gti,
            atb,
            all: accounts,
        })
    }
}

fn underwrite(
    config: &Config,
    vault: &Vault,
    market: &Market,
    vol_ai: &AccountInfo,
    gap_ai: &AccountInfo,
    map_ai: &AccountInfo,
    args: &OpenArgs,
    check_session: bool,
) -> Result<Terms, ProgramError> {
    if args.base_lots == 0 {
        return Err(fail(KevlarError::ZeroAmount));
    }
    if args.floor_bps == 0 || args.floor_bps >= STOP_BPS {
        return Err(fail(KevlarError::Math));
    }
    let side = math_side(args.side)?;
    let tenor = match args.tenor {
        0 => Tenor::Hours24,
        1 => Tenor::Days7,
        _ => return Err(fail(KevlarError::BadTenor)),
    };
    let bucket = match market.bucket {
        0 => Bucket::Crypto,
        1 => Bucket::Equity,
        2 => Bucket::Fx,
        _ => return Err(fail(KevlarError::BucketNotAllowed)),
    };
    let now = clock()?;
    let (ticks, mark_slot, cum) = read_market_mark(config, map_ai, market.asset_id)?;
    check_stale(now.slot, mark_slot, config.staleness_secs)?;
    if check_session && bucket == Bucket::Equity && !equity_session_open(now.unix_timestamp) {
        return Err(fail(KevlarError::SessionClosed));
    }
    let slip = bound_slippage(config, args.slippage_bps)?;
    let mark_qpl = mul_price(ticks, market.tick_size)?;
    let high_qpl = band_high(mark_qpl, slip)?;
    let notional = mul_notional(args.base_lots, high_qpl)?;
    let risk = risk_notional(notional, args.floor_bps, STOP_BPS).map_err(math_err)?;
    let (_, _, new_g) = new_gross(market.risk_long, market.risk_short, side, risk);
    let delta = new_g.saturating_sub(market.risk_long.max(market.risk_short));
    let bucket_after = bucket_value(vault, market.bucket).saturating_add(delta);
    let global_after = vault.global_g().saturating_add(delta);
    check_caps(
        vault.total_assets,
        config.max_position,
        notional,
        new_g,
        bucket,
        bucket_after,
        global_after,
    )
    .map_err(cap_err)?;
    let sigma = sigma_of(vol_ai, bucket, config)?;
    let u = utilization(global_after, vault.total_assets).map_err(math_err)?;
    let end = now
        .unix_timestamp
        .checked_add(tenor.seconds() as i64)
        .ok_or_else(|| fail(KevlarError::Overflow))?;
    let spans = spans_closed_session(now.unix_timestamp, end, bucket);
    let (lambda, mu, prior_gap) = jump_params(config, bucket);
    let weekend = if spans {
        observed_gap(gap_ai)?.unwrap_or(prior_gap)
    } else {
        0
    } as i128;
    let priced = quote(QuoteInput {
        notional_micro: notional,
        floor_bps: args.floor_bps,
        stop_bps: STOP_BPS,
        sigma_rv: sigma,
        tenor,
        u_liab: u,
        j_fair_override_micro: None,
        lambda_per_year: lambda,
        mu_excess_per_1k_micro: mu,
        weekend_gap_per_1k_micro: weekend,
        spans_closed_session: spans,
        side,
    })
    .map_err(math_err)?;
    let premium = u64::try_from(priced.premium_micro.max(0)).map_err(|_| fail(KevlarError::Overflow))?;
    let floor = floor_micro(notional, args.floor_bps).map_err(math_err)?;
    let reserve = funding_reserve_micro(notional, tenor.seconds()).map_err(math_err)?;
    let margin = u64::try_from(notional as u128 * MARGIN_NUM / MARGIN_DEN)
        .map_err(|_| fail(KevlarError::Overflow))?;
    let limit_ticks = phoenix::limit_ticks(ticks, slip, args.side == 0)?;
    Ok(Terms {
        notional,
        mark_qpl,
        limit_ticks,
        premium,
        floor,
        reserve,
        margin,
        cum,
        open_ts: now.unix_timestamp,
        expiry_ts: end,
        bucket: market.bucket,
        floor_bps: args.floor_bps,
        slip,
    })
}

fn sigma_of(vol_ai: &AccountInfo, bucket: Bucket, config: &Config) -> Result<i128, ProgramError> {
    let data = vol_ai
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    let (count, cursor, _, _) = state::vol_unpack_header(&data)?;
    let mut acc = VolAcc::default();
    let n = count as usize;
    if n < state::VOL_SLOTS {
        for i in 0..n {
            acc.push(state::vol_slot(&data, i).1).map_err(math_err)?;
        }
    } else {
        let start = cursor as usize % state::VOL_SLOTS;
        for i in 0..state::VOL_SLOTS {
            acc.push(state::vol_slot(&data, (start + i) % state::VOL_SLOTS).1)
                .map_err(math_err)?;
        }
    }
    let launch = match bucket {
        Bucket::Crypto => config.launch_crypto,
        Bucket::Equity => config.launch_equity,
        Bucket::Fx => config.launch_fx,
    } as i128;
    let raw = match acc.finish().map_err(math_err)? {
        Some(v) => v,
        None => launch,
    };
    Ok(clamp_vol(raw, bucket))
}

fn observed_gap(gap_ai: &AccountInfo) -> Result<Option<i64>, ProgramError> {
    let data = gap_ai
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    state::gap_check(&data)?;
    let mut sum: i128 = 0;
    let mut n: i128 = 0;
    for i in 0..state::GAP_SLOTS {
        let (_week, friday, reopen) = state::gap_slot(&data, i);
        if friday == 0 || reopen == 0 {
            continue;
        }
        let rel = (reopen as i128 - friday as i128).abs();
        sum += rel * 1_000 * 1_000_000 / friday as i128;
        n += 1;
    }
    if n == 0 {
        Ok(None)
    } else {
        let avg = sum / n;
        if avg < 0 || avg > i128::from(i64::MAX) {
            Ok(None)
        } else {
            Ok(Some(avg as i64))
        }
    }
}

fn jump_params(config: &Config, bucket: Bucket) -> (i128, i128, i64) {
    match bucket {
        Bucket::Crypto => (config.lambda_crypto as i128, config.mu_crypto as i128, 0),
        Bucket::Equity => (
            config.lambda_equity as i128,
            config.mu_equity as i128,
            config.weekend_gap,
        ),
        Bucket::Fx => (config.lambda_fx as i128, config.mu_fx as i128, 0),
    }
}

fn reserve_oi(
    vault: &mut Vault,
    market: &mut Market,
    side: u8,
    notional: u64,
    floor_bps: u32,
) -> ProgramResult {
    let math = math_side(side)?;
    let (long, short, _) = new_gross(market.gross_long, market.gross_short, math, notional);
    market.gross_long = long;
    market.gross_short = short;
    let risk = risk_notional(notional, floor_bps, STOP_BPS).map_err(math_err)?;
    let (risk_long, risk_short, new_g) = new_gross(market.risk_long, market.risk_short, math, risk);
    let delta = new_g.saturating_sub(market.risk_long.max(market.risk_short));
    market.risk_long = risk_long;
    market.risk_short = risk_short;
    add_bucket(vault, market.bucket, delta);
    let liab = tail_liability_micro(notional, floor_bps, STOP_BPS).map_err(math_err)?;
    vault.locked_liability = vault
        .locked_liability
        .checked_add(liab)
        .ok_or_else(|| fail(KevlarError::Overflow))?;
    Ok(())
}

fn release_oi(
    vault: &mut Vault,
    market: &mut Market,
    side: u8,
    notional: u64,
    floor_bps: u32,
) -> ProgramResult {
    if side == 0 {
        market.gross_long = market.gross_long.saturating_sub(notional);
    } else {
        market.gross_short = market.gross_short.saturating_sub(notional);
    }
    let risk = risk_notional(notional, floor_bps, STOP_BPS).unwrap_or(0);
    let old = market.risk_long.max(market.risk_short);
    if side == 0 {
        market.risk_long = market.risk_long.saturating_sub(risk);
    } else {
        market.risk_short = market.risk_short.saturating_sub(risk);
    }
    let delta = old.saturating_sub(market.risk_long.max(market.risk_short));
    sub_bucket(vault, market.bucket, delta);
    let liab = tail_liability_micro(notional, floor_bps, STOP_BPS).unwrap_or(0);
    vault.locked_liability = vault.locked_liability.saturating_sub(liab);
    Ok(())
}

fn book_open(vault: &mut Vault, premium: u64, floor: u64, reserve: u64, margin: u64) {
    vault.total_assets = vault.total_assets.saturating_add(premium);
    vault.user_escrow = vault.user_escrow.saturating_add(floor.saturating_add(reserve));
    vault.margin_posted = vault.margin_posted.saturating_add(margin);
}

fn pull_user(ctx: &OpenCtx, config: &Config, floor: u64, premium: u64, reserve: u64) -> ProgramResult {
    token_owned_by(ctx.user_usdc, ctx.usdc.key(), ctx.user.key())?;
    let decimals = token::mint_decimals(ctx.usdc)?;
    let pay = floor
        .checked_add(premium)
        .and_then(|v| v.checked_add(reserve))
        .ok_or_else(|| fail(KevlarError::Overflow))?;
    let _ = config;
    token::transfer(ctx.user_usdc, ctx.usdc, ctx.vault_token, ctx.user, pay, decimals, None)
}

fn post_margin(ctx: &OpenCtx, config: &Config, amount: u64) -> ProgramResult {
    phoenix::deposit(
        ctx.phoenix,
        ctx.log,
        ctx.global,
        ctx.trader,
        ctx.vault_token,
        ctx.child,
        ctx.global_vault,
        ctx.token_program,
        ctx.gti,
        ctx.atb,
        amount,
        config.trader_bump,
    )
}

fn post_margin_exec(ctx: &ExecCtx, config: &Config, amount: u64) -> ProgramResult {
    phoenix::deposit(
        ctx.phoenix,
        ctx.log,
        ctx.global,
        ctx.trader,
        ctx.vault_token,
        ctx.child,
        ctx.global_vault,
        ctx.token_program,
        ctx.gti,
        ctx.atb,
        amount,
        config.trader_bump,
    )
}

fn place(
    ctx: &OpenCtx,
    _market: &Market,
    side: u8,
    base_lots: u64,
    limit: u64,
    client: u128,
    config: &Config,
) -> Result<Fill, ProgramError> {
    let refs = refs_of(ctx.all);
    phoenix::flight_ioc(
        &refs,
        ctx.phoenix,
        ctx.log,
        ctx.global,
        ctx.trader,
        ctx.child,
        ctx.map,
        ctx.orderbook,
        ctx.spline,
        ctx.gti,
        ctx.atb,
        ctx.flight,
        ctx.builder_authority,
        ctx.builder_trader,
        ctx.flight_global,
        ctx.flight_builder,
        phoenix::side_of(side)?,
        base_lots,
        limit,
        client,
        config.trader_bump,
        &config.builder_authority,
        config.max_builder_fee_bps,
    )
}

fn place_exec(
    ctx: &ExecCtx,
    market: &Market,
    side: u8,
    base_lots: u64,
    limit: u64,
    client: u128,
    config: &Config,
) -> Result<Fill, ProgramError> {
    let _ = market;
    let refs = refs_of(ctx.all);
    phoenix::flight_ioc(
        &refs,
        ctx.phoenix,
        ctx.log,
        ctx.global,
        ctx.trader,
        ctx.child,
        ctx.map,
        ctx.orderbook,
        ctx.spline,
        ctx.gti,
        ctx.atb,
        ctx.flight,
        ctx.builder_authority,
        ctx.builder_trader,
        ctx.flight_global,
        ctx.flight_builder,
        phoenix::side_of(side)?,
        base_lots,
        limit,
        client,
        config.trader_bump,
        &config.builder_authority,
        config.max_builder_fee_bps,
    )
}

fn place_close(
    ctx: &CloseCtx,
    market: &Market,
    side: phoenix_rise::ix::types::Side,
    base_lots: u64,
    limit: u64,
    client: u128,
    config: &Config,
) -> Result<Fill, ProgramError> {
    let _ = market;
    let refs = refs_of(ctx.all);
    phoenix::flight_ioc(
        &refs,
        ctx.phoenix,
        ctx.log,
        ctx.global,
        ctx.trader,
        ctx.child,
        ctx.map,
        ctx.orderbook,
        ctx.spline,
        ctx.gti,
        ctx.atb,
        ctx.flight,
        ctx.builder_authority,
        ctx.builder_trader,
        ctx.flight_global,
        ctx.flight_builder,
        side,
        base_lots,
        limit,
        client,
        config.trader_bump,
        &config.builder_authority,
        config.max_builder_fee_bps,
    )
}

fn top_up_after_open(ctx: &OpenCtx, config: &Config, market: &Market, base_lots: u64) -> ProgramResult {
    let view = phoenix::view_margin(ctx.hawkeye, ctx.phoenix, ctx.global, ctx.gti, ctx.atb, ctx.map, ctx.child)?;
    let lev = leverage_of(config, ctx.map, market.asset_id, base_lots)?;
    let top = margin_top_up(
        view.effective_collateral_quote_lots,
        view.initial_margin_quote_lots,
        lev,
    );
    if top == 0 {
        return Ok(());
    }
    post_margin(ctx, config, top)?;
    let mut vault = load_vault(ctx.vault)?;
    vault.margin_posted = vault.margin_posted.saturating_add(top);
    state::write_account(ctx.vault, &vault.pack())
}

fn top_up_exec(ctx: &ExecCtx, config: &Config, market: &Market, base_lots: u64) -> ProgramResult {
    let view = phoenix::view_margin(ctx.hawkeye, ctx.phoenix, ctx.global, ctx.gti, ctx.atb, ctx.map, ctx.child)?;
    let lev = leverage_of(config, ctx.map, market.asset_id, base_lots)?;
    let top = margin_top_up(
        view.effective_collateral_quote_lots,
        view.initial_margin_quote_lots,
        lev,
    );
    if top == 0 {
        return Ok(());
    }
    post_margin_exec(ctx, config, top)?;
    let mut vault = load_vault(ctx.vault)?;
    vault.margin_posted = vault.margin_posted.saturating_add(top);
    state::write_account(ctx.vault, &vault.pack())
}

fn rebalance_after_close(
    ctx: &CloseCtx,
    config: &Config,
    vault: &mut Vault,
    market: &Market,
    base_lots: u64,
) -> ProgramResult {
    let view = phoenix::view_margin(
        ctx.hawkeye,
        ctx.phoenix,
        ctx.global,
        ctx.gti,
        ctx.atb,
        ctx.map,
        ctx.child,
    )?;
    let lev = leverage_of(config, ctx.map, market.asset_id, base_lots)?;
    let top = margin_top_up(
        view.effective_collateral_quote_lots,
        view.initial_margin_quote_lots,
        lev,
    );
    if top > 0 {
        phoenix::deposit(
            ctx.phoenix,
            ctx.log,
            ctx.global,
            ctx.trader,
            ctx.vault_token,
            ctx.child,
            ctx.global_vault,
            ctx.token_program_of(),
            ctx.gti,
            ctx.atb,
            top,
            config.trader_bump,
        )?;
        vault.margin_posted = vault.margin_posted.saturating_add(top);
    }
    let withdraw_amt = if view.position_count == 0 {
        view.withdrawable_collateral_quote_lots
    } else if top == 0 {
        let required = (view.initial_margin_quote_lots as u128) * (lev as u128) / 2;
        let equity = view.effective_collateral_quote_lots.max(0) as u128;
        let excess = equity.saturating_sub(required).min(u64::MAX as u128) as u64;
        excess.min(view.withdrawable_collateral_quote_lots)
    } else {
        0
    };
    if withdraw_amt > 0 {
        phoenix::withdraw(
            ctx.phoenix,
            ctx.log,
            ctx.global,
            ctx.trader,
            ctx.child,
            ctx.map,
            ctx.global_vault,
            ctx.vault_token,
            ctx.token_program_of(),
            ctx.gti,
            ctx.atb,
            ctx.withdraw_queue,
            withdraw_amt,
            config.trader_bump,
        )?;
        vault.margin_posted = vault.margin_posted.saturating_sub(withdraw_amt);
    }
    Ok(())
}

impl<'a> CloseCtx<'a> {
    fn token_program_of(&self) -> &'a AccountInfo {
        // Token program sits at the fixed index used by every close.
        &self.all[9]
    }
}

fn above_floor(position: &Position, close_qpl: u64, cum: i64) -> bool {
    let Ok(side) = math_side(position.side) else {
        return false;
    };
    let pnl = realized_pnl(side, position.base_lots, position.p_open, close_qpl);
    let funding = funding_paid(side, position.base_lots, position.cum_funding_open, cum);
    let Ok(floor) = floor_micro(position.notional, position.floor_bps) else {
        return false;
    };
    pnl - funding > -(floor as i128)
}

fn tail_hit(side: u8, mark_qpl: u64, p_open: u64, stop_bps: u32) -> bool {
    let mark = mark_qpl as u128 * 10_000;
    let open = p_open as u128;
    if side == 0 {
        mark <= open * (10_000 - stop_bps as u128)
    } else {
        mark >= open * (10_000 + stop_bps as u128)
    }
}

fn require_full_fill(fill: &Fill, base: u64, market: &Market, side: u8, limit_ticks: u64) -> ProgramResult {
    if fill.base_lots != base || fill.qpl == 0 {
        return Err(fail(KevlarError::PartialFill));
    }
    let limit_qpl = mul_price(limit_ticks, market.tick_size)?;
    let ok = if side == 0 {
        fill.qpl <= limit_qpl
    } else {
        fill.qpl >= limit_qpl
    };
    if ok {
        Ok(())
    } else {
        Err(fail(KevlarError::Slippage))
    }
}

fn require_full_fill_close(fill: &Fill, base: u64) -> ProgramResult {
    if fill.base_lots != base || fill.qpl == 0 {
        Err(fail(KevlarError::PartialFill))
    } else {
        Ok(())
    }
}

fn check_trade_accounts(config: &Config, vault: &Vault, market: &Market, ctx: &OpenCtx) -> ProgramResult {
    token_ok(ctx.token_program)?;
    phoenix_ok(ctx.phoenix)?;
    same_key(ctx.trader, &pubkey_from(config.trader))?;
    same_key(ctx.vault, &pubkey_from(config.vault))?;
    same_key(ctx.vault_token, &pubkey_from(vault.vault_token))?;
    same_key(ctx.usdc, &pubkey_from(config.usdc_mint))?;
    let (mkey, _) = pda::market_pda(market.asset_id);
    same_key(ctx.market, &mkey)?;
    let (vkey, _) = pda::vol_pda(market.asset_id);
    same_key(ctx.vol, &vkey)?;
    let (gkey, _) = pda::gap_pda(market.asset_id);
    same_key(ctx.gap, &gkey)?;
    if ctx.child.key().as_ref() != market.child_trader.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    if ctx.orderbook.key().as_ref() != market.orderbook.as_ref()
        || ctx.spline.key().as_ref() != market.spline.as_ref()
    {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let vault_addr = phoenix_rise::ix::constants::get_global_vault_address(&phoenix::sol(ctx.usdc.key()))
        .map_err(|_| fail(KevlarError::Phoenix))?;
    if ctx.global_vault.key().as_ref() != vault_addr.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    Ok(())
}

fn check_exec_accounts(config: &Config, vault: &Vault, market: &Market, ctx: &ExecCtx) -> ProgramResult {
    token_ok(ctx.token_program)?;
    system_ok(ctx.system)?;
    phoenix_ok(ctx.phoenix)?;
    same_key(ctx.trader, &pubkey_from(config.trader))?;
    same_key(ctx.vault, &pubkey_from(config.vault))?;
    same_key(ctx.vault_token, &pubkey_from(vault.vault_token))?;
    same_key(ctx.usdc, &pubkey_from(config.usdc_mint))?;
    if ctx.child.key().as_ref() != market.child_trader.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    if ctx.orderbook.key().as_ref() != market.orderbook.as_ref()
        || ctx.spline.key().as_ref() != market.spline.as_ref()
    {
        return Err(fail(KevlarError::InvalidAccount));
    }
    Ok(())
}

fn check_close_accounts(config: &Config, vault: &Vault, market: &Market, ctx: &CloseCtx) -> ProgramResult {
    phoenix_ok(ctx.phoenix)?;
    same_key(ctx.trader, &pubkey_from(config.trader))?;
    same_key(ctx.vault, &pubkey_from(config.vault))?;
    same_key(ctx.vault_token, &pubkey_from(vault.vault_token))?;
    same_key(ctx.usdc, &pubkey_from(config.usdc_mint))?;
    if ctx.child.key().as_ref() != market.child_trader.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    if ctx.orderbook.key().as_ref() != market.orderbook.as_ref()
        || ctx.spline.key().as_ref() != market.spline.as_ref()
    {
        return Err(fail(KevlarError::InvalidAccount));
    }
    Ok(())
}

fn check_vault_accounts(
    config: &Config,
    vault: &Vault,
    vault_ai: &AccountInfo,
    vault_token: &AccountInfo,
    lp_mint: &AccountInfo,
    usdc: &AccountInfo,
    trader: &AccountInfo,
) -> ProgramResult {
    same_key(vault_ai, &pubkey_from(config.vault))?;
    same_key(vault_token, &pubkey_from(vault.vault_token))?;
    same_key(lp_mint, &pubkey_from(config.lp_mint))?;
    same_key(usdc, &pubkey_from(config.usdc_mint))?;
    same_key(trader, &pubkey_from(config.trader))?;
    Ok(())
}

fn check_stale(slot_now: u64, mark_slot: u64, staleness_secs: u32) -> ProgramResult {
    if mark_slot == 0 || slot_now.saturating_sub(mark_slot).saturating_mul(400) > staleness_secs as u64 * 1000
    {
        Err(fail(KevlarError::StaleMark))
    } else {
        Ok(())
    }
}

fn gap_index(data: &[u8], week: u64) -> usize {
    for i in 0..state::GAP_SLOTS {
        let (w, _, _) = state::gap_slot(data, i);
        if w == week {
            return i;
        }
    }
    for i in 0..state::GAP_SLOTS {
        let (w, _, _) = state::gap_slot(data, i);
        if w == 0 {
            return i;
        }
    }
    (week as usize) % state::GAP_SLOTS
}

fn gap_awaiting_reopen(data: &[u8]) -> Option<usize> {
    let mut best: Option<(u64, usize)> = None;
    for i in 0..state::GAP_SLOTS {
        let (week, friday, reopen) = state::gap_slot(data, i);
        if week != 0 && friday != 0 && reopen == 0 {
            if best.map(|(w, _)| week >= w).unwrap_or(true) {
                best = Some((week, i));
            }
        }
    }
    best.map(|(_, i)| i)
}

fn bucket_value(vault: &Vault, bucket: u8) -> u64 {
    match bucket {
        0 => vault.crypto_g,
        1 => vault.equity_g,
        _ => vault.fx_g,
    }
}

fn add_bucket(vault: &mut Vault, bucket: u8, delta: u64) {
    match bucket {
        0 => vault.crypto_g = vault.crypto_g.saturating_add(delta),
        1 => vault.equity_g = vault.equity_g.saturating_add(delta),
        _ => vault.fx_g = vault.fx_g.saturating_add(delta),
    }
}

fn sub_bucket(vault: &mut Vault, bucket: u8, delta: u64) {
    match bucket {
        0 => vault.crypto_g = vault.crypto_g.saturating_sub(delta),
        1 => vault.equity_g = vault.equity_g.saturating_sub(delta),
        _ => vault.fx_g = vault.fx_g.saturating_sub(delta),
    }
}

fn math_side(side: u8) -> Result<MathSide, ProgramError> {
    match side {
        0 => Ok(MathSide::Long),
        1 => Ok(MathSide::Short),
        _ => Err(fail(KevlarError::BadSide)),
    }
}

fn math_err(err: MathError) -> ProgramError {
    match err {
        MathError::Overflow => fail(KevlarError::Overflow),
        MathError::Domain => fail(KevlarError::Math),
    }
}

fn cap_err(err: CapReject) -> ProgramError {
    match err {
        CapReject::MaxPosition => fail(KevlarError::CapMaxPosition),
        CapReject::SingleMarket => fail(KevlarError::CapSingleMarket),
        CapReject::Bucket => fail(KevlarError::CapBucket),
        CapReject::Global => fail(KevlarError::CapGlobal),
        CapReject::EmptyVault => fail(KevlarError::EmptyVault),
    }
}

fn read_market_mark(config: &Config, map: &AccountInfo, asset_id: u32) -> Result<(u64, u64, i64), ProgramError> {
    authenticate_map(config, map)?;
    let data = map
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    market_view::read_mark(&data, asset_id)
}

fn authenticate_map(config: &Config, map: &AccountInfo) -> ProgramResult {
    if map.key().as_ref() != config.perp_asset_map.as_ref()
        || map.owner().as_ref() != phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID.as_ref()
    {
        return Err(fail(KevlarError::InvalidAccount));
    }
    Ok(())
}

fn leverage_of(config: &Config, map: &AccountInfo, asset_id: u32, base_lots: u64) -> Result<u64, ProgramError> {
    authenticate_map(config, map)?;
    let data = map
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    let raw = market_view::leverage_tiers(&data, asset_id)?;
    let tiers = [
        LevTier { upper_bound: raw[0].0, max_leverage: raw[0].1 },
        LevTier { upper_bound: raw[1].0, max_leverage: raw[1].1 },
        LevTier { upper_bound: raw[2].0, max_leverage: raw[2].1 },
        LevTier { upper_bound: raw[3].0, max_leverage: raw[3].1 },
    ];
    Ok(leverage_for_size(&tiers, base_lots).max(1))
}

fn bound_slippage(config: &Config, requested: u16) -> Result<u16, ProgramError> {
    if requested == 0 || requested > config.max_slippage_bps || config.max_slippage_bps > MAX_SLIPPAGE_BPS {
        Err(fail(KevlarError::Slippage))
    } else {
        Ok(requested)
    }
}

fn crank_slippage(config: &Config) -> u16 {
    if config.max_slippage_bps == 0 || config.max_slippage_bps > MAX_SLIPPAGE_BPS {
        DEFAULT_SLIPPAGE
    } else {
        config.max_slippage_bps
    }
}

fn band_high(mark_qpl: u64, bps: u16) -> Result<u64, ProgramError> {
    let v = (mark_qpl as u128)
        .checked_mul(10_000 + bps as u128)
        .ok_or_else(|| fail(KevlarError::Overflow))?
        / 10_000;
    u64::try_from(v).map_err(|_| fail(KevlarError::Overflow))
}

fn require_band(price: u64, mark: u64, bps: u16) -> ProgramResult {
    if price_within_bps(price, mark, bps) {
        Ok(())
    } else {
        Err(fail(KevlarError::Slippage))
    }
}

fn shrink_to_fill(
    vault: &mut Vault,
    market: &mut Market,
    side: u8,
    terms: &Terms,
    actual_notional: u64,
) -> Result<(u64, u64, u64, u64), ProgramError> {
    if actual_notional == 0 || actual_notional > terms.notional {
        return Err(fail(KevlarError::Slippage));
    }
    let seconds = u64::try_from(terms.expiry_ts.saturating_sub(terms.open_ts)).unwrap_or(0);
    let floor = floor_micro(actual_notional, terms.floor_bps).map_err(math_err)?;
    let reserve = funding_reserve_micro(actual_notional, seconds).map_err(math_err)?;
    let premium = u64::try_from(
        (terms.premium as u128)
            .checked_mul(actual_notional as u128)
            .and_then(|v| v.checked_div(terms.notional as u128))
            .ok_or_else(|| fail(KevlarError::Overflow))?,
    )
    .map_err(|_| fail(KevlarError::Overflow))?;
    if floor > terms.floor || reserve > terms.reserve || premium > terms.premium {
        return Err(fail(KevlarError::Math));
    }
    release_oi(vault, market, side, terms.notional, terms.floor_bps)?;
    reserve_oi(vault, market, side, actual_notional, terms.floor_bps)?;
    let floor_back = terms.floor - floor;
    let reserve_back = terms.reserve - reserve;
    let premium_back = terms.premium - premium;
    vault.user_escrow = vault.user_escrow.saturating_sub(floor_back.saturating_add(reserve_back));
    vault.total_assets = vault.total_assets.saturating_sub(premium_back);
    let refund = floor_back.saturating_add(premium_back).saturating_add(reserve_back);
    Ok((floor, premium, reserve, refund))
}

fn require_upgrade_authority(
    program: &AccountInfo,
    program_data: &AccountInfo,
    signer: &AccountInfo,
) -> ProgramResult {
    if program.key().as_ref() != crate::ID.as_ref() || program.owner().as_ref() != BPF_LOADER_UPGRADEABLE.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let pdata = program
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    if pdata.len() < 36 || u32::from_le_bytes(pdata[0..4].try_into().unwrap()) != 2 {
        return Err(fail(KevlarError::InvalidAccount));
    }
    if program_data.key().as_ref() != &pdata[4..36] {
        return Err(fail(KevlarError::InvalidAccount));
    }
    drop(pdata);
    if program_data.owner().as_ref() != BPF_LOADER_UPGRADEABLE.as_ref() {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let pd = program_data
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    if pd.len() < 45 || u32::from_le_bytes(pd[0..4].try_into().unwrap()) != 3 || pd[12] != 1 {
        return Err(fail(KevlarError::NotOwner));
    }
    if signer.key().as_ref() != &pd[13..45] {
        Err(fail(KevlarError::NotOwner))
    } else {
        Ok(())
    }
}

fn usdc_mint_ok(mint: &AccountInfo) -> ProgramResult {
    let data = mint
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidMint))?;
    if data.len() < 82 || data[44] != 6 || data[45] != 1 {
        Err(fail(KevlarError::InvalidMint))
    } else {
        Ok(())
    }
}

fn mul_price(ticks: u64, tick_size: u64) -> Result<u64, ProgramError> {
    u64::try_from((ticks as u128).checked_mul(tick_size as u128).ok_or_else(|| fail(KevlarError::Overflow))?)
        .map_err(|_| fail(KevlarError::Overflow))
}

fn mul_notional(base_lots: u64, qpl: u64) -> Result<u64, ProgramError> {
    u64::try_from((base_lots as u128).checked_mul(qpl as u128).ok_or_else(|| fail(KevlarError::Overflow))?)
        .map_err(|_| fail(KevlarError::Overflow))
}

fn same_vol(market: &Market, vol_ai: &AccountInfo) -> ProgramResult {
    let (key, _) = pda::vol_pda(market.asset_id);
    same_key(vol_ai, &key)
}

fn load_config(account: &AccountInfo) -> Result<Config, ProgramError> {
    owned(account)?;
    let (key, _) = pda::config_pda();
    same_key(account, &key)?;
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    Config::unpack(&data)
}

fn load_vault(account: &AccountInfo) -> Result<Vault, ProgramError> {
    owned(account)?;
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    Vault::unpack(&data)
}

fn load_market(account: &AccountInfo) -> Result<Market, ProgramError> {
    owned(account)?;
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    Market::unpack(&data)
}

fn load_position(account: &AccountInfo) -> Result<Position, ProgramError> {
    owned(account)?;
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    Position::unpack(&data)
}

fn load_pending(account: &AccountInfo) -> Result<Pending, ProgramError> {
    owned(account)?;
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    Pending::unpack(&data)
}

fn mint_lp(
    mint: &AccountInfo,
    to: &AccountInfo,
    authority: &AccountInfo,
    amount: u64,
    bump: u8,
) -> ProgramResult {
    let bump_arr = [bump];
    let seeds = [Seed::from(b"config".as_ref()), Seed::from(bump_arr.as_ref())];
    token::mint_to(mint, to, authority, amount, &seeds)
}

fn transfer_vault(
    from: &AccountInfo,
    mint: &AccountInfo,
    to: &AccountInfo,
    trader: &AccountInfo,
    amount: u64,
    bump: u8,
) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    let decimals = token::mint_decimals(mint)?;
    let bump_arr = [bump];
    let seeds = [
        Seed::from(b"kevlar-trader".as_ref()),
        Seed::from(bump_arr.as_ref()),
    ];
    token::transfer(from, mint, to, trader, amount, decimals, Some(&seeds))
}

fn create(
    payer: &AccountInfo,
    account: &AccountInfo,
    space: usize,
    seed_bytes: &[&[u8]],
    bump: u8,
    owner: &Pubkey,
) -> ProgramResult {
    let bump_arr = [bump];
    let mut seeds: std::vec::Vec<Seed> = seed_bytes.iter().copied().map(Seed::from).collect();
    seeds.push(Seed::from(bump_arr.as_ref()));
    token::create_pda(payer, account, space, owner, &seeds)
}

fn close_account(account: &AccountInfo, dest: &AccountInfo) -> ProgramResult {
    let lamports = account.lamports();
    {
        let mut data = account
            .try_borrow_mut_data()
            .map_err(|_| fail(KevlarError::InvalidAccount))?;
        data.fill(0);
    }
    *account
        .try_borrow_mut_lamports()
        .map_err(|_| fail(KevlarError::InvalidAccount))? = 0;
    let mut dest_lamports = dest
        .try_borrow_mut_lamports()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    *dest_lamports = dest_lamports
        .checked_add(lamports)
        .ok_or_else(|| fail(KevlarError::Overflow))?;
    Ok(())
}

fn refs_of(accounts: &[AccountInfo]) -> std::vec::Vec<&AccountInfo> {
    accounts.iter().collect()
}

fn tail(
    accounts: &[AccountInfo],
    start: usize,
    gti_n: u8,
    atb_n: u8,
) -> Result<(&[AccountInfo], &[AccountInfo]), ProgramError> {
    let g = gti_n as usize;
    let a = atb_n as usize;
    if g == 0 || a == 0 || accounts.len() != start + g + a {
        return Err(fail(KevlarError::InvalidAccount));
    }
    Ok((&accounts[start..start + g], &accounts[start + g..]))
}

fn need<const N: usize>(accounts: &[AccountInfo], n: usize) -> Result<[&AccountInfo; N], ProgramError> {
    if accounts.len() < n || n != N {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let mut out: [&AccountInfo; N] = [&accounts[0]; N];
    for i in 0..N {
        out[i] = &accounts[i];
    }
    Ok(out)
}

fn signer(account: &AccountInfo) -> ProgramResult {
    if account.is_signer() {
        Ok(())
    } else {
        Err(fail(KevlarError::NotOwner))
    }
}

fn owned(account: &AccountInfo) -> ProgramResult {
    if account.owner() == &crate::ID {
        Ok(())
    } else {
        Err(fail(KevlarError::InvalidAccount))
    }
}

fn same_key(account: &AccountInfo, expected: &Pubkey) -> ProgramResult {
    if account.key().as_ref() == expected.as_ref() {
        Ok(())
    } else {
        Err(fail(KevlarError::InvalidAccount))
    }
}

fn pubkey_from(bytes: [u8; 32]) -> Pubkey {
    bytes
}

fn token_owned_by(account: &AccountInfo, mint: &Pubkey, owner: &Pubkey) -> ProgramResult {
    if token::token_mint(account)? != key_bytes(mint) || token::token_owner(account)? != key_bytes(owner) {
        Err(fail(KevlarError::InvalidAccount))
    } else {
        Ok(())
    }
}

fn system_ok(account: &AccountInfo) -> ProgramResult {
    if token::system_program_matches(account) {
        Ok(())
    } else {
        Err(fail(KevlarError::InvalidAccount))
    }
}

fn token_ok(account: &AccountInfo) -> ProgramResult {
    if token::token_program_matches(account) {
        Ok(())
    } else {
        Err(fail(KevlarError::InvalidMint))
    }
}

fn phoenix_ok(account: &AccountInfo) -> ProgramResult {
    if account.key().as_ref() == phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID.as_ref() {
        Ok(())
    } else {
        Err(fail(KevlarError::Phoenix))
    }
}

fn symbol_str(symbol: &[u8; 16]) -> &str {
    let end = symbol.iter().position(|b| *b == 0).unwrap_or(16);
    core::str::from_utf8(&symbol[..end]).unwrap_or("")
}

fn clock() -> Result<Clock, ProgramError> {
    Clock::get().map_err(|_| fail(KevlarError::InvalidAccount))
}
