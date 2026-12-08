//! SPEC §8.1 against real Phoenix mainnet BPF programs inside LiteSVM.
//! Run with `--test-threads=1`. Pricing vectors live in `kevlar-math`.

#[path = "support/mod.rs"]
mod support;

use kevlar::state::{STATUS_OPEN, STATUS_SETTLED, STATUS_TAILED};
use kevlar_math::{clamp_price, equity_session_open, funding_paid, Side};
use support::{world, World, FRIDAY_CLOSE_UNIX, MONDAY_REOPEN_UNIX, SATURDAY_UNIX, SESSION_UNIX};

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

    let g_sol = w.lots_at_most("SOL", assets * 30 / 100);
    let g_btc = w.lots_at_most("BTC", assets * 20 / 100);
    let g_nvda = w.lots_at_most("NVDA", assets * 30 / 100);
    let (_, a) = w.open("SOL", g_sol, 0);
    let (_, b) = w.open("BTC", g_btc, 0);
    let args = w.open_args(g_nvda, 0);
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

    // Accrue funding while the position is open. The charge stays inside the
    // 24h reserve, so both settle_payout deductions (floor net and leftover
    // reserve) are visible in the token-account delta.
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
        (diff - 2 * charge).abs() < 1_000,
        "payout diff {diff} charge {charge} (settle_payout subtracts funding twice)"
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
