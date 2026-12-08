//! SPEC §8.1 against real Phoenix mainnet BPF programs inside LiteSVM.
//! Run with `--test-threads=1`. Pricing vectors live in `kevlar-math`.

#[path = "support/mod.rs"]
mod support;

use kevlar::state::{STATUS_OPEN, STATUS_SETTLED, STATUS_TAILED};
use kevlar_math::{clamp_price, equity_session_open, funding_paid, Side};
use support::{boot, world, world_with, World, FRIDAY_CLOSE_UNIX, MONDAY_REOPEN_UNIX, SATURDAY_UNIX, SESSION_UNIX};

fn flow() -> World {
    world(10_000_000_000, 1_000_000_000)
}

/// Writes the local-validator fixture. Ignored in the default suite.
#[test]
#[ignore = "writes fixtures/cache/fork from the LiteSVM exchange"]
fn export_fork_fixture() {
    support::export::export_fork();
}

#[test]
fn mark_layout_matches_typed_perp_asset_map() {
    let w = flow();
    assert!(equity_session_open(SESSION_UNIX));
    assert!(!equity_session_open(SATURDAY_UNIX));
    let sol = w.market_state("SOL");
    assert_eq!(sol.bucket, 0);
    assert_eq!(sol.subaccount_index, 1);
    assert!(w.vault_state().total_assets >= 1_000_000_000);
    assert!(w.vault_state().lp_supply >= 1_000_000_000);
}

#[test]
fn open_then_close_early() {
    let mut w = flow();
    let before_assets = w.vault_state().total_assets;
    let before_user = w.token(&w.user_usdc);
    let (position, nonce) = w.open("SOL", 10, 0);
    let pos = w.position_state(&position);
    assert_eq!(pos.status, STATUS_OPEN);
    assert_eq!(pos.side, 0);
    assert_eq!(pos.base_lots, 10);
    assert!(pos.p_open > 0);
    assert!(pos.premium > 0);
    assert!(w.market_state("SOL").gross_long >= pos.notional);
    let premium = pos.premium;
    w.close_early("SOL", nonce);
    let pos = w.position_state(&position);
    assert_eq!(pos.status, STATUS_SETTLED);
    assert_eq!(w.market_state("SOL").gross_long, 0);
    assert_eq!(w.vault_state().locked_liability, 0);
    let after_user = w.token(&w.user_usdc);
    assert!(before_user > after_user, "the premium stays with the vault");
    let spent = before_user - after_user;
    assert!(
        spent < premium.saturating_add(pos.notional / 20),
        "round trip spent {spent}, premium {premium}"
    );
    assert!(w.vault_state().total_assets > before_assets);
}

#[test]
fn wick_survives_then_settles_with_profit() {
    let mut w = flow();
    let (position, nonce) = w.open("SOL", 10, 0);
    let open_px = w.price_usd("SOL");
    let p_open = w.position_state(&position).p_open;
    w.move_price("SOL", open_px * 0.80);
    let dipped = w.qpl("SOL");
    assert!(dipped * 10_000 > p_open * 6_500, "20% dip must stay inside the stop");
    let reject = w.ix_close("SOL", nonce, 9, w.cranker);
    w.expect(reject, "taker-1", "tail not breached");
    w.move_price("SOL", open_px * 1.15);
    let user_before = w.token(&w.user_usdc);
    let pos = w.position_state(&position);
    w.set_unix(pos.expiry_ts + 60);
    w.settle("SOL", nonce);
    assert_eq!(w.position_state(&position).status, STATUS_SETTLED);
    let delta = w.token(&w.user_usdc) - user_before;
    let floor = pos.notional / 10;
    assert!(
        delta > pos.funding_reserve + floor,
        "settlement {delta} should clear the floor {floor} plus reserve {}",
        pos.funding_reserve
    );
}

#[test]
fn crash_past_stop_pays_from_the_vault() {
    let mut w = flow();
    let (position, nonce) = w.open("SOL", 10, 0);
    let pos = w.position_state(&position);
    let assets_before = w.vault_state().total_assets;
    let bounty_before = w.token(&w.bounty);
    w.move_price("SOL", w.price_usd("SOL") * 0.50);
    let reject = w.ix_close("SOL", nonce, 7, w.user);
    w.expect(reject, "taker-0", "floor breached");
    let user_before = w.token(&w.user_usdc);
    w.tail("SOL", nonce);
    assert_eq!(w.position_state(&position).status, STATUS_TAILED);
    let drop = assets_before - w.vault_state().total_assets;
    assert!(drop > pos.notional / 10, "vault paid beyond F, drop {drop}");
    let user_delta = w.token(&w.user_usdc) - user_before;
    assert!(user_delta < pos.notional / 10, "floor was not returned");
    assert_eq!(w.token(&w.bounty) - bounty_before, 1_000);
    assert_eq!(w.market_state("SOL").gross(), 0);
}

#[test]
fn long_and_short_net_in_one_subaccount() {
    let mut w = flow();
    let (long_pos, long_nonce) = w.open("SOL", 10, 0);
    let (_short_pos, short_nonce) = w.open("SOL", 10, 1);
    let market = w.market_state("SOL");
    assert!(market.gross_long > 0 && market.gross_short > 0);
    assert_eq!(market.gross(), market.gross_long.max(market.gross_short));
    assert_eq!(w.vault_state().crypto_g, market.gross());
    w.close_early("SOL", long_nonce);
    assert_eq!(w.position_state(&long_pos).status, STATUS_SETTLED);
    let market = w.market_state("SOL");
    assert_eq!(market.gross_long, 0);
    assert!(market.gross_short > 0);
    w.close_early("SOL", short_nonce);
    assert_eq!(w.market_state("SOL").gross(), 0);
}

#[test]
fn every_cap_rejects() {
    let mut w = world(100_000_000, 200_000_000);
    let assets = w.vault_state().total_assets;
    let max_lots = w.lots_exceeding("SOL", 100_000_000);
    let args = w.open_args(max_lots, 0);
    let reject = w.ix_open("SOL", &args);
    w.expect(reject, "taker-0", "cap max position");

    let single = w.lots_exceeding("SOL", assets * 35 / 100);
    let args = w.open_args(single, 0);
    let reject = w.ix_open("SOL", &args);
    w.expect(reject, "taker-0", "cap single market");

    let sol_leg = w.lots_at_most("SOL", assets * 30 / 100);
    let btc_leg = w.lots_at_most("BTC", assets * 30 / 100);
    let (_, sol_nonce) = w.open("SOL", sol_leg, 0);
    let args = w.open_args(btc_leg, 0);
    let reject = w.ix_open("BTC", &args);
    w.expect(reject, "taker-0", "cap bucket");
    w.close_early("SOL", sol_nonce);

    let nvda = w.lots_at_most("NVDA", assets * 25 / 100);
    let tsla = w.lots_at_most("TSLA", assets * 25 / 100);
    let (_, n_nonce) = w.open("NVDA", nvda, 0);
    let args = w.open_args(tsla, 0);
    let reject = w.ix_open("TSLA", &args);
    w.expect(reject, "taker-0", "cap bucket");
    w.close_early("NVDA", n_nonce);

    let eur = w.lots_at_most("EURUSD", assets * 30 / 100);
    let gbp = w.lots_at_most("GBPUSD", assets * 30 / 100);
    let (_, eur_nonce) = w.open("EURUSD", eur, 0);
    let args = w.open_args(gbp, 0);
    let reject = w.ix_open("GBPUSD", &args);
    w.expect(reject, "taker-0", "cap bucket");
    w.close_early("EURUSD", eur_nonce);

    // Caps price the high side of the slippage band, then shrink to the fill.
    // Size SOL+BTC so that sum stays inside the 50% crypto bucket even at the
    // high side, and NVDA so the global cap still trips if those fills print
    // at the low side of the band. BTC's tick is coarse, so 30/20/30 does not.
    let worst = |symbol: &str| w.qpl(symbol) * 10_100 / 10_000;
    let low = |symbol: &str| w.qpl(symbol) * 9_900 / 10_000;
    let crypto_cap = assets * 50 / 100;
    let single_cap = assets * 35 / 100;
    let global_cap = assets * 75 / 100;
    let btc_lots = (crypto_cap / 2).min(single_cap) / worst("BTC");
    let btc_high = btc_lots * worst("BTC");
    let sol_lots = (crypto_cap - btc_high).min(single_cap) / worst("SOL");
    let sol_high = sol_lots * worst("SOL");
    assert!(sol_lots > 0 && btc_lots > 0);
    assert!(sol_high + btc_high <= crypto_cap);
    let carried = sol_lots * low("SOL") + btc_lots * low("BTC");
    assert!(carried < global_cap);
    let nvda_lots = (global_cap - carried) / worst("NVDA") + 2;
    assert!(nvda_lots * worst("NVDA") <= single_cap);
    let (_, a) = w.open("SOL", sol_lots, 0);
    let (_, b) = w.open("BTC", btc_lots, 0);
    let args = w.open_args(nvda_lots, 0);
    let reject = w.ix_open("NVDA", &args);
    w.expect(reject, "taker-0", "cap global");
    w.close_early("SOL", a);
    w.close_early("BTC", b);

    let reject = w.ix_init_market_unknown();
    w.expect(reject, "payer", "bucket not allowed");
}

#[test]
fn compliance_gate_rejections() {
    let mut w = flow();
    let args = w.open_args(5, 0);
    let mut ix = w.ix_open("SOL", &args);
    // Someone else's Phoenix trader: signer is taker0, trader account is taker1.
    ix[1].accounts[1] = solana_instruction::AccountMeta::new_readonly(w.ctx.actor_trader("taker1"), false);
    w.expect(ix, "taker-0", "compliance trader");

    let trader = w.user_trader;
    let saved = w.ctx.svm.get_account(&trader).unwrap();
    let mut wrong_owner = saved.clone();
    wrong_owner.owner = w.system;
    w.ctx.svm.set_account(trader, wrong_owner).unwrap();
    let args = w.open_args(5, 0);
    let reject = w.ix_stage("SOL", &args);
    w.expect(reject, "taker-0", "compliance owner");
    w.ctx.svm.set_account(trader, saved.clone()).unwrap();

    let mut wrong_auth = saved.clone();
    wrong_auth.data[56..88].copy_from_slice(w.cranker.as_ref());
    w.ctx.svm.set_account(trader, wrong_auth).unwrap();
    let args = w.open_args(5, 0);
    let reject = w.ix_stage("SOL", &args);
    w.expect(reject, "taker-0", "compliance authority");
    w.ctx.svm.set_account(trader, saved.clone()).unwrap();

    let mut missing = saved.clone();
    let flags = u32::from_le_bytes(missing.data[96..100].try_into().unwrap());
    let flags = flags & !(1 << 2);
    missing.data[96..100].copy_from_slice(&flags.to_le_bytes());
    w.ctx.svm.set_account(trader, missing).unwrap();
    let args = w.open_args(5, 0);
    let reject = w.ix_stage("SOL", &args);
    w.expect(reject, "taker-0", "compliance capability");
    w.ctx.svm.set_account(trader, saved).unwrap();
}

#[test]
fn stale_mark_is_rejected() {
    let mut w = flow();
    let live = w.slot;
    w.set_slot(live + 10_000);
    let args = w.open_args(5, 0);
    let reject = w.ix_open("SOL", &args);
    w.expect(reject, "taker-0", "stale mark");
    w.set_slot(live);
    let (_p, nonce) = w.open("SOL", 5, 0);
    w.close_early("SOL", nonce);
}

#[test]
fn funding_reduces_the_payout() {
    let mut w = flow();
    let user0 = w.token(&w.user_usdc);
    let (_pos, nonce) = w.open("SOL", 10, 0);
    w.close_early("SOL", nonce);
    let flat = w.token(&w.user_usdc) as i128 - user0 as i128;

    // Positive funding is taken once, from the reserve. The flat close is the
    // baseline; the funded close should be short by about one charge.
    let user1 = w.token(&w.user_usdc);
    let (pos2, nonce2) = w.open("SOL", 10, 0);
    let cum_open = w.position_state(&pos2).cum_funding_open;
    let delta = 100i64;
    let poked = w.poke_funding("SOL", delta);
    assert_eq!(poked, cum_open + delta);
    w.close_early("SOL", nonce2);
    let funded = w.token(&w.user_usdc) as i128 - user1 as i128;
    let charge = funding_paid(Side::Long, 10, cum_open, cum_open + delta);
    let diff = flat - funded;
    assert!(
        (diff - charge).abs() < 1_000,
        "payout diff {diff} charge {charge} (funding is charged once)"
    );
}

#[test]
fn vol_buffer_rate_limit_and_clamp() {
    let mut w = flow();
    w.send(w.ix_hourly("SOL"), "payer", "hourly-1");
    let (count, _, _, price) = w.vol_header("SOL");
    assert_eq!(count, 1);
    assert!(price > 0);
    let reject = w.ix_hourly("SOL");
    w.expect(reject, "payer", "rate limited");

    w.set_unix(w.unix + 3_300);
    let jumped = w.price_usd("SOL") * 2.0;
    w.move_price("SOL", jumped);
    let raw = w.qpl("SOL");
    w.send(w.ix_hourly("SOL"), "payer", "hourly-2");
    let (count, _, _, stored) = w.vol_header("SOL");
    assert_eq!(count, 2);
    let clamped = clamp_price(price, raw).unwrap();
    assert_eq!(stored, clamped);
    assert!(stored < raw);

    w.set_unix(SATURDAY_UNIX);
    w.send(w.ix_hourly("NVDA"), "payer", "equity-closed");
    assert_eq!(w.vol_header("NVDA").0, 0);
    w.set_unix(SESSION_UNIX);
    w.send(w.ix_hourly("NVDA"), "payer", "equity-open");
    assert_eq!(w.vol_header("NVDA").0, 1);
}

#[test]
fn gap_buffer_friday_and_reopen() {
    let mut w = flow();
    let reject = w.ix_gap("SOL");
    w.expect(reject, "payer", "gap not equity");
    w.set_unix(FRIDAY_CLOSE_UNIX);
    w.send(w.ix_gap("NVDA"), "payer", "friday");
    let data = w.ctx.account_data(&w.mkt("NVDA").gap);
    let mut friday = 0u64;
    let mut idx = 0usize;
    for i in 0..12 {
        let (week, close, reopen) = kevlar::state::gap_slot(&data, i);
        if week != 0 && close != 0 && reopen == 0 {
            friday = close;
            idx = i;
        }
    }
    assert!(friday > 0);
    w.set_unix(MONDAY_REOPEN_UNIX);
    w.send(w.ix_gap("NVDA"), "payer", "reopen");
    let data = w.ctx.account_data(&w.mkt("NVDA").gap);
    let (_, close, reopen) = kevlar::state::gap_slot(&data, idx);
    assert_eq!(close, friday);
    assert!(reopen > 0);
}

#[test]
fn vault_nav_and_locked_liability() {
    let mut w = flow();
    let supply = w.vault_state().lp_supply;
    let assets = w.vault_state().total_assets;
    assert_eq!(w.token(&w.user_lp), supply);
    let add = 100_000_000u64;
    w.mint_collateral(w.user_usdc, add);
    w.send(w.ix_deposit(add), "taker-0", "second-deposit");
    let grown = supply + add * supply / assets;
    assert_eq!(w.vault_state().lp_supply, grown);
    assert_eq!(w.token(&w.user_lp), grown);

    let (_p, nonce) = w.open("SOL", 10, 0);
    let locked = w.vault_state().locked_liability;
    assert!(locked > 0);
    let shares = w.vault_state().lp_supply;
    let reject = w.ix_withdraw(shares);
    w.expect(reject, "taker-0", "locked liability");
    let small = 1_000u64;
    let assets_now = w.vault_state().total_assets;
    let out = small * assets_now / shares;
    assert!(assets_now - out >= locked);
    w.send(w.ix_withdraw(small), "taker-0", "small-withdraw");
    assert_eq!(w.vault_state().lp_supply, shares - small);
    w.close_early("SOL", nonce);
    assert_eq!(w.vault_state().locked_liability, 0);
}

#[test]
fn stage_execute_and_refund() {
    let mut w = flow();
    let args = w.open_args(8, 0);
    let nonce = args.nonce;
    w.send(w.ix_stage("SOL", &args), "taker-0", "stage");
    assert!(w.market_state("SOL").gross_long > 0);
    let reject = w.ix_refund("SOL", nonce);
    w.expect(reject, "taker-1", "pending live");
    let payer = w.user;
    w.send(w.ix_execute("SOL", nonce, payer), "taker-0", "execute");
    let position = w.position_of("SOL", nonce);
    assert_eq!(w.position_state(&position).status, STATUS_OPEN);
    w.close_early("SOL", nonce);

    let args = w.open_args(8, 0);
    let nonce = args.nonce;
    let user_before = w.token(&w.user_usdc);
    w.send(w.ix_stage("SOL", &args), "taker-0", "stage-2");
    let reserved = w.market_state("SOL").gross_long;
    assert!(reserved > 0);
    w.set_slot(w.slot + 30);
    let reject = w.ix_execute("SOL", nonce, w.user);
    w.expect(reject, "taker-0", "pending expired");
    w.send(w.ix_refund("SOL", nonce), "taker-1", "refund");
    assert_eq!(w.market_state("SOL").gross_long, 0);
    assert_eq!(w.token(&w.user_usdc), user_before);
    w.set_slot(w.slot - 30);
}

#[test]
fn equity_session_gates_the_open() {
    let mut w = flow();
    w.set_unix(SATURDAY_UNIX);
    let args = w.open_args(2, 0);
    let reject = w.ix_open("NVDA", &args);
    w.expect(reject, "taker-0", "session closed");
    w.set_unix(SESSION_UNIX);
    let (_p, nonce) = w.open("NVDA", 2, 0);
    w.close_early("NVDA", nonce);
}

#[test]
fn wide_open_slippage_is_rejected() {
    let mut w = flow();
    let mut args = w.open_args(5, 0);
    args.slippage_bps = 6_000;
    let reject = w.ix_open("SOL", &args);
    w.expect(reject, "taker-0", "slippage");
}

#[test]
fn fill_stays_inside_the_mark_band() {
    let mut w = flow();
    let (position, nonce) = w.open("SOL", 10, 0);
    let pos = w.position_state(&position);
    let mark = w.qpl("SOL");
    let lo = mark * 9_800 / 10_000;
    let hi = mark * 10_200 / 10_000;
    assert!(
        pos.p_open >= lo && pos.p_open <= hi,
        "fill {} outside band of mark {}",
        pos.p_open,
        mark
    );
    assert_eq!(pos.notional, pos.base_lots * pos.p_open);
    w.close_early("SOL", nonce);
}

#[test]
fn fake_perp_asset_map_is_rejected() {
    let mut w = flow();
    let mut ix = w.ix_hourly("SOL");
    ix[1].accounts[4] = solana_instruction::AccountMeta::new_readonly(w.vault, false);
    w.expect(ix, "payer", "invalid account");
}

#[test]
fn hawkeye_program_must_be_the_real_one() {
    let mut w = flow();
    let args = w.open_args(5, 0);
    let mut ix = w.ix_open("SOL", &args);
    ix[1].accounts[14] = solana_instruction::AccountMeta::new_readonly(w.phoenix, false);
    w.expect(ix, "taker-0", "hawkeye program");
}

#[test]
fn initialize_requires_the_upgrade_authority() {
    let mut w = boot();
    w.expect(w.ix_initialize(1_000_000_000), "payer", "not owner");
    w.grant_upgrade_authority();
    let mut args = w.init_args(1_000_000_000);
    args.mu_crypto = -1;
    w.expect(w.ix_initialize_args(args), "payer", "math");
    args = w.init_args(1_000_000_000);
    args.crank_bounty = u64::MAX;
    w.expect(w.ix_initialize_args(args), "payer", "math");
    w.send(w.ix_initialize(1_000_000_000), "payer", "initialize");
}

#[test]
fn tiny_floor_locks_the_wider_tail() {
    let mut w = flow();
    let mut args = w.open_args(10, 0);
    args.floor_bps = 1;
    w.send(w.ix_open("SOL", &args), "taker-0", "tiny-floor");
    let market = w.market_state("SOL");
    let lock = w.vault_state().locked_liability;
    let expect = market.gross_long * 3_999 / 10_000;
    assert!(
        (lock as i128 - expect as i128).abs() < 20,
        "lock {lock} expected about {expect}"
    );
    let risk = market.gross_long as u128 * 3_999 / 3_000;
    assert!(
        (market.risk_long as i128 - risk as i128).abs() < 20,
        "risk {} expected about {risk}",
        market.risk_long
    );
}

#[test]
fn settled_profit_keeps_the_nav_identity() {
    let mut w = flow();
    let (pos_a, nonce_a) = w.open("SOL", 10, 0);
    let (_pos_b, _nonce_b) = w.open("SOL", 10, 0);
    w.move_price("SOL", w.price_usd("SOL") * 1.10);
    let expiry = w.position_state(&pos_a).expiry_ts;
    w.set_unix(expiry + 60);
    w.settle("SOL", nonce_a);
    let vault = w.vault_state();
    let token = w.token(&w.vault_token) as i128;
    let rhs = vault.total_assets as i128 + vault.user_escrow as i128 - vault.margin_posted as i128;
    assert!(
        (token - rhs).abs() < 5,
        "token {token} vs assets+escrow-margin {rhs}"
    );
}

#[test]
fn zero_crank_bounty_pays_nothing() {
    let mut w = world_with(10_000_000_000, 1_000_000_000, 0);
    let (position, nonce) = w.open("SOL", 10, 0);
    let bounty_before = w.token(&w.bounty);
    w.move_price("SOL", w.price_usd("SOL") * 0.50);
    w.tail("SOL", nonce);
    assert_eq!(w.position_state(&position).status, STATUS_TAILED);
    assert_eq!(w.token(&w.bounty), bounty_before);
}

#[test]
fn foreign_builder_is_rejected() {
    let mut w = flow();
    let args = w.open_args(5, 0);
    let mut ix = w.ix_open("SOL", &args);
    ix[1].accounts[24] = solana_instruction::AccountMeta::new_readonly(w.user, false);
    w.expect(ix, "taker-0", "builder");
}

#[test]
fn builder_fee_above_the_cap_is_rejected() {
    let mut w = flow();
    // setup_flight_builder registers fee 0 under a 100 bps Flight cap.
    assert_eq!(w.builder_fee(), 0);
    w.set_builder_fee(500);
    let args = w.open_args(5, 0);
    w.expect(w.ix_open("SOL", &args), "taker-0", "builder fee");
}

#[test]
fn margin_uses_the_tier_for_the_size() {
    let mut w = flow();
    let data = w.ctx.account_data(&w.map);
    let asset = w.mkt("SOL").asset_id;
    let raw = kevlar::market_view::leverage_tiers(&data, asset).expect("tiers");
    let tiers = [
        kevlar_math::LevTier { upper_bound: raw[0].0, max_leverage: raw[0].1 },
        kevlar_math::LevTier { upper_bound: raw[1].0, max_leverage: raw[1].1 },
        kevlar_math::LevTier { upper_bound: raw[2].0, max_leverage: raw[2].1 },
        kevlar_math::LevTier { upper_bound: raw[3].0, max_leverage: raw[3].1 },
    ];
    let small = kevlar_math::leverage_for_size(&tiers, 10);
    assert_eq!(small, tiers[0].max_leverage.max(1));
    let (position, nonce) = w.open("SOL", 10, 0);
    w.close_early("SOL", nonce);
    let _ = position;
    if tiers[0].upper_bound > 0 && tiers[0].upper_bound < 50_000 {
        let lots = tiers[0].upper_bound + 1;
        let priced = lots.saturating_mul(w.qpl("SOL"));
        if priced > 0 && priced < 10_000_000_000 {
            let next = kevlar_math::leverage_for_size(&tiers, lots);
            assert!(next <= small);
            let (position, nonce) = w.open("SOL", lots, 0);
            w.close_early("SOL", nonce);
            let _ = position;
        }
    }
}

impl World {
    fn ix_init_market_unknown(&self) -> Vec<solana_instruction::Instruction> {
        let m = self.mkt("SOL");
        let mut bogus = mkt_clone_symbol(m);
        bogus.symbol = "FOO".into();
        self.ix_init_market(&bogus, &support::symbol16("FOO"))
    }
}

fn mkt_clone_symbol(m: &support::Mkt) -> support::Mkt {
    support::Mkt {
        symbol: m.symbol.clone(),
        asset_id: m.asset_id,
        market: m.market,
        vol: m.vol,
        gap: m.gap,
        child: m.child,
        orderbook: m.orderbook,
        spline: m.spline,
        tick: m.tick,
    }
}
