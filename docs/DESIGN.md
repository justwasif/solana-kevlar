# Design

Kevlar is a Pinocchio program (`programs/kevlar`) plus the fixed-point library `crates/kevlar-math`. The TypeScript mirror is `packages/sdk/src/pricing.ts`. Both sides are checked against the same vectors. Scale is 1e12. USDC atoms are 1e6. The year is 365 days. The normal CDF is Abramowitz-Stegun 26.2.17.

Program id: `y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu`.

## Math

A long is a perp plus a put spread from `K1 = S · (1 − F)` to `K2 = S · (1 − 0.35)`. A short is the mirror call spread. `F` is the trader's floor in bps of notional. The stop is 3,500 bps.

```
σ_eff     = σ_RV · (1 + 0.10) · (1 + 0.25 · U_liab²)
U_liab    = Σ G_i / (0.75 · V)
G_i       = max(gross long, gross short) on that market, risk-weighted
P_fair    = BS_spread(S, K1, K2, T, σ_RV) + J_fair(T)
P_charged = max( BS_spread(S, K1, K2, T, σ_eff) + 1.20 · J_fair,  P_min )
P_min     = $0.75 / $1k for 24h,  $2.00 / $1k for 7d
```

`J_fair` is a compound-Poisson jump: λ · T times the expected payoff of a jump that is a shifted exponential past −10% and truncated at −35%. Equities add the GapBuffer weekend gap when the tenor crosses a closed session. Until a market has 24 hourly samples, σ_RV is the launch floor on Config (crypto 80%, equity 50%, FX 40% in the tests). Crypto σ is clamped to [25%, 200%], equity to [20%, 150%], FX to [15%, 100%]. Hourly log-returns written into the vol buffer are clamped to ±15%.

Funding reserve = `0.15 · T / year · notional`. Realized funding is one charge: positive funding is taken from the reserve after the crank bounty, and only the excess reduces the floor. Negative funding (the trader receives) is added once. `settle_payout` returns an error if the user amount does not fit in a `u64`. It does not truncate.

```
RealizedPnL = dir · Q · (P_close − P_open)
User        = max(0, F + RealizedPnL − funding_from_floor) + unused reserve
Vault       = P + min(0, F + RealizedPnL − funding_from_floor)
```

The dollar tail locked at open is `(stop − floor) + 500` bps of notional. A 10% floor locks 3,000 bps, which is the spec's 25% to the stop plus 5% of gap-through. A 1 bp floor locks 3,999 bps. Caps use `risk_notional = notional · liability_bps / 3000`, so a 10% floor counts 1:1 against the spec caps and a tiny floor counts more.

| Limit | Cap of vault assets |
|---|---|
| One market | 0.35 V |
| Equity | 0.40 V |
| Crypto | 0.50 V |
| FX | 0.50 V |
| Global | 0.75 V |

There is also `max_position` on Config.

Fills. Config stores `max_slippage_bps`, default 100 when initialize passes 0, and never above 200. A user open or close-early is rejected if the requested slippage is 0 or above that cap. Settle and the tail stop ignore the caller's slippage and use the config cap, so a crank cannot pick a limit. Collect, lock, and the margin post are sized at the high side of the band (`mark · (10000 + bps) / 10000`). After a full fill inside the band, floor, premium, reserve, and open interest are scaled to the actual notional and the difference is refunded. A close does not reprice the floor. It rejects a fill outside the band around the current mark. Margin posted at open is 55% of the worst-side notional. After a close, Hawkeye initial margin is topped up to `initial_margin · leverage / 2`, where `leverage` is the Phoenix tier for that position's base lots (four tiers, integer interpolation, size past the last tier is 1×).

## Accounts

Every Kevlar account starts with a little-endian magic. Vault and market are both 176 bytes, so a `dataSize` scan is not a market list. The keeper checks the magic.

| Account | Seeds | Size | Magic |
|---|---|---|---|
| Config | `["config"]` | 340 | `0x4B564C5F43464731` |
| TailVault | `["tail-vault"]` | 176 | `0x4B564C5F56415554` |
| Market | `["market", asset_id u32 le]` | 176 | `0x4B564C5F4D4B5431` |
| Position | `["pos", user, market, nonce u64 le]` | 168 | `0x4B564C5F504F5331` |
| Pending | `["pending", user, nonce u64 le]` | 232 | `0x4B564C5F50454E44` |
| VolBuffer | `["vol", asset_id u32 le]` | 36 + 168 × 16 | `0x4B564C5F564F4C31` |
| GapBuffer | `["gap", asset_id u32 le]` | 16 + 12 × 24 | `0x4B564C5F47415031` |
| Master trader | `["kevlar-trader"]` | 8 | none |
| LP mint | `["lp-mint"]` | 82 | SPL, 6 decimals, authority = Config |
| Vault token | `["vault-token"]` | 165 | SPL, mint = Config USDC, authority = trader PDA |

Config fields: bumps, next subaccount (starts at 1), staleness seconds, max position, crank bounty, launch σ / λ / μ per bucket, weekend gap, USDC mint, vault, LP mint, trader, parent Phoenix trader, PerpAssetMap address, max slippage bps, max builder fee bps, Flight builder authority. Immutable after initialize.

Vault fields: bumps, USDC mint, vault token, LP mint, total assets, user escrow, locked liability, LP supply, margin posted, and gross risk for crypto, equity, and FX.

Market fields: bucket, subaccount index, base-lot decimals, bump, asset id, 16-byte symbol, orderbook, spline, child trader, tick size, gross long, gross short, max leverage (tier 0, stored for display), risk long, risk short.

Position fields: status (1 open, 2 settled, 3 tailed), side, bucket, bump, floor bps, stop bps (always 3500), owner, market, base lots, notional, `p_open`, cumulative funding at open, premium, funding reserve, margin posted, open ts, expiry ts, nonce. Non-transferable.

VolBuffer: 168 hourly slots, cursor, count, last timestamp, last price. GapBuffer: 12 week pairs of Friday close and first reopen.

## Instructions

Tags are the first byte. Amounts in the open args are base lots, floor bps, tenor (0 = 24h, 1 = 7d), side, slippage bps, nonce, and the GTI/ATB counts that follow the fixed accounts.

### 0 `initialize`

Signer must be the upgrade authority on the program's ProgramData account. Then the args are checked: max position non-zero, launch σ positive, λ and μ and the weekend gap non-negative, crank bounty ≤ 1,000,000 atoms (0 means 0), staleness ≤ the hard max, slippage in (0, 200], builder fee in (0, the hard max]. The USDC account must be an initialized SPL mint with 6 decimals, owned by the token program. The map must be owned by Phoenix Eternal. Its address is stored on Config and checked on every later read.

Accounts, in order: payer (signer), config, vault, vault token, LP mint, USDC mint, system program, token program, trader PDA, program, program data, PerpAssetMap, builder authority.

### 1 `init_market`

Permissionless for a symbol that `PerpAssetMap` lists and whose bucket is allowed. Creates Market, VolBuffer, and GapBuffer, and a Phoenix child subaccount at `config.next_subaccount` (then increments it). The map key must equal Config and the owner must be Phoenix Eternal.

Accounts: payer (signer), config, market, vol, gap, system, Phoenix, log, global, trader, parent trader, child, map, then `gti_count` global trader index accounts.

### 2 `vault_deposit` / 3 `vault_withdraw`

Mints or burns LP shares at NAV (`total_assets` against `lp_supply`; the first deposit is 1:1). A withdraw cannot leave `total_assets` below `locked_liability`. Shares, not atoms, are the amount.

Accounts: user (signer), config, vault, vault token, user USDC, LP mint, user LP account, USDC mint, token program, trader PDA.

### 4 `record_hourly_mark`

Permissionless. Reads the authenticated map mark. Requires `now − last_ts ≥ 3300`. Equity prints outside Monday–Friday 14:30–21:00 UTC return without writing. Log-return clamped to ±15%.

Accounts: payer, config, market, vol, map.

### 5 `record_gap`

Permissionless. Writes the Friday close and the first active reopen into the equity GapBuffer.

Accounts: payer, config, market, gap, map.

### 6 `open_protected_perp`

User signs. Compliance: the user trader PDA matches Phoenix's trader key for `(signer, 0, 0)`, the owner is Phoenix Eternal, `TraderHeader.authority == signer`, and the capability flags include Phoenix's required set. The mark slot must be newer than `staleness_secs` (400 ms slot assumption). Premium and the risk caps are computed on chain. The user pays floor + premium + funding reserve, sized at the high side of the slippage band, into escrow. Margin (55% of that notional) is deposited to the child. The order is a Flight-routed IOC. `p_open` comes from the matching-engine return data, which must be owned by Phoenix or Flight and belong to that CPI. A partial fill or a price outside the band is rejected. Floor, premium, reserve, and open interest are then scaled to the fill and the excess is refunded.

Fixed accounts, then GTI, then ATB:

0 user (signer), 1 user trader, 2 config, 3 market, 4 vol, 5 gap, 6 vault, 7 vault token, 8 user USDC, 9 USDC mint, 10 position, 11 system program, 12 token program, 13 Phoenix, 14 Hawkeye, 15 log, 16 global, 17 trader, 18 child, 19 map, 20 orderbook, 21 spline, 22 global vault, 23 Flight, 24 builder authority, 25 builder trader, 26 Flight global, 27 Flight builder.

Hawkeye must be `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj`. The builder authority must be the one stored on Config, and the Flight builder account's fee (u64 at offset 80) must be ≤ `max_builder_fee_bps`. The fee is not passed as a Flight override: that path clears the matching-engine return data.

### 7 `close_early`

User signs. Allowed only while PnL − funding is strictly above −F, checked again on the fill. Offseting IOC, not reduce-only, because the child is netted. The fill must sit inside the mark band. The vault keeps the premium. Status becomes settled (2).

### 8 `settle_position`

Permissionless once `now ≥ expiry`. Same close accounts. Slippage is the config cap, not the caller's argument. Status 2.

### 9 `trigger_tail_stop`

Permissionless when the mark has traded through −35% from that position's own `p_open`. Same close path. The crank bounty is `min(config.crank_bounty, reserve)` and is paid from the reserve to the bounty token account. A configured bounty of 0 pays nothing. Status 3.

Close-family accounts: 0 signer, 1 config, 2 market, 3 vault, 4 vault token, 5 position, 6 user USDC, 7 bounty token account, 8 USDC mint, 9 token program, then Phoenix through Flight builder as in the open tail (global vault, then the withdraw queue, then Flight), then GTI, then ATB.

### 10 `stage_open`

Same pricing, escrow, and cap checks as open, without the order. Writes a Pending that lives 30 slots and reserves open interest.

Accounts: user (signer), user trader, config, market, vol, gap, vault, vault token, user USDC, USDC mint, pending, system program, token program, map.

### 11 `execute_fill`

Places the IOC for a live pending and writes the Position. Same band and return-data rules as open.

Fixed accounts (26), then GTI, then ATB: 0 payer, 1 config, 2 market, 3 vault, 4 vault token, 5 pending, 6 position, 7 user USDC, 8 token program, 9 USDC mint, 10 Phoenix, 11 Hawkeye, 12 log, 13 global, 14 trader, 15 child, 16 map, 17 orderbook, 18 spline, 19 global vault, 20 Flight, 21 builder authority, 22 builder trader, 23 Flight global, 24 Flight builder, 25 system program.

### 12 `refund_pending`

Anyone, after the pending has expired. Returns escrow and releases the reserved open interest.

Accounts: cranker, pending, vault, vault token, user USDC, USDC mint, config, market, token program, trader.

## Off chain

`packages/sdk` builds those instructions, decodes the accounts, reads `PerpAssetMap` (48-byte header, 1584-byte entries), and quotes. `keeper/` scans program accounts, records hourly marks and gaps, and sends settle and tail. On the fork, settle and tail are bundled with an oracle republish so Hawkeye still sees a fresh mark. `app/` is the Next.js UI. `scripts/fork-up.sh` boots `solana-test-validator` from the LiteSVM dump and `scripts/live-marks.ts` moves each market to the current Phoenix mark.
