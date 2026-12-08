# Progress

Phase A (program and LiteSVM) and Phase B (TypeScript SDK, keeper, local fork, end-to-end script) are done. No mainnet transaction has been sent. Mainnet RPC and the public candle API are read-only.

## What is done

- `~/src/rise-public` is a read-only checkout of Phoenix Rise 0.19.0. The example program's `deposit_and_withdraw_flow_executes` test passed with `PHOENIX_MAINNET_BPF_PROGRAMS=1` and the BPF cache at `~/src/phoenix-bpf-cache` (outside this repo).
- Workspace members: `programs/kevlar` (Pinocchio 0.9.3, `phoenix-rise` 0.19.0 with the `cpi` feature) and `crates/kevlar-math` (the shared fixed-point pricer).
- Every account and instruction in SPEC §3–§6 is implemented: initialize, init_market, vault deposit/withdraw, hourly mark, gap, open, close-early, settle, tail stop, stage, execute, refund.
- LiteSVM covers SPEC §8.1, plus the gap buffer and the stage/execute/refund path. Pricing vectors live in `kevlar-math`.
- `scripts/calibrate` wrote `config/jump-params.json` from 90 days of hourly candles.

## How to run

```
source scripts/env.sh
CARGO_BUILD_JOBS=2 cargo-build-sbf --arch v3 --jobs 2 \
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
running 15 tests
test compliance_gate_rejections ... ok
test crash_past_stop_pays_from_the_vault ... ok
test equity_session_gates_the_open ... ok
test every_cap_rejects ... ok
test export_fork_fixture ... ignored, writes fixtures/cache/fork from the LiteSVM exchange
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

test result: ok. 14 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 86.38s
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

## Phase B

TypeScript workspace (`pnpm`), `@kevlar/sdk` on `@solana/web3.js`, a single-process keeper, `scripts/fork-up.sh`, and `scripts/e2e.ts`. The Next.js app is still SPEC §7 and was not started.

### How to run

```
source scripts/env.sh
pnpm install
pnpm -r test
```

`pnpm -r test` runs the SDK tests (spec §5 cents, Rust grid cross-check, Phoenix public API, read-only mainnet PerpAssetMap) and the keeper decision tests. The grid test shells out to `cargo +stable run -p kevlar-math --example grid`. One cargo at a time.

The fork is a LiteSVM account dump plus the cached mainnet BPF files. Surfpool is not installed. `solana-test-validator` is. Export (heavy, only when `fixtures/cache/fork/manifest.json` is missing):

```
source scripts/env.sh
unset CI
export PHOENIX_MAINNET_BPF_PROGRAMS=1
export PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR=$HOME/src/phoenix-bpf-cache
CARGO_BUILD_JOBS=2 cargo +stable test -p kevlar --test suite export_fork_fixture --jobs 2 -- --ignored --test-threads=1 --nocapture
bash scripts/fork-up.sh start
pnpm exec tsx scripts/e2e.ts
```

`fixtures/cache/` and `scripts/clockshim.so` are gitignored. The cache holds keypairs. Do not commit it or the validator log.

Keeper against a running fork:

```
pnpm exec tsx keeper/src/cli.ts --rpc http://127.0.0.1:8899 --manifest fixtures/cache/fork/manifest.json --keypair fixtures/cache/fork/keys/payer.json --once
```

### Decisions

- SDK client is `@solana/web3.js`. Instruction builders and decoders follow `programs/kevlar/src` (little-endian, no padding). Account metas follow the LiteSVM `ix_*` builders.
- Pricing is a direct port of `crates/kevlar-math`. The spec cents and a Rust grid both match. The cross-check bound is 0.5%; the grid matched exactly.
- Fork initialize uses the same prior scales as the LiteSVM tests (launch 0.80/0.50/0.40, λ 8/3/2, μ 45/35/20 per $1k, weekend 1.2 per $1k), not the operational weekend fit in `config/jump-params.json`. `staleness_secs` is 3600 so a few minutes of slots do not stale Kevlar's own mark check. `crank_bounty` is 1000.
- The validator loads `target/deploy/kevlar.so` and the cached Phoenix BPF (`eternal`, `ember`, `hawkeye`, `flight`, `flicker`) with `--bpf-program`. It does not `--clone-upgradeable-program` and does not clone the mainnet global config: those addresses are reused with the fixture's bytes. `--clone-feature-set` is not used.
- `fork-up.sh` tries a read-only `--clone` of the mainnet PerpAssetMap `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC` (a different address from the fixture map). This machine's validator HTTP client failed that fetch. The script relaunches without the clone. The SDK unit test still decodes that account with `getAccountInfo`. Trading uses the fixture map.
- The master trader and the test user were made able to trade by the LiteSVM fixture (`add_pda_trader` and the actor capability flags) before the dump. The validator does not have Phoenix root keys. That is account-byte state, not a mainnet onboarding.
- `solana-test-validator` has `--warp-slot` only at genesis. Unix time is `LD_PRELOAD` of `scripts/clockshim.c` (`KEVLAR_CLOCK_OFFSET` on `clock_gettime`, `gettimeofday`, and `time`). Session genesis is Monday 2024-01-08 15:00 UTC (`1704726000`). Observed unix runs a few seconds later and is still inside the equity session. Tenor 0 is 24h in the program, so expiry is a dump plus restart at `unix + 25h` and the dumped slot (staleness is slots; expiry is unix).
- Hawkeye rejected an open when the mark slot was still the export slot (20) and the validator had moved to slot 74 (`OracleMarkPriceUnavailable` on `WithdrawQuoteCollateral`, custom `0x3001`). The Flight fill itself had succeeded. Every Hawkeye instruction is now preceded, in the same transaction, by the fixture oracle update at the current USD price so the mark slot becomes the execution slot. Spline is moved only when the tail scenario changes the price.
- Address-lookup-table entries are not usable in the slot they were extended. `extendLookupTable` waits until `getSlot()` is past that slot. `sendV0` treats a confirmed transaction with `meta.err` as a failure and surfaces the logs.
- Phoenix child subaccounts are registered with `max_positions = 1`. A two-market init assigns SOL subaccount 1 and NVDA subaccount 2. SOL opens are sequential. The keeper's settle position is the NVDA open, so it can sit beside the SOL settle position.
- A staged pending order dies after 30 slots. The lookup table is filled before `stage_open`, and `execute_fill` is sent immediately, with no table extension between them.
- Close-early and settle both write status `SETTLED` (2). The tail writes `TAILED` (3).
- Tail method that ran: same transaction republished the SOL oracle at 60% of mark ($150 → $90, ticks 150000 → 90000, slot 114) and moved the spline with it. Maker bids were left in place. `trigger_tail_stop` landed and the position status is `TAILED`. The stop reads the oracle mark. The fill price is the book match, not a separate printed fill. The mark was then restored to $150 before the later opens so those positions were not already through the stop.
- The keeper cycle on the warped fork recorded SOL and NVDA hourly marks, the NVDA gap (a session no-op when nothing is awaiting reopen), and settled the NVDA position. `prepareTrade` republishes that market's oracle inside the settle transaction. On a live cluster Phoenix publishes marks; the keeper does not have the oracle key unless the caller supplies `prepareTrade`.

### Test results

`pnpm -r test`: SDK 7 passed (spec cents, Rust grid, Phoenix API, mainnet map read). Keeper `decide` 3 passed.

`cargo +stable test -p kevlar-math`: 6 passed.

`cargo +stable test -p kevlar --test suite`: 14 passed, 1 ignored (`export_fork_fixture`), 86.38s.

`pnpm exec tsx scripts/e2e.ts` against `bash scripts/fork-up.sh start` exited 0. The validator's mainnet clone failed and the script continued on the local fixture. During the +25h restart the websocket client logged `ECONNREFUSED` while the process was down; the fork then came back and the rest of the script passed. Output:

```
fork ready mode=start slot=20 unix_target=1704726000 unix_observed=1704726004
{"label":"clock","value":{"slot":"23","unix":"1704726011"}}
{"label":"initialize","signature":"7NMAF8gXFL2bn6B1y62CXNqFBTL5Eq98TgeB4SqdrJVJ24wqsYHKcYsQx7fkSTwJxacmgCt47XtNdefquvmJ3Af"}
{"label":"lp-ata","signature":"2ViT8NssEqSvNkxVA6BDjdMJBB9XPi4eE4QQePS5zqNABjKZirTsJfA63Pqw3pDucQiRP4NDKWMTfxCesKs8t7PA"}
{"label":"init-SOL","signature":"4g9rvrRQTs36n6AruQNd424XaCUozqwst7mFYHeca1pu9EjyfJfQWUiwr6MkHjvELwsPfr2UkFNAE5hAGfuDoB1k"}
{"label":"init-NVDA","signature":"47LxsbuwArwGT9ui2HrfbkP3BXaHcq3A9WuagB7bjSGj77skVwWFWTQyeEhTgaUfrziuyHPWMsjf1SYwvSqGWi5V"}
{"label":"vault-deposit","signature":"2sLdwk4Ni7hJqm6EDY1yYDUfuisHLGRnJuQd4oWaWDY2vaZTiTuwC1dWyJnUBHfsk8HN6phVLnV8MwywcT1h8PwM"}
{"label":"hourly-SOL","signature":"3vQfiXngN2RDykoehSQ1pBxVQrhWu3SxubHZ5nqwKvPFgZmDxsgH6vtKARQmJAQyKGRdVxkCBxVzJ4nmTN5vbY2B"}
{"label":"vol-SOL","value":{"count":1,"cursor":0,"lastTs":"1704726013","lastPrice":"1500000","bump":254}}
{"label":"hourly-NVDA","signature":"BECqejQVN3WDxWfdgJihibYRSUu2R9N7zDe6ZzEyTPocKAkMMEeXPXymMMLWfGGmB69Z5xsuByxThuLgqrMukGW"}
{"label":"vol-NVDA","value":{"count":1,"cursor":0,"lastTs":"1704726013","lastPrice":"1000000","bump":254}}
{"label":"gap-nvda","signature":"y81MX1ULEeGgKuhaezp6cJ4pvrzTHNtaV6t441XvKGhyqjP6hRdgbKQ7fUHaQfhBbpSuXkPqMxv4SwzLZZWSbqn"}
{"label":"create-alt","signature":"2BzX3FPHH3uBmsGBmBvfC7hs9GzrKVg85rxQoCvGCNB5t4TtbBaWRmwXveZunwhgtrh2DRd4QEscNWEUs9EN2Ved","alt":"DE2oMBXKGjqrv8a7w9xgSPTtuuh9NvUZxwnbSTUywCXx"}
{"label":"open-sol","signature":"5TvzN6VHPZUsdgWknadDgyejmEkp3UswzrZviGRQNzCYc9jJddLKXgJJQe1b4kBqkkTEvT1vqooENZ7kGM8wkUrb","version":"v0"}
{"label":"position-open","value":{"status":1,"side":0,"bucket":0,"floorBps":1000,"stopBps":3500,"baseLots":"100","notional":"150000000","pOpen":"1501500","premium":"201742","fundingReserve":"61643","marginPosted":"82500000","openTs":"1704726043","expiryTs":"1704812443","nonce":"1"}}
{"label":"close-early","signature":"43hgbNcfGx9Vxw2cjNFjJytdkBvLMGVVMwibbqEVhdHUm54tGeJxcxSLwsaZVC68QTZSFh3dLbWegpvYpNHadNS2","version":"v0"}
{"label":"position-closed","value":{"status":2,"nonce":"1"}}
{"label":"stage-open","signature":"3CZ7mFFJL1qFXgvCLttrxJmWV89Xoao5VP7HQLZ21wxJ4p2yuWzezrpRmvYJK4q31JzPTq38qvhxMw45nnGgiKC8","version":"v0"}
{"label":"execute-fill","signature":"23BJ2dWJwx21sPmPgNmSuYYr9tLwtRE2X5aqb59JGTQZFJjyjLUMfvyfh7g1rST12Mnoc4o5HwgjVZ9cetXgMjxV","version":"v0"}
{"label":"position-staged","value":{"status":1,"baseLots":"50","notional":"75000000","pOpen":"1501510","nonce":"2"}}
{"label":"close-staged","signature":"4LFm8mt6eEy16SKmGtqjphuQSz3jRCyUyY8B4BnVGPhymjfFMshuMVpk2YAF5WMrwNXZY949vmiubtebbbrHnACR","version":"v0"}
{"label":"open-tail","signature":"2bkJW6ToPhsMUmuBmxKGHqoikatjkr6Hi6uZLYMcJQSK7Dq3UyXpbQ99B23Dc8rrg4Xwt3Cg9P5JWQ6teQXYxEfJ","version":"v0"}
{"label":"position-tail-open","value":{"status":1,"pOpen":"1501515","nonce":"3"}}
{"label":"tail-stop","signature":"4kQddo1WwHKxzaM892p2gA7wBDfFU5tqLzc2Fay6DNuf2wzHSLoXrqQNCkuErCfUnC5dbR7NFHVZkaGukeudsfBW","version":"v0"}
{"label":"position-tailed","value":{"status":3,"nonce":"3"}}
{"label":"mark-after-tail","value":{"symbol":"SOL","markTicks":"90000","markSlot":"114"}}
{"label":"restore-sol","signature":"4nXv2S697XZdkaSXGB2biS5Y7r5RFZ6BMFMztscZbwuM9K5YxggUnUC4QBBUY9UCsfRr9sWdVcsirNGAMDDhAvrR","version":"v0"}
{"label":"open-settle","signature":"4uCHWiVvk9WfYZVeNsXA1kYwtRJHHH55qWBm3GhJWPdM2Eu7iJMXoqsnt7mdhJrG9p5D4pVuSgCdTx22ttw7x1qn","version":"v0"}
{"label":"open-keeper","signature":"MaYBdup1XxTvkBdNbvLLXMXuhxhGJ5SNsXaMRx1RfrYinsjB43f2fmoFPZC2FqdbUBhutDChiPyj9QNTMFXmRKN","version":"v0"}
{"label":"position-settle-open","value":{"status":1,"nonce":"4","expiryTs":"1704812446"}}
{"label":"position-keeper-open","value":{"status":1,"bucket":1,"baseLots":"20","notional":"20000000","nonce":"5","expiryTs":"1704812447"}}
fork ready mode=restart slot=117 unix_target=1704816047 unix_observed=1704816052
{"label":"clock-after-warp","value":{"slot":"117","unix":"1704816052"}}
{"label":"settle","signature":"BaofnQQ2MhZu4vhTjgkec5UFdndamuw5srSGGzLgpu25bfDBEgiummw6jv7rfUuwKb7empugCQC262ZvmkJKNkU","version":"v0"}
{"label":"position-settled","value":{"status":2,"nonce":"4"}}
{"label":"keeper-cycle","value":{"unix":"1704816088","slot":"119","hourly":["SOL","NVDA"],"gaps":["NVDA"],"settles":["DA5Tciye3r7bSMRw8YQyYT98UanV6jgKAVrGLF3Ncms7"],"tails":[],"signatures":[{"label":"hourly:SOL","signature":"QFwY4MXfGb5bR4WP3GLfEgPTWyyrFTcLEY7JGXmBJJE7wDzNjU2BKfxQ4abXUDKWrUc7qSeW8ejEqzcuQnzVELF"},{"label":"hourly:NVDA","signature":"2jSauG5WNRb7JdCPwYEyhyeBSDWamuxLaFmcYfffCnRUzEw9K4odT75B4HiQbMCZSB7xqs6od7NK784D9Fgar5uU"},{"label":"gap:NVDA","signature":"2WM5MpUaf7v4b14YkvbUJscvKtisGfPhqruwL9Qnv596uYag9sP69qLFSAKmaGVHHTioG1TAssa4j3ye8UtJLiAJ"},{"label":"settle:NVDA:5","signature":"3F8fYxYDjf3ic6xKmtiXV7bpngXUwQEBwXE7BWYbUBQDsE94xJpZ31CcWCWaxTthQeFR5SSvnda8f9r9fXwmwHQY"}]}}
{"label":"position-keeper","value":{"status":2,"bucket":1,"nonce":"5"}}
{"label":"vault-withdraw","signature":"3JjzBa4eEHroMSaWa6nsrgRuMT9JVreYe9FWURgvJs5LCM11B34cJkWmnQ4G3vDk5WqNJyD3Mu5ya7gWKwKLaAp9"}
{"label":"after-withdraw","value":{"vault":{"totalAssets":"98955885904","lockedLiability":"0","lpSupply":"99000000000","marginPosted":"61090500"}}}
{"label":"done","value":{"settleNonce":"4","keeperNonce":"5","tailNonce":"3"}}
```

Decoded config after initialize: trader `7Gt1kiYGtX67rEYggacb51eMi3Z7N5DzPkMf6CjXHGCJ`, parent `9fLWysjvmujvDUd2XnNmrQURFqLXdToQWYRt3SZc1g2p`, vault assets `100000000000` after the deposit (lp supply matched). SOL child `Bi88TP9KA3Fo6AAT6MKK512AAHTSoN4HQW1VeKKrK2mA`. NVDA child `6jbHVr5krxHdjzx1fJbgPtRsxA6KHai6pzVZYwZDibLt`.

## Known gaps

- No devnet deploy. That is SPEC §9. The Next.js app is Phase C below.
- `initialize` does not read `config/jump-params.json`. The caller supplies the i64 scales.
- When funding owed exceeds the reserve, the second deduction stops at the reserve. The token payout is then short one full funding charge plus the entire reserve, not two full charges.
- The master trader is not onboarded on mainnet. Phoenix support ticket #1892 is that path. This phase does not send a mainnet transaction. On the fork the capability flags are the fixture's bytes.
- The validator could not clone the mainnet PerpAssetMap. The fork trades on the LiteSVM dump. The SDK reader is covered by a read-only `getAccountInfo` test.
- Global config and the log authority are local bytes at the mainnet addresses. They are not a clone of mainnet.
- `marginPosted` stayed at `61090500` after the positions were closed. Hawkeye collateral left on the child is not swept by `vault_withdraw`.

## Phase C

Next.js app in `app/` (App Router, CSS, no Tailwind) plus two review fixes: the SDK retries the mainnet PerpAssetMap read, and `scripts/fork-up.sh` has `stop` and `status`.

### How to run

```
source scripts/env.sh
pnpm install
pnpm --filter app test
pnpm --filter app build
bash scripts/fork-up.sh start
pnpm --filter app start
```

The app listens on http://127.0.0.1:3000. `NODE_OPTIONS=--max-old-space-size=2048` comes from `scripts/env.sh`. Do not run `next build` at the same time as cargo.

`bash scripts/fork-up.sh stop` kills the validator and frees port 8899. `status` prints whether it is up and exits 0 either way. `start` still resets the ledger.

Playwright (Chromium is already under `~/.cache/ms-playwright`; the install skips the browser download):

```
source scripts/env.sh
bash scripts/fork-up.sh start
pnpm --filter app build
pnpm --filter app e2e
```

On NixOS the Playwright config runs `ldd` and, if NSS/NSPR/ATK are missing, prepends the newest matching libraries from `/nix/store`. A normal FHS machine needs nothing extra.

### What the app does

- Trade reads the real mainnet PerpAssetMap (marks for every listed market) and the Phoenix public API (24h change, funding APR, hourly σ) for the selected symbol plus SOL, BTC, ETH, NVDA, TSLA, EURUSD, and GBPUSD. The quote card is `quote()` from the SDK. Submit, deposit, withdraw, onboard, and the fork-dev funding route send transactions only to `http://127.0.0.1:8899`.
- Positions decodes the user's Position accounts. Take profit is `close_early` while PnL − funding is above −F. Settle waits for the fork clock. The tail stop waits until the mark is 35% through that position's fill.
- Vault shows NAV, locked liability, gross one-sided OI against the SPEC §6 caps, a worst-case table, and an APY labelled `[modeled]`.
- Wick replay scans 100 days of real hourly Phoenix marks, keeps drawdowns that trade back to the entry open inside the tenor, and compares a 10× stop filled at the wick low with a Kevlar floor settled at the expiry close. Premium is the SDK pricer.
- Proof lists recent Kevlar transactions on the active network. Mainnet has none.
- How it works states the formulas, what is live versus modeled, and that Phoenix ticket #1892 is still open.
- Network defaults to the local fork when port 8899 answers, otherwise mainnet read-only. Mainnet disables every trade button. The wallet adapter offers Phantom and Solflare. The fork also offers a browser-generated dev key, airdropped and funded with the fixture's test USDC through Ember. "Onboard on fork" is `register_trader` plus `set_trader_capabilities_delegated`, and the page shows the on-chain compliance result.
- Geofence: the banner always names US/UK/CA. Middleware rewrites to `/blocked` when `x-vercel-ip-country`, `cf-ipcountry`, or `x-country-code` is US, GB, UK, or CA. A local request has no country header.

### Decisions

- Custom CSS instead of Tailwind so `next build` stays inside a 2 GB heap. `transpilePackages` is `@kevlar/sdk`. The client imports SDK subpaths (`pricing`, `ids`, `pdas`) and does not import `fork.ts`, which reads the filesystem.
- The server caches the decoded PerpAssetMap for 15 seconds and symbol stats for 60 seconds. A failed refresh keeps the previous map. `fetchPerpAssetMap` tries 4 times, 20 seconds each, backoff 400ms · 3^(n−1), and strips URLs from the error so the RPC key cannot leak. Candle fetches retry the same way with a 25 second abort.
- The quote card uses mainnet realized σ (the launch floor until 24 hourly samples). A second line shows the launch-floor quote. That second number is what the fork program charges, because bootstrap records one hourly mark and the on-chain buffer needs 24.
- The fork fee payer is the fixture payer. The browser key signs as the trader. User transactions are v0, partial-signed, simulated with `sigVerify: false`, and submitted only to 127.0.0.1. An oracle update is in the same transaction as open, close, settle, and tail. The lookup table address and the last oracle timestamp live in gitignored `fixtures/cache/fork/app-state.json`.
- Fork USDC is the fixture collateral mint. Funding mints fake USDC to the user and deposits it through Ember. The vault then pulls canonical USDC. This never runs in mainnet mode.
- Wallet connect on mainnet uses the public `https://api.mainnet-beta.solana.com` endpoint only so an extension can connect. Market data is read on the server. There is no mainnet `sendTransaction` path.
- Wick settlement is the close of the last hourly bar inside the tenor, not the rebound high. Windows that start within six hours of a deeper wick are dropped. The comparison is a long.
- Expiry and the live PnL use the fork clock. Wall-clock `Date.now()` is 2026; the validator session is Monday 2024-01-08 15:00 UTC.
- One open position per market. Phoenix children are `max_positions = 1`.
- 24h, funding, and σ are not fetched for all ~100 markets. The marks are. Unenriched rows show an em dash.

### Test results

`pnpm --filter app build` succeeded (Next.js 15.5.29) under `NODE_OPTIONS=--max-old-space-size=2048`.

`pnpm --filter app e2e` with the fork running: 1 passed, 1.1m. The test uses the fork dev wallet to fund, onboard, deposit 1,000 USDC, open a $50 SOL 24h long, see it on Positions, and close it, then switches to mainnet and checks that markets render and the open button is disabled. Screenshots are in `docs/screenshots/`.

`pnpm -r test`: SDK 7 passed, including the read-only mainnet PerpAssetMap decode in 12.0s. Keeper 3 passed. App wick and PnL tests 10 passed.

`cargo +stable test -p kevlar-math --jobs 2 -- --test-threads=1`: 6 passed.

`cargo +stable test -p kevlar --test suite --jobs 2 -- --test-threads=1` with `PHOENIX_MAINNET_BPF_PROGRAMS=1`: 14 passed, 1 ignored, 27.05s.

A direct server smoke of the same fork path (bootstrap, onboard, Ember fund, vault deposit, open, close) landed before the browser run. Onboard compliance passed with capability flags 62. The open position status was 1 and the close wrote status 2. No mainnet transaction was sent. The validator's mainnet PerpAssetMap clone failed again and the fork kept the local fixture map.

### Known gaps

- The Kevlar master trader is not onboarded on mainnet. Ticket #1892 is still open. Mainnet mode cannot trade.
- The fork trades the LiteSVM fixture map, not a live clone of the mainnet PerpAssetMap. Marks on the trade list are mainnet; the fill uses the fixture mark (SOL $150 in this dump).
- Until 24 hourly marks are recorded, the program charges the launch-floor σ. The card shows both quotes.
- Fork USDC is the fixture mint. It is not mainnet USDC.
- The geofence is a header check plus a banner. It is not a legal control.
- `marginPosted` is still not swept after a close. That was already true in Phase B.
- Phantom and Solflare are wired, and the Playwright run used the fork dev wallet rather than a browser extension.

## Phase D

Every finding in `docs/AUDIT.md` is fixed, with a regression test that names the attack. The app trades the fork at the current Phoenix mark, and the market list shows funding APR and 24h change for every listed market. Final docs are `README.md`, `docs/DESIGN.md`, `docs/DEMO.md`, and `docs/DEPLOYMENTS.md`.

### Audit fixes

- C-1 / H-1. Config `max_slippage_bps` defaults to 100 and cannot exceed 200. User open and close-early reject a requested slippage of 0 or above the cap. Settle and the tail stop ignore the caller's slippage and use the cap, so a crank cannot pick the limit. Collateral, the lock, and the caps are sized at the high side of the band. After a full fill inside the band, floor, premium, reserve, and open interest scale to the actual notional and the excess is refunded. A close does not reprice the floor. Tests: `wide_open_slippage_is_rejected`, `fill_stays_inside_the_mark_band`.
- H-2. `initialize` stores the PerpAssetMap address. Every later read requires that key and an owner of Phoenix Eternal. The fork map is not the mainnet address, so this is config, not a hardcoded pubkey. Test: `fake_perp_asset_map_is_rejected`.
- H-3 / M-5. Hawkeye must be `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj`. `decode_fill` requires the return-data program to be Phoenix or Flight. Flight's fee-override CPI clears that return data, so the builder fee is read from the builder account (u64 at offset 80) and rejected above `max_builder_fee_bps`. Tests: `hawkeye_program_must_be_the_real_one`, plus the fill path. L-2 tests cover the builder.
- H-4. `initialize` requires the upgrade authority on ProgramData, before the other checks. μ ≥ 0, λ ≥ 0, crank bounty ≤ 1_000_000 atoms, slippage and builder fee inside their caps, and the mint is an initialized 6-decimal SPL mint (the fork mint is not mainnet USDC, so the check is the mint layout, not a hardcoded address). Test: `initialize_requires_the_upgrade_authority`.
- M-1. Positive funding is taken from the reserve after the bounty. Only the excess reduces the floor. Negative funding is added once. Test: `funding_reduces_the_payout`.
- M-2. If the user payout exceeds the escrow USDC, the whole excess is added to `margin_posted` so the NAV identity still holds. Test: `settled_profit_keeps_the_nav_identity`.
- M-3. Locked liability and the §6 caps use `(stop − floor) + 500` bps. A 10% floor is still 30%. A 1 bp floor locks just under 40%, and the risk notional is scaled so the dollar tail matches. Test: `tiny_floor_locks_the_wider_tail`.
- M-4. The top-up uses `leverage_for_size` on the four Phoenix tiers for that position's base lots. Size past the last tier is 1×. Test: `margin_uses_the_tier_for_the_size`.
- L-1. A crank bounty of 0 pays 0. Test: `zero_crank_bounty_pays_nothing`.
- L-2. The builder authority must be the one stored on Config, and the registered fee must be within the cap. Tests: `foreign_builder_is_rejected`, `builder_fee_above_the_cap_is_rejected`.
- L-3. `settle_payout` returns an error when the user amount does not fit in a `u64`. The LiteSVM fixture cannot reach that magnitude, so the regression is the math test `settle_payout_rejects_u64_overflow`, not a program invocation.

`every_cap_rejects` sizes the global leg off the high side of the band. BTC's tick is coarse, and the old 30/20/30 split missed the cap or tripped the crypto bucket.

### Fork marks

`scripts/fork-up.sh start` loads Kevlar with `--upgradeable-program` (the fixture payer is the upgrade authority) and then runs `scripts/live-marks.ts`. That reads each market's current mark from the public Phoenix API, cancels the fixture maker ladder, publishes one oracle update per symbol (a combined update exceeds 1232 bytes), reads the ticks Phoenix stored, and sets the spline to those ticks. The spline is the book. Later refreshes resend the same USD. Round-tripping ticks through `usdToTicks` walks the mark up by a fraction of a percent and the 1% band then rejects the fill. The published USD and the measured ticks are gitignored `fixtures/cache/fork/oracle-usd.json`. Oracle timestamps start at `1_900_010_000` because the dump already accepted `1_900_000_001` through `1_900_000_006`. The mainnet PerpAssetMap clone still fails on this machine. The fork keeps the local map and overwrites its marks.

The keeper skips 176-byte accounts whose magic is not a market. The vault is the same size.

### App

The order card stays inside its column. Signatures ellipsize, with copy and an Explorer link (the fork uses `cluster=custom&customUrl=http://127.0.0.1:8899`). Inputs share the dark field style. The market list takes one `marketStatsV2` websocket snapshot for funding APR and 24h change on every symbol, cached for 60 seconds. Per-symbol HTTP views return 429 past a handful of calls, which is why the first board left most rows empty. Positions show the fork clock, time to expiry, and a PnL bar with the floor and the −35% stop.

### How to run

Same as Phase C, plus:

```
source scripts/env.sh
bash scripts/fork-up.sh start
pnpm exec tsx scripts/e2e.ts
```

`start` republishes live marks. Do not run that next to `next build` or cargo.

### Decisions

- Fee cap is the builder-state word at offset 80, not Flight's `fee_bps_override`.
- USDC at initialize is "SPL mint, 6 decimals, initialized", not the mainnet mint address.
- Single funding charge. NAV uses `margin_posted += beyond` when the payout exceeds escrow.
- Liability bps = (stop − floor) + 500. Caps consume `notional * liability_bps / 3000`.
- L-3 is a math-level `Result`. The suite does not try to overflow a `u64` on the fixture.
- Phoenix's on-chain tick conversion is not `usdToTicks`. Publish a USD once, spline to the stored ticks, resend that USD.
- Oracle updates are one market per transaction.
- The market board is one websocket snapshot, not 230 HTTP calls.
- Vault and market accounts share a size. The keeper filters on magic.

### Test results

`pnpm -r test`: SDK 7 passed (including the read-only mainnet PerpAssetMap decode and the Rust grid cross-check). Keeper 4 passed. App 11 passed.

`cargo +stable test -p kevlar-math --jobs 2 -- --test-threads=1`:

```
running 11 tests
test tests::caps_reject_each_limit ... ok
test tests::funding_is_charged_once_from_the_reserve ... ok
test tests::jump_is_monotonic_and_bounded ... ok
test tests::leverage_steps_down_with_size ... ok
test tests::payout_splits_floor_and_tail ... ok
test tests::price_band_rejects_a_dislocated_fill ... ok
test tests::settle_payout_rejects_u64_overflow ... ok
test tests::short_spread_is_finite ... ok
test tests::spec_pricing_vectors_match_to_the_cent ... ok
test tests::tiny_floor_locks_the_wider_tail ... ok
test tests::vol_floor_and_clamp ... ok

test result: ok. 11 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
```

`cargo +stable test -p kevlar --test suite --jobs 2 -- --test-threads=1` with `PHOENIX_MAINNET_BPF_PROGRAMS=1`:

```
test result: ok. 25 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 48.83s
```

The ignored test is `export_fork_fixture`. The 25 include every audit regression named above.

`pnpm --filter app build` succeeded (Next.js 15.5.29).

`bash scripts/fork-up.sh start` then `pnpm exec tsx scripts/e2e.ts` exited 0. The run deposited, opened, closed early, staged and executed, tailed a crash to 60% of the published SOL mark (status 3), restored the mark, warped +25h, settled, ran one keeper cycle (hourly, gap, settle), and withdrew. SOL filled near $60, the live mark, not the $150 fixture. The mainnet PerpAssetMap clone failed again and the fork kept the local map.

`pnpm --filter app e2e` with that fork: 1 passed, 1.6m. Screenshots are in `docs/screenshots/`. No mainnet transaction was sent.

### Known gaps

- Devnet is not deployed. `target/deploy/kevlar.so` is 311,432 bytes. Rent-exempt program data is about 2.17 SOL, and the deploy buffer needs about 4.4 SOL free. The deployer balance is 0.099095453 SOL. The one-line command is in `docs/DEPLOYMENTS.md`.
- Mainnet trading is blocked on Phoenix ticket #1892. No mainnet transaction has been sent.
- The fork's mainnet PerpAssetMap clone fails. Live marks are written onto the fixture map.
- `usdToTicks` does not match Phoenix's stored ticks. Callers must use the measured mark.
- Until 24 hourly marks are recorded, the program charges the launch-floor σ. The card shows both quotes.
- Fork USDC is the fixture mint.
- `marginPosted` is still not swept after a close. The Phase D withdraw left it non-zero.
- The geofence is a header check plus a banner.
- L-3 is covered in `kevlar-math`, not by a LiteSVM invocation.


## Dec 8: devnet deploy

The program is built for SBPF v3 (`--arch v3`) because devnet no longer accepts v0 programs. The LiteSVM suite passed on the v3 build (25 passed, 1 ignored). Deployed to devnet as `y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu`; details in [DEPLOYMENTS.md](DEPLOYMENTS.md).
