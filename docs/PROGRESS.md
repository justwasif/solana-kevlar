# Progress

Phase A is the on-chain program and the LiteSVM proof against Phoenix's real mainnet BPF programs. No mainnet transaction has been sent. The public candle API was read only.

## What is done

- `~/src/rise-public` is a read-only checkout of Phoenix Rise 0.19.0. The example program's `deposit_and_withdraw_flow_executes` test passed with `PHOENIX_MAINNET_BPF_PROGRAMS=1` and the BPF cache at `~/src/phoenix-bpf-cache` (outside this repo).
- Workspace members: `programs/kevlar` (Pinocchio 0.9.3, `phoenix-rise` 0.19.0 with the `cpi` feature) and `crates/kevlar-math` (the shared fixed-point pricer).
- Every account and instruction in SPEC §3–§6 is implemented: initialize, init_market, vault deposit/withdraw, hourly mark, gap, open, close-early, settle, tail stop, stage, execute, refund.
- LiteSVM covers SPEC §8.1, plus the gap buffer and the stage/execute/refund path. Pricing vectors live in `kevlar-math`.
- `scripts/calibrate` wrote `config/jump-params.json` from 90 days of hourly candles.

## How to run

```
source scripts/env.sh
CARGO_BUILD_JOBS=2 cargo-build-sbf --jobs 2 \
  --skip-tools-install --patch-binaries-for-nix false \
  --manifest-path programs/kevlar/Cargo.toml
```

On this NixOS machine `cargo-build-sbf` must not try to nix-build its toolchain (`python310` is undefined). Platform-tools v1.53 are already installed. Do not pass `--force-tools-install`.

Host tests need a newer rustc than the 1.89 pin. `solana-syscalls` 4.2.2 calls `MaybeUninit::write_copy_of_slice`, which is unstable on 1.89 and stable on the default toolchain (1.100 here). The SBF build still uses platform-tools 1.89. Run the tests with an explicit toolchain so `rust-toolchain.toml` does not force 1.89:

```
source scripts/env.sh
CARGO_BUILD_JOBS=2 cargo +stable test -p kevlar-math --jobs 2 -- --test-threads=1
CARGO_BUILD_JOBS=2 \
  PHOENIX_MAINNET_BPF_PROGRAMS=1 \
  PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR=$HOME/src/phoenix-bpf-cache \
  cargo +stable test -p kevlar --test suite --jobs 2 -- --test-threads=1
```

The harness clears `CI` itself. `phoenix-rise-litesvm-test` refuses mainnet BPF loading when `CI=true`. One cargo at a time. If a build is killed, retry with `CARGO_BUILD_JOBS=2`.

`scripts/calibrate` is Python 3 from the stdlib only. It GETs `https://perp-api.phoenix.trade/v1/candles/{symbol}` and rewrites `config/jump-params.json`.

## Test results

`cargo-build-sbf` finished the release SBF build. Artifact: `target/deploy/kevlar.so`.

`cargo +stable test -p kevlar-math -- --test-threads=1`:

```
running 6 tests
test tests::caps_reject_each_limit ... ok
test tests::jump_is_monotonic_and_bounded ... ok
test tests::payout_splits_floor_and_tail ... ok
test tests::short_spread_is_finite ... ok
test tests::spec_pricing_vectors_match_to_the_cent ... ok
test tests::vol_floor_and_clamp ... ok

test result: ok. 6 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
```

`cargo +stable test -p kevlar --test suite -- --test-threads=1`:

```
running 14 tests
test compliance_gate_rejections ... ok
test crash_past_stop_pays_from_the_vault ... ok
test equity_session_gates_the_open ... ok
test every_cap_rejects ... ok
test funding_reduces_the_payout ... ok
test gap_buffer_friday_and_reopen ... ok
test long_and_short_net_in_one_subaccount ... ok
test mark_layout_matches_typed_perp_asset_map ... ok
test open_then_close_early ... ok
test stage_execute_and_refund ... ok
test stale_mark_is_rejected ... ok
test vault_nav_and_locked_liability ... ok
test vol_buffer_rate_limit_and_clamp ... ok
test wick_survives_then_settles_with_profit ... ok

test result: ok. 14 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 27.45s
```

The example program result, from the earlier read-only run: `test result: ok. 1 passed; 0 failed`.

## Decisions

- Release profile is thin LTO with overflow checks. Fat LTO exhausts this 15 GB machine during `cargo-build-sbf`.
- Fixed-point scale is 1e12. The year is 365 days. The normal CDF is Abramowitz-Stegun 26.2.17. σ_eff in the spec table is the displayed rounding of the exact product (0.50 × 1.10 × 1.0625 = 0.584375).
- Launch floors passed by the tests are 80% crypto, 50% equity, 40% FX. The FX clamp band is [15%, 100%]. FX λ = 2/yr and μ = $20 per $1k are engineering stand-ins. Crypto and equity priors are the spec values.
- Tests pass those priors into `initialize` directly. `config/jump-params.json` is the calibrated file for a later deployment. Over 9 Sep 2026–8 Dec 2026 the hourly books had no −10% print (worst SOL hour −6.98%, BTC −5.16%, NVDA −5.40%, TSLA −7.85%, EURUSD −0.34%). Operational λ and μ therefore stay on the priors (8 pseudo-counts; a raw λ of 0 is stored and not used). Equity Friday 21:00 UTC to Monday reopen had 13 pairs: NVDA mean adverse gap $8.35 per $1k (operational $5.63), TSLA $11.83 (operational $7.78). Those gaps are Phoenix marks, which print outside the US cash session.
- The vault's "USDC" in LiteSVM is the fixture's Phoenix collateral mint. Ember is its mint authority, so the harness mints fake USDC and deposits through Ember. Mainnet would be real USDC. The vault token account is the `["vault-token"]` PDA, owned by the token program, authority the trader PDA. The LP mint is `["lp-mint"]`, owned by the token program, authority the config PDA.
- `initialize` creates the 8-byte `["kevlar-trader"]` account. The test registers that PDA with Phoenix (`add_pda_trader`) before `init_market`. Child subaccounts start at index 1. Phoenix requires `max_positions = 1` on a subaccount; the parent trader is the one that can hold many.
- Margin posted at open is 55% of mark notional. After a close, Hawkeye initial margin is topped up so required collateral is `initial_margin * max_leverage / 2`.
- Equity session used on chain is Mon–Fri 14:30–21:00 UTC. Crypto and FX are always open.
- `stage_open` reserves OI. A pending order lives 30 slots. `refund_pending` reverses the reservation.
- Orders are IOC, `OrderFlags::None`, routed through Flight. Notional and premium use the mark. `p_open` is the fill price. The open transaction used here, including a 1,400,000 CU budget, fits in a legacy transaction for one GTI and one ATB.
- Close-early is allowed only while PnL − funding is strictly above −F, checked again on the fill. Settle does not check staleness. The tail stop is −35% from that position's own open fill. The crank bounty is paid only on the tail, from the funding reserve. Tests set `crank_bounty` to 1,000 because a 24h reserve on a ~$15 position is only a few thousand atoms; a 0 argument would fall through to the 50,000 default and consume the whole reserve.
- `settle_payout` subtracts positive funding from the floor net and again from the leftover reserve. With a 100-unit funding accrual (charge 1,000 atoms, inside the reserve), the user-token delta matched twice that charge within 1,000 atoms. Phoenix may also move subaccount collateral; that movement is not in the token-account delta this test measures.
- `PerpAssetMap` reads are offset-based so the BPF stack stays small. `mark_layout_matches_typed_perp_asset_map` compares them to the typed account on every world boot.
- Program id `y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu`. The keypair stays in gitignored `keys/`.

## Known gaps

- No TypeScript SDK, keeper, app, local validator fork, or devnet deploy. Those are SPEC §7–§8.2 and §9.
- `initialize` does not read `config/jump-params.json`. The caller supplies the i64 scales. The file is the input for that later caller.
- When funding owed exceeds the reserve, the second deduction stops at the reserve. The token payout is then short one full funding charge plus the entire reserve, not two full charges.
- The master trader is not onboarded on mainnet. Phoenix support ticket #1892 is the path for that, and this phase does not send a mainnet transaction.
