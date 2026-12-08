# Kevlar: build spec

> **Kevlar: the stop-loss that can't be wicked out.** Capped-loss perps on Phoenix: a hard max loss, and wick-proof inside a 35% move.

This is the source of truth for the build. The design was refined over three review rounds. Every formula and number below has been checked; don't "simplify" any of it away. The goal is a **complete, end-to-end, working product**, not a mock.

---

## 0. Hard rules for the builder

1. **Network:**
   - **No mainnet transactions, ever.** Never send a transaction to mainnet.
   - Mainnet RPC is **read-only**: account reads, Phoenix public API, price history.
   - Phoenix perps exist **only on mainnet**, so on-chain Phoenix integration is proven on a **local mainnet fork**:
     - **LiteSVM** with Phoenix's real mainnet BPF programs, via the crate `phoenix-rise-litesvm-test` and `PHOENIX_MAINNET_BPF_PROGRAMS=1`.
     - A **local validator fork** for the app demo (see §8).
   - Devnet is allowed for deploying the Kevlar program on its own, but there is no Phoenix on devnet.
2. **Secrets:**
   - Keys are in `.env.local` (`HELIUS_API_KEY`, `RPC_URL_MAINNET`, `RPC_URL_DEVNET`) and `keys/deployer.json`.
   - Never print, log or commit them. `.env*` and `keys/` are gitignored. Run `git diff --cached` and check for secrets before every commit.
3. **Memory and CPU:** this laptop has 15 GB of RAM, and the owner is using it at the same time.
   - Always `source scripts/env.sh` first. It sets the toolchain PATH, `CARGO_BUILD_JOBS=3` and the Node heap cap.
   - Run **one** heavy build at a time: never two cargo builds in parallel, and never cargo plus `next build` together.
   - Don't run `cargo test --workspace` across everything at once if it means a big parallel build. Build the program first, then the tests.
   - A watchdog kills the largest build process if free RAM drops below 1.5 GB. If a build is killed, retry it with `CARGO_BUILD_JOBS=2`.
4. **Git style (mandatory):**
   - **One commit per file**, using conventional commit messages, e.g. `feat(program): add open_protected_perp`.
   - **No `Co-Authored-By` lines and no AI attribution** of any kind in commits, code comments or docs.
   - Commit on `main`, and push regularly with `git push origin main`.
   - Never commit `target/`, `node_modules/`, `.env*`, `keys/` or fixture caches.
5. **No fake data in the product:**
   - Prices, funding and volatility come from real Phoenix mainnet data: the `PerpAssetMap` account and the public API at `https://perp-api.phoenix.trade`.
   - Test fixtures are allowed in tests. The UI must show real data, or local-fork data, clearly labelled.
6. **Honesty:** the README needs a "What's real / what's simulated" section, and every claim in the docs must be true.
7. **Don't stop early.** Every phase must end with its builds and tests passing. If something is impossible, document exactly why in `docs/PROGRESS.md` and implement the closest real alternative.

---

## 1. Toolchain and references

- **Installed tools:**
  - Agave 4.0.3 (`cargo-build-sbf` with platform-tools)
  - solana-cli 4.0.3
  - anchor 1.2.2 (optional)
  - Node 24 and pnpm
  - Rust toolchain pinned in `rust-toolchain.toml` (1.89.0)
- **Phoenix Rise SDK:** `github.com/Ellipsis-Labs/rise-public`. Crates are on crates.io at **0.19.0**: `phoenix-rise` (feature `cpi`), `phoenix-rise-core`, `phoenix-rise-litesvm-test`.
- **Study these example programs and copy their patterns.** They are Pinocchio CPI programs tested on LiteSVM against real Phoenix binaries:
  - `programs/example-program`: deposits/withdrawals, market orders with return data, limit orders, **stop losses**, Hawkeye margin reads, **isolated subaccount collateral flows** (`register_subaccount_sync_transfer_and_market_order.rs`, `close_subaccount_position_and_sweep.rs`, `tests/subaccounts.rs`), and escrow claims through a delegated PDA position authority.
  - `programs/close-position-and-withdraw`: a market order routed **through Flight** (5 Flight builder accounts), Hawkeye margin return data, and withdrawal.
  - `programs/trader-onboarder`: a program PDA that holds Phoenix trader-onboarding delegation (a `PermissionAccount` granted by Phoenix's risk authority), and capability flags.
  - `rust/accounts/src/trader/capabilities.rs`: `REQUIRED_TRADER_CAPABILITIES = CAN_PLACE_MARKET | CAN_DEPOSIT | CAN_WITHDRAW`, plus `CAN_RISK_INCREASE`.
  - `rust/ix/src/delegate_trader.rs`: delegation can be **revoked by the trader wallet**. That's why Kevlar uses its own program-owned trader (Mode A).
- **Recommended program framework: Pinocchio 0.9.x,** to match the Rise CPI contexts. Anchor is acceptable only if Rise CPI works cleanly with it. Choose whichever compiles against `phoenix-rise` with the `cpi` feature.
- **Mainnet constants:**
  - Phoenix `PerpAssetMap` account: `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC`. Each market entry holds the mark price, tick size, base-lot decimals, and the **cumulative funding accumulator at entry offset +1328**. Prefer the typed `phoenix_rise::accounts::PerpAssetMap` view over raw offsets. A working TypeScript reader exists in `~/solana-catalyst/packages/sdk`; you may port it.
  - Funding updates hourly, and all 115 markets land within about 96 seconds of the hour.
  - Flight builder program: `F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W`.

---

## 2. Product

- **Trader:** picks a market (SOL, BTC, ETH, NVDA, TSLA and so on), a direction, a notional, a tenor (24h or 7d) and a **max-loss floor F** (default 10% of notional).
  - The trader pays **F + premium P + a refundable funding reserve**, and gets 1:1 linear perp exposure.
  - **American take-profit:** the trader can close any time while PnL > −F.
  - **European floor:** if PnL ≤ −F, the position isn't closed at that tick. It settles at expiry, or when the −35% vault stop fires. So a wick inside a 35% move can't stop the trader out, and the loss is still capped at F + P.
- **TailVault LP:** deposits USDC and receives composable SPL LP shares. LPs earn premiums and absorb losses between −F and −35%, plus gap-through.
- **Settlement is permissionless,** with no admin keys and no external oracles. Pricing inputs are computed **on-chain** from Phoenix's own `PerpAssetMap`.

---

## 3. Account model (Mode A, per-market isolated subaccounts)

- **One master Phoenix trader** owned by a Kevlar program PDA (`["kevlar-trader"]`).
  - On mainnet it would need Phoenix onboarding. In tests or forks, onboard it through the LiteSVM fixture, or set the capability flags directly in the fork.
- **One isolated Phoenix subaccount per listed market** under that master trader, created via CPI as in the subaccount examples.
  - This stops contagion: an NVDA gap can never touch SOL positions.
  - Longs and shorts in the same market net their margin inside that market's subaccount.
- **Kevlar accounts (PDAs):**
  - `Config`: the USDC mint, the parameter set from §5, the caps from §6, and the program bump. Immutable after init, with **no admin authority** once initialized; a one-time `initialize`.
  - `MarketState` (per market): market id or symbol, the Phoenix market accounts, the subaccount index, the bucket (crypto / equity / fx), gross long OI, gross short OI, and a pointer to the VolBuffer and GapBuffer.
  - `TailVault`: a USDC token account, the LP share mint (SPL), total assets, locked liability, and total gross one-sided OI.
  - `Position` (`["pos", user, market, nonce]`, **non-transferable**). Fields:
    - owner, direction, quantity, notional
    - `p_open_fill` (from the CPI return data)
    - `cum_funding_open`, `floor_bps` (F), `stop_bps` (35%), `premium`, `funding_reserve`
    - `open_ts`, `expiry_ts`, `status`
  - `VolBuffer` (per market): 168 hourly slots holding active-session marks only, plus `last_ts`.
  - `GapBuffer` (per equity market): a rolling 12 weeks of (Friday close, first active reopen) mark pairs.
- **Compliance gate in `open_protected_perp`:** the user's own Phoenix trader PDA is passed read-only, and the instruction checks:
  1. It equals the PDA derived with Phoenix's official `TraderKey` helper for `(signer, pda_index 0, subaccount 0)`.
  2. Its owner is the Phoenix Eternal program.
  3. `TraderHeader.authority == signer`.
  4. `(capabilities & REQUIRED_TRADER_CAPABILITIES) == REQUIRED_TRADER_CAPABILITIES`.

  Otherwise the instruction rejects. The frontend also blocks US, UK and CA (best effort).

---

## 4. Instructions

| Instruction | What it does |
|---|---|
| `initialize` | One-time setup: Config, TailVault and the LP mint. After this, no admin. |
| `init_market` | Permissionless, but only for markets present in `PerpAssetMap` with an allowed bucket. Creates MarketState and the market's isolated Phoenix subaccount via CPI. |
| `vault_deposit` / `vault_withdraw` | Mints or burns LP shares at NAV. A withdrawal can't drop assets below locked liability. |
| `record_hourly_mark` | Permissionless. Reads the `PerpAssetMap` mark, writes a VolBuffer slot. Enforces `now − last_ts ≥ 3300s`, skips closed-session equity prints, and clamps hourly log-returns to ±15%. |
| `record_gap` | Permissionless. Records Friday close and first-reopen marks into the GapBuffer. |
| `open_protected_perp` | Runs the compliance gate, then checks staleness (rejects if the mark is older than the market threshold, e.g. 60s in an active session). Computes the premium **on-chain** (§5) and checks caps (§6). Moves F + P + funding reserve from the user. Deposits margin into the market subaccount. CPIs a **Flight-routed IOC market order** (slippage-bounded). Records `p_open_fill` from the return data, snapshots `cum_funding_open` and creates the Position. |
| `close_early` | Only when PnL − funding > −F. A **normal IOC order** in the offsetting direction (**not reduce-only**, because the subaccount is netted), Flight-routed. Settles. The vault keeps P. |
| `settle_position` | Permissionless, once `now ≥ expiry`. Closes with an offsetting IOC order and pays out (formulas below). |
| `trigger_tail_stop` | Permissionless, when the mark breaches −35% from that position's own `p_open_fill`. Closes and settles, and pays a small crank bounty from the funding reserve. |

- **PnL:** `RealizedPnL = dir · Q · (P_close_fill − P_open_fill)`. `FundingPaid` = the funding delta from `PerpAssetMap` (`cum_funding_close − cum_funding_open`) × position size.
- **Payout:**
  - User receives: `max(0, F + RealizedPnL − FundingPaid) + unused funding reserve`.
  - Vault receives: `P + min(0, F + RealizedPnL − FundingPaid)`. A negative result means the vault pays the loss beyond F.
  - Slippage above −F falls on the trader. Slippage or gap below −F falls on the vault.
- **Margin:** after any close, check margin with Hawkeye (the `ViewMargin` return data). If removing a netting leg raises the net exposure, top up the subaccount from the TailVault in the same instruction, keeping effective leverage at 2× or less.
- **Size:** use versioned v0 transactions with an Address Lookup Table. If the account list doesn't fit, use a 2-transaction fallback: `stage_open` (a `PendingOpen` that lives 30 slots), then `execute_fill`, with `refund_pending` callable by anyone after expiry.

---

## 5. Pricing (implement identically in Rust on-chain and in TypeScript, with cross-check tests)

The trader holds a perp plus a **put spread** [K1 = S0·(1−F), K2 = S0·(1−0.35)]; for shorts, it's the mirror-image call spread.

```
σ_eff     = σ_RV · (1 + α_tail) · (1 + β_util · U_liab²)        α_tail = 0.10, β_util = 0.25
U_liab    = Σ_all G_i / (0.75 · V)            (G_i = max(gross long OI, gross short OI) per market)
P_fair    = BS_PutSpread(S0, K1, K2, T, σ_RV) + J_fair(T)
P_charged = max( BS_PutSpread(S0, K1, K2, T, σ_eff) + 1.20 · J_fair(T),  P_min )
P_min     = $0.75 per $1k notional (24h), $2.00 per $1k notional (7d)
J_fair    = compound-Poisson jump term: λ_j·T · E[min(max(K1 − S_jump, 0), K1 − K2)],
            jump size shifted-exponential beyond −10%, truncated at −35%; plus, for equities,
            a weekend/earnings gap add-on whenever [t0, T] spans a closed session (from GapBuffer).
```

- **σ_RV:** annualized realized volatility from VolBuffer hourly log-returns.
  - It needs at least 24 valid samples. Until then, use the launch floor.
  - Clamp it to [25%, 200%] for crypto and [20%, 150%] for equities.
- **Jump priors** are **[assumed]** until calibrated: λ_SOL = 8/yr with μ_excess = $45; λ_NVDA = 3/yr with μ = $35, plus a $1.20 fair weekend gap per $1k.
  - Write `scripts/calibrate` to fit λ and μ from 90 days of Phoenix hourly candles (`perp-api.phoenix.trade`) and equity Friday-to-reopen gaps. Store the results in `config/jump-params.json` and use them in Config at initialize.
  - **Calibration must run and produce real numbers.**
- **On-chain BS:** fixed-point math (e.g. i128 with 1e12 scaling, or `u64` 1e6). The normal CDF can use a high-accuracy rational approximation (Abramowitz-Stegun 26.2.17 or better). On-chain and TypeScript prices must match within 0.5%.
- **Required test vectors.** Pure BS and σ_eff must reproduce these to the cent ($1,000 notional, F = 10%, stop 35%, U_liab = 50%). The jump terms (0.99, 6.90, 0.29, 3.21) are **given inputs** to the vector test, not outputs: feed J_fair in directly, then check Charged and Edge. Separately test your J_fair implementation for sanity (monotonic in λ and T, bounded by λT·(K1−K2)).

  | Case | σ_eff | Fair (BS + jump) | Charged | Edge |
  |---|---|---|---|---|
  | SOL 24h (σ_RV 80%) | 0.935 | 1.07 (0.08 + 0.99) | 1.45 | 0.38 |
  | SOL 7d | 0.935 | 16.49 (9.59 + 6.90) | 22.66 | 6.17 |
  | NVDA 24h (σ_RV 50%) | 0.584 | 0.29 (0.00 + 0.29) | 0.75 (min fee) | 0.46 |
  | NVDA 7d with weekend | 0.584 | 5.04 (1.83 + 3.21) | 7.33 | 2.29 |

- **Funding:** the trader pays or receives realized Phoenix funding. The upfront funding reserve is 15% APR × T × notional, and the unused part is refunded.

---

## 6. Vault risk caps (on gross one-sided OI; netting saves Phoenix margin only, never vault risk)

`G_i = max(GrossLongOI_i, GrossShortOI_i)`. The vault's worst-case liability is 0.30 per $1 of losing-side gross OI: 0.25 down to the −35% stop, plus 0.05 of gap-through to −40%.

| Limit | Cap | Worst case (0.30 × G) |
|---|---|---|
| Single market | G_i ≤ 0.35 V | −10.5% of V |
| Equity bucket (NVDA, TSLA, ANT…) | Σ G ≤ 0.40 V | −12.0% |
| Crypto bucket (SOL, BTC, ETH…) | Σ G ≤ 0.50 V | −15.0% |
| FX bucket | Σ G ≤ 0.50 V | −15.0% |
| Global | Σ all G ≤ 0.75 V | −22.5% |

There's also a max position notional. LP APY is shown as **[modeled]**: `APY = (1 + WeeklyEdge/V)^52 − 1`. That gives about 9.4% with one-sided flow and about 14.8% with 65/35 flow at U_liab = 50%. The app computes it live from real OI.

---

## 7. Off-chain components

- **`packages/sdk` (TypeScript):**
  - instruction builders and account decoders
  - a `PerpAssetMap` reader (mainnet, read-only)
  - pricing that mirrors the Rust code exactly
  - ALT management
- **`keeper/`, a permissionless cranker,** in one process with low memory use:
  - `record_hourly_mark` every hour
  - `record_gap`
  - `settle_position` at expiry
  - `trigger_tail_stop` when breached
  - It works against the local fork, or against any cluster that has Phoenix.
- **`app/` (Next.js):**
  - **Trade:**
    - market picker with live mainnet mark price, funding and σ_RV
    - a pricing card: floor, premium broken into BS and jump parts, funding reserve, max loss
    - "wick-proof inside 35%"
    - Solflare and Phantom wallet adapter
  - **Positions:** live PnL, take profit, and settle.
  - **Vault:** deposit and withdraw, NAV, OI by bucket against caps, modeled APY, worst case.
  - **Proof:** each position shows its transaction signatures and fills.
  - **Wick replay:** using real Phoenix price history, the hero demo compares "10× + −10% stop-loss" (gets wicked out, misses the rebound) with "Kevlar 10× floor" (survives and settles at expiry). Pick real historical wicks from the Phoenix candles.
  - A network switch: **Local fork** (full trading) or **Mainnet read-only** (live data; trading disabled, with an explanation that it awaits Phoenix onboarding).

---

## 8. End-to-end proof (required)

1. **LiteSVM integration tests** in `programs/kevlar/tests/`, using `phoenix-rise-litesvm-test` with the real Phoenix mainnet BPFs (`PHOENIX_MAINNET_BPF_PROGRAMS=1`). They must cover:
   - full open → close-early
   - open → wick (move the market) → **not** stopped → recovery → settle at expiry with profit
   - open → crash past −35% → `trigger_tail_stop`, with the vault paying beyond F
   - long and short netting in one subaccount, plus a close that isn't reduce-only
   - every cap rejection
   - compliance gate rejections: wrong owner, wrong authority, missing capabilities, someone else's trader
   - staleness rejection
   - funding accounting
   - the VolBuffer rate limit and clamp
   - vault deposit and withdraw NAV, and the locked-liability guard
   - the pricing test vectors
2. **A local validator fork for the app:** `scripts/fork-up.sh` starts `solana-test-validator`, or surfpool if you install it:
   - with Kevlar deployed
   - with the Phoenix programs and the needed accounts cloned from mainnet (read-only RPC)
   - with the Kevlar master trader's capability flags set in the fork, if onboarding can't be done
   - with a test USDC mint and a funded test wallet

   Then `scripts/e2e.ts` runs a real flow end to end against the fork through the SDK: deposit to the vault, open, close, settle and tail stop, printing the signatures.
3. **Devnet:** deploy the Kevlar program if the deployer balance allows. Check with `solana balance` against `keys/deployer.json`. Record the result honestly in `docs/DEPLOYMENTS.md`.

---

## 9. Docs

- `README.md`:
  - pitch, how it works, architecture diagram (mermaid)
  - how to run: the fork, tests, keeper, app
  - "What's real / what's simulated"
  - pricing table, risk caps
  - the Phoenix onboarding status: support ticket #1892 is open, and mainnet needs the master PDA onboarded
- `docs/PROGRESS.md`: kept up to date per phase.
- `docs/DESIGN.md`: the math and the instruction specs.
- `docs/DEMO.md`: a 3-minute demo script.
