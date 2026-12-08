# Kevlar program audit

Read-only review of `programs/kevlar/src/*.rs` and `crates/kevlar-math` against `SPEC.md`. No program source was modified. Findings below were checked against the current tree; each one has a file:line anchor and a concrete way to exercise it.

Severity is impact on vault solvency, user funds, liveness, or the compliance gate, assuming a deployed program whose Phoenix child can trade.

## Critical

### C-1. Floor, premium, caps, and the lock use the mark; the strike is the fill. Open slippage is caller-sized up to 7.55×.

`underwrite` sets notional, premium, floor, funding reserve, margin, and cap usage from the mark (`programs/kevlar/src/ix.rs:1055-1105`). The position’s strike is the IOC fill (`p_open = fill.qpl` at `ix.rs:488` and `ix.rs:641`). The tail stop is 35% from that fill, not from the mark (`ix.rs:1494-1501`).

The caller supplies `slippage_bps: u16` (`programs/kevlar/src/params.rs:38`). `limit_ticks` caps the ask side at 9,999 bps and does not cap the bid side (`programs/kevlar/src/phoenix.rs:423-431`):

- Long (bid): worst price is `mark * (10_000 + slippage_bps) / 10_000`, so 65,535 bps is 7.5535× the mark.
- Short (ask): worst price is `mark * (10_000 - min(slippage, 9999)) / 10_000`, so 1 bp of the mark.

`flight_ioc` sets `min_quote_lots_to_fill(0)` (`phoenix.rs:315`). `require_full_fill` only checks that the fill’s quote-per-lot is on the correct side of that caller limit (`ix.rs:1504-1518`). Nothing requires the fill to sit near the mark that was just used for F, P, the 30% lock, and the §6 caps.

`close_early` refuses a fill at or below −F (`ix.rs:749-751`). `settle_position` and `trigger_tail_stop` do not. The tail instruction is permissionless (`ix.rs:730-735`).

**Exploit.** Attacker is the best offer on a thin book (or has just lifted every better offer) for the size they are about to open.

1. Mark is 100 quote lots per base lot. Attacker rests an ask at 160 on their own Phoenix trader.
2. They call `open_protected_perp` as a long, `floor_bps = 1000`, `slippage_bps = 6000`. Notional, premium, floor, and `locked_liability` are computed on 100. `tail_liability_micro` locks 30 (`crates/kevlar-math/src/lib.rs:131-136`). The IOC buys the attacker’s ask. `require_full_fill` passes because 160 ≤ 160.
3. `p_open = 160`. Current mark 100 satisfies `100 * 10_000 <= 160 * 6_500`, so `tail_hit` is true.
4. Attacker calls `trigger_tail_stop` with a 1 bp slippage. The offsetting sell fills near 100. `realized_pnl` = `1 * (100 - 160) = -60`. Floor is 10. `settle_payout` pays the user 0 and sets `vault_pnl = -50` (`kevlar-math/src/lib.rs:461-481`).
5. The attacker’s short, opened by selling at 160, is worth about +60 against a cover near 100. They paid F + P on a notional of 100 (P is a few quote lots at the clamped vol). Net of premium they keep on the order of 50 quote lots per base lot, against a lock of 30 and a cap that counted only the mark notional.

The short mirror is worse: an ask limit can be ~0.01% of the mark, and any fill at or below `mark / 1.35` trips the tail immediately. A fill at half the mark makes the vault pay about 40% of mark notional (loss 50, minus F of 10) into a 30% lock.

On a tight external book the IOC takes the external quotes first, so this is not free against deep liquidity. It is free on any market where the attacker’s quote is the fill for the whole size, which is the book Kevlar will actually be offering protection on while it is small. Caps and the withdraw guard do not stop it: both key off mark notional (`ix.rs:1056-1071`, `ix.rs:1194-1198`).

## High

### H-1. Permissionless settle and tail let the caller pick a limit that can be ~0, and the fill price is not checked.

`settle_position` and `trigger_tail_stop` share `close`. Any signer may call settle once `now >= expiry`, and any signer may call tail once the mark has breached that position’s stop (`ix.rs:698-735`). The signer does not have to be the position owner. Close slippage comes from the caller (`ix.rs:737-738`).

`require_full_fill_close` checks base-lot size only (`ix.rs:1521-1526`). There is no comparison to the mark, to −F, or to the 35% stop. Spec §4 says slippage or a gap below −F is the vault’s loss, and §6 sizes the vault for 0.30 per dollar of one-sided OI (25 points down to the stop, plus 5 of gap-through). A caller-chosen limit of 1 bp of mark can realize a loss near 100% of notional.

The user’s USDC account must be owned by `position.owner` (`ix.rs:767-768`), so the cranker cannot redirect the user’s refund. They do not need to. The vault leg of `settle_payout` pays `min(0, F + PnL − funding)` out of vault assets (`ix.rs:795-798`).

**Exploit.** Victim is long, expiry has passed, and the inside bid is the attacker’s (thin book, or the attacker has sold into every better bid in the same bundle).

1. Attacker calls `settle_position` with `slippage_bps = 9999`. Closing a long is an ask, so the limit is `mark / 10_000`.
2. The IOC sells the child subaccount’s inventory to the attacker at that bid. `p_close ≈ 0.01%` of mark. PnL ≈ −notional.
3. User receives `max(0, F − notional) + leftover reserve ≈ leftover reserve`. Vault `total_assets` falls by about `notional − F`.
4. The 30% lock and the §6 caps assumed the worst fill was around −40% from entry. This fill is not bounded by the stop at all. The same pattern works on `trigger_tail_stop` after a real −35% print: the trigger uses the mark, the fill can be far past it, and the vault pays the difference.

`close_early` is not in this bug. It re-checks `above_floor` on the fill and reverts the whole transaction, including the IOC (`ix.rs:749-751`).

### H-2. `PerpAssetMap` is never authenticated. Vol, gap, mark, funding, and market identity are taken from caller bytes.

`read_market_mark` borrows whatever account it is given and scans it for `asset_id` (`ix.rs:1697-1701`, `programs/kevlar/src/market_view.rs:81-104`). `find_symbol` does the same (`market_view.rs:44-78`). No instruction checks the map’s address against `2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC`, its owner against the Phoenix program, or its discriminant.

Phoenix may reject a fake map later in an order CPI. These paths never ask Phoenix:

**Vol, directly exploitable.** `record_hourly` (`ix.rs:356-393`) is permissionless. The first stored price is unclamped (`ix.rs:375-378`). Later prices only have to stay within ±15% of the previous stored price (`kevlar-math/src/lib.rs:409-423`), and writes are one per 3,300 seconds (`ix.rs:368-369`). An attacker submits a constant price every hour for 24 samples. `VolAcc` sees zero log-returns, `clamp_vol` lifts that to the 25% crypto floor (`kevlar-math/src/lib.rs:400-406`), and `sigma_of` uses it (`ix.rs:1122-1149`). The honest keeper’s hourly write lands second and gets `RateLimited`, so real marks never enter the buffer. Every later `open_protected_perp` still reads the live mark for notional if the caller passes the real map, but the premium is computed at the 25% floor instead of realized vol. Spec §5’s SOL 24h case is 80% vol, charged $1.45 per $1k; at the floor the Black-Scholes term collapses toward `P_min` ($0.75). The attacker buys the cheap wing, and the vault is short the move it thought it had priced.

**Weekend gap, directly exploitable.** `record_gap` (`ix.rs:396-428`) will store any price the supplied map reports, as long as the clock says Friday ≥ 21:00 UTC or an equity session with a slot awaiting reopen. `observed_gap` turns a Friday/reopen pair of equal prices into `Some(0)` (`ix.rs:1152-1172`). `underwrite` prefers that over the configured prior (`ix.rs:1080-1084`), so the equity weekend add-on is zero for every tenor that spans a closed session. A pair with `friday = 1` and a huge reopen makes `(sum / n) as i64` wrap; a negative result is then ignored because `jump_fair_micro` only adds the weekend term when it is positive (`kevlar-math/src/lib.rs:199-200`). Either way the prior is replaced.

**Market identity, permanent.** `init_market` is permissionless and first-writer-wins (`ix.rs:199-275`). The stored orderbook, spline, tick size, decimals, asset id, and max leverage are whatever `find_symbol` parsed. There is no second init. A fake map whose symbol is `SOL`, whose orderbook pubkey is the real SOL book (so later Phoenix orders match), and whose `tick_size` is not the real one, freezes that tick into `Market` (`ix.rs:257-271`). Notional is `base_lots * mark_ticks * stored_tick_size` (`ix.rs:1055-1056`, `ix.rs:1704-1707`). Bucket selection uses the symbol string (`kevlar-math/src/lib.rs:533-555`), so the same SOL book can be registered under an FX symbol and counted against the FX cap until the global cap. `open` / `close` / `tail` also take funding and the stop decision from this same unchecked account (`ix.rs:712-735`, `ix.rs:1050-1051`). If a later Phoenix CPI rejects a non-canonical map, that particular transaction aborts; the vol buffer, the gap buffer, and the already-written `Market` account do not roll back.

### H-3. Hawkeye is an unchecked program. A wrapper can feed Kevlar a real Hawkeye view of the wrong trader.

`top_up_after_open`, `top_up_exec`, and `rebalance_after_close` call `phoenix::view_margin` with `accounts[hawkeye]` (`ix.rs:1374-1375`, `ix.rs:1391`, `ix.rs:1412-1419`). `check_trade_accounts`, `check_exec_accounts`, and `check_close_accounts` never compare that account to `HAWKEYE_PROGRAM_ID` (`ix.rs:1529-1590`).

`view_margin` invokes that account with no PDA signer (`programs/kevlar/src/phoenix.rs:234-259`). The SDK’s `decode_margin_return` then accepts the bytes if `return_data.program_id()` is the real Hawkeye program. A wrapper the attacker deployed satisfies that by CPI’ing to the real Hawkeye against an attacker-chosen trader and returning without calling `sol_set_return_data` itself. Kevlar treats the result as the child subaccount’s margin.

`margin_top_up` returns 0 when `initial_margin == 0` (`kevlar-math/src/lib.rs:729-731`). A view of an empty trader therefore skips the top-up the spec requires when a netting leg is removed (`SPEC.md` §4).

**Exploit.** The child is long and short the same market, so Phoenix margin is netted. The attacker calls `settle_position` or `trigger_tail_stop` on one leg and passes the wrapper.

1. The offsetting IOC increases gross exposure. The wrapper’s Hawkeye view has `initial_margin = 0`, so no USDC is deposited.
2. The instruction still marks the Kevlar position settled and pays the user from the formula.
3. The child is now past Phoenix initial margin. The attacker liquidates it. Liquidation seizes the vault’s posted collateral (LP funds), while Kevlar still owes the other leg’s floor.

The other direction, a view of a whale trader, makes `margin_top_up` request more USDC than the vault token account holds. That transaction reverts, so it only aborts the caller’s own crank. It does not block an honest crank who passes the real Hawkeye. The liquidation path does not need a second victim transaction: the attacker is the crank.

### H-4. `initialize` is permissionless and then immutable. The first caller picks the mint and can brick opens or take every funding reserve.

`initialize` checks that the payer signed and that the PDAs match (`ix.rs:78-113`). It does not require a deployer key. After it writes `Config` there is no admin instruction (`SPEC.md` §3).

Checked at init: max position non-zero, launch sigmas positive, lambdas non-negative (`ix.rs:84-93`). Not checked:

- `usdc` is whatever mint the caller passes (`ix.rs:140`). The vault token account is created for that mint (`ix.rs:116`).
- `mu_*` may be negative (`params.rs:11-13`). `jump_fair_micro` returns `Domain` when `mu_excess_per_1k_micro < 0` (`kevlar-math/src/lib.rs:184-186`), and `underwrite` maps that to a hard error (`ix.rs:1085-1099`). Every open and stage fails. Nothing can rewrite config.
- `crank_bounty` is an unbounded `u64` (`ix.rs:129`). On a tail it is `min(bounty, funding_reserve)` (`kevlar-math/src/lib.rs:473`). `u64::MAX` pays the cranker the entire reserve. The destination only has to present the configured mint (`ix.rs:778-789`).

**Exploit.** Front-run the honest `initialize`. Variant A: pass a mint the attacker controls. Users who deposit into the published program send that token; the attacker redeems it at the mint. Variant B: pass real USDC, `mu_crypto = mu_equity = mu_fx = -1`. The program is initialized, markets can be created, and `open_protected_perp` can never succeed. Variant C: real USDC, sane mu, `crank_bounty = u64::MAX`. Every tail stop transfers the user’s whole funding reserve to the cranker, who is the initializer.

## Medium

### M-1. Positive funding is subtracted twice, so a flat position loses more than F + P.

Spec §4 pays the user `max(0, F + RealizedPnL − FundingPaid) + unused funding reserve`, and §2 caps the loss at F + P. The reserve is the escrow for funding (`SPEC.md` §5).

`settle_payout` does both (`kevlar-math/src/lib.rs:467-481`):

- `user_from_floor = max(0, F + pnl − funding)`
- `unused = reserve − bounty − max(funding, 0)`
- user receives the sum

A positive funding print is removed from the floor and removed from the reserve. A negative print (trader receives funding) is added once, inside the floor term, and the reserve is refunded in full. The charge is asymmetric.

`programs/kevlar/tests/suite.rs:240-256` already records this. With a 100-unit accumulator move it expects the user’s token delta to fall by about `2 * funding_paid`.

**Exploit.** No fake account. Open a long, let Phoenix funding accrue by `funding = 8` with `F = 100` and `reserve = 10`, PnL ≈ 0. A single charge from the reserve leaves the user `100 + 2 = 102`. The program pays `92 + 2 = 94`. The extra 8 stays in the vault. If funding reaches `F` (100) with reserve 10, the user is paid 0; one charge would still have left `reserve` after eating F, i.e. 10, or `F − (funding − reserve)` depending on which single reading of the spec is used. Either reading pays the funding once. The user is flat on price and still loses the floor. That cash is LP NAV (`total_assets` is not reduced, because `vault_pnl` is 0 when `F + pnl − funding ≥ 0`).

### M-2. User payout cash is not the same quantity as the NAV update.

On close the program transfers `payout.user_micro + payout.bounty_micro` out of the vault token account (`ix.rs:767-789`), then (`ix.rs:791-799`):

- drops `user_escrow` by the full `F + reserve`
- subtracts from `total_assets` only when `vault_pnl_micro < 0`

`user_micro` also contains positive PnL and, when funding is negative, the funding the trader receives (`kevlar-math/src/lib.rs:468-477`). Neither is deducted from `total_assets`. The instruction relies on `rebalance_after_close` having just withdrawn that profit from Phoenix into the token account.

`rebalance_after_close` withdraws the whole free balance only when the Hawkeye view says `position_count == 0` (`ix.rs:1443-1451`). If another Kevlar position is still open in the same child, it withdraws only collateral above `initial_margin * max_leverage / 2`. The user’s profit can therefore be paid from LP USDC that was sitting in the token account, while `total_assets` still claims that USDC.

**Exploit.** Two open positions share the SOL child. Position A is in profit. Settle A while B is open, with an honest Hawkeye view so the withdraw is only the excess over the 2× band. The profit is still inside Phoenix margin held for B. The transfer to A’s owner takes LP USDC. `total_assets` is unchanged, so a later `vault_withdraw` prices shares as if that USDC were still there. If the child is liquidated before B’s close returns the margin (H-3, or a Phoenix liquidation), the LP NAV is a claim on tokens that are gone. If the token account cannot cover `user_micro`, the settle reverts and the position cannot be closed until someone adds USDC.

### M-3. The 30% lock and the §6 caps do not grow when the trader picks a tiny floor.

Spec §6’s 0.30 factor is 0.25 from a 10% floor down to the −35% stop, plus 0.05 of gap-through. `floor_bps` is any value in `1..3500` (`ix.rs:1034-1036`). `reserve_oi` always locks `tail_liability_micro`, which is 30% of notional (`ix.rs:1194-1198`, `kevlar-math/src/lib.rs:27-28` and `131-136`). `check_caps` uses the same fixed bps (`kevlar-math/src/lib.rs:493-522`).

**Exploit.** Deposit as an LP, then open with `floor_bps = 1` up to the global cap `G = 0.75 V`. Premium is large because the put spread is wide, so this is not a mispriced-premium attack. The risk limit is wrong. A mark at the stop is a ~34.99% loss plus gap-through, against a 30% lock. `vault_withdraw` will already have let LPs remove everything above the 30% lock (`ix.rs:342-344`). Settlement then needs about 40% and the token account is short. The same hole is what C-1 and H-1 blow open further; this one needs only an honest fill at the stop.

### M-4. Margin top-up uses leverage tier 0 for every position size.

`ListedMarket.max_leverage` is a raw `u64` at entry offset 1040 (`market_view.rs:20` and `market_view.rs:74`). That offset is the first `LeverageTier.max_leverage` (symbol 16 + metadata price block through the start of `RiskParams`, plus the tier’s `upper_bound_size`). Phoenix defines tier 0 as the smallest-size band and the highest leverage; larger size steps down, and size past the last tier is 1× (`phoenix-rise-math` `get_leverage_constant`).

`margin_top_up` computes `initial_margin * max_leverage / 2` (`kevlar-math/src/lib.rs:729-739`). Hawkeye’s `initial_margin` is already the requirement at the position’s real tier. Multiplying a large position’s IM by the small-size leverage (often 20) asks for several times the 2× band in the spec.

**Exploit.** Open a position past tier 0’s size bound. On the next close, `rebalance_after_close` tries to deposit `top` before it pays the user (`ix.rs:1421-1440`). If the vault token account does not hold that much, the CPI fails and settle, tail, and close-early all revert. The position stays open, the user’s floor stays escrowed, and the tail stop cannot fire. `max_leverage <= 2` skips the top-up entirely (`kevlar-math/src/lib.rs:730-731`), so a market whose tier-0 value was stored as 1 never tops up even when the spec’s 2× rule requires it. H-2 can also write any `max_leverage` at init.

### M-5. The fill decoder trusts return data from any program.

`decode_fill` uses `get_return_data().as_slice()` and never reads `program_id()` (`phoenix.rs:385-404`). `MatchingEngineCPIResponse` is a fixed 56-byte pod (`num_quote_lots_*`, `num_base_lots_*`). Any 56-byte buffer decodes. `qpl = quote / base` becomes `p_open` or the close price.

The direct callee of `flight_ioc` is checked to be the Flight program (`phoenix.rs:291-293`), and the inner instruction is built with Phoenix as its program id. That is not the same as checking who set the return data. Pinocchio’s own comment on `get_return_data` says the bytes may belong to a program the callee called. Hawkeye’s decoder compares the program id; this one does not. `require_full_fill_close` would accept a forged quote.

**Exploit.** If any program Flight invokes after the match calls `sol_set_return_data` — a builder-fee CPI that returns a same-sized buffer, or a substitute inserted by a malicious builder account Flight forwards to — Kevlar records that buffer as the fill. Forged `p_open` above `mark / 0.65` makes `tail_hit` true on the next transaction (C-1’s payout, without needing the real fill to be at that price). The close then sells at the real book and `vault_pnl` is `min(0, F + (p_close − forged_p_open) * qty)`. This is conditional on Flight’s CPI tail actually setting return data. The missing check is unconditional.

## Low

### L-1. A configured bounty of 0 is rewritten to 50_000 atoms and taken from the user.

```756:764:programs/kevlar/src/ix.rs
let bounty_cap = match kind {
    CloseKind::Tail => {
        if config.crank_bounty == 0 {
            DEFAULT_BOUNTY
        } else {
            config.crank_bounty
        }
    }
    _ => 0,
};
```

`DEFAULT_BOUNTY` is 50_000 (`ix.rs:43`). `settle_payout` does `bounty_cap.min(reserve)` (`kevlar-math/src/lib.rs:473`). On a small notional the 24h reserve is a few thousand atoms, so the cranker takes all of it. The bounty account is not required to belong to the signer; any account whose first 32 bytes equal the mint passes (`ix.rs:778-781`), and the token program then has to accept it. Anyone may call `trigger_tail_stop`, so the reserve is a public claim once the stop is breached.

### L-2. Permissionless cranks choose the Flight builder.

`flight_ioc` checks that the flight program, the global-state PDA, and the builder-state PDA match the supplied builder authority (`phoenix.rs:291-301`). It does not read the builder state, cap the fee, or restrict which authority may route a vault order. `settle`, `tail`, and `execute_fill` are permissionless, and the builder does not sign the proxy (`AccountMeta::readonly` on the authority in the Flight SDK). The builder’s registered fee is charged to the Kevlar child on the fill. A cranker routes every settlement through a builder they registered. How large that fee can be is enforced inside Flight, not here; Kevlar will pay whatever Flight honors.

### L-3. The user-payout cast truncates.

`user_from_floor = (floor + net).max(0) as u64` (`kevlar-math/src/lib.rs:470`) keeps the low 64 bits when `F + PnL − funding` exceeds `u64::MAX`. Notional is a `u64` of quote lots, so this needs a mark near the top of `u64` and a large favorable move. The user is paid the truncated amount; the rest stays in the token account and is not added to `total_assets`, so it is stranded relative to both the user and the LPs.

## Reviewed, not reported as findings

These were checked against the code and are not currently exploitable.

- **Compliance gate.** `check_compliance` derives the Phoenix trader PDA for `(signer, pda index 0, subaccount 0)`, requires the Phoenix program as owner, checks `TraderHeader.authority`, and requires `REQUIRED_TRADER_CAPABILITIES` (`phoenix.rs:71-95`). A fake trader, someone else’s trader, a wrong owner, or missing flags fails. `execute_fill` does not repeat the check; `stage_open` already did, and the position owner is copied from the pending account the signer paid for (`ix.rs:522`, `ix.rs:630-648`).
- **Account type confusion.** Config, vault, market, position, pending, vol, and gap use distinct magics and are loaded only from program-owned accounts (`state.rs:8-14`, `ix.rs:1719-1756`). PDAs for config, vault, market, vol, gap, position (on create), and pending are re-derived. Close does not re-derive the position PDA; it cannot today, because the only writers of `POSITION_MAGIC` are `open` and `execute_fill`, both of which create the canonical PDA.
- **Fake Phoenix, token, or system program on the paths that check them.** `phoenix_ok`, `token_ok`, and `system_ok` compare to the SDK constants (`ix.rs:1890-1911`). The close path’s token program (`CloseCtx::token_program_of`, account 9, `ix.rs:1475-1479`) is not checked in Kevlar; the user-payout CPI still hardcodes the SPL token program id (`token.rs:16-18`, `token.rs:121`). A fake token account fails that CPI because the mint and owner are read locally (`ix.rs:1882-1887`) and the real token program re-checks them.
- **Double settle.** `status` must be `STATUS_OPEN` (`ix.rs:705-707`) and is written before return (`ix.rs:800-806`). A second transaction fails `PositionClosed`.
- **Stage / execute / refund.** `execute_fill` requires `slot < slot_expiry` (`ix.rs:594-597`). `refund_pending` requires `slot >= slot_expiry` (`ix.rs:670-672`). The windows do not overlap. Both close the pending account by zeroing data and lamports (`ix.rs:1805-1822`). A second refund fails the magic check. Refund pays `floor + premium + reserve` only to a token account owned by `pending.owner` (`ix.rs:680-690`) and releases the OI reserved at stage (`ix.rs:681`).
- **Re-entrancy.** Vault and market are written before the Phoenix CPI on open (`ix.rs:457-461`). The callees are the token program and Phoenix/Flight, which do not invoke Kevlar. Token-2022 transfer hooks are not in play: the token program id is Tokenkeg.
- **LP inflation.** Shares use internal `total_assets` and `lp_supply`, not the token balance (`ix.rs:292-300`, `ix.rs:335-338`). A direct USDC donation does not change the exchange rate. Deposit and withdraw both round toward the vault. The first depositor receives `amount` shares at supply 0; donating afterwards still does not change `total_assets`.
- **Withdraw versus user escrow.** `vault_withdraw` refuses to leave `total_assets` below `locked_liability` (`ix.rs:342-344`). With the lock at 30% of notional and escrow equal to F plus the funding reserve, a max withdraw leaves `escrow + remaining assets` in the token account plus Phoenix margin. That identity breaks if the lock is smaller than the true tail (M-3, C-1, H-1), which is those findings, not a separate escrow bug.
- **Netting and reduce-only.** Closes are `OrderFlags::None` (`phoenix.rs:318`), matching the spec: the child is netted, so the offsetting order is not reduce-only.
- **Cap arithmetic for an honest mark.** `G = max(long, short)`, bucket and global caps, and `U_liab = G_global / (0.75 V)` match §5 and §6 when notional is the real mark notional (`kevlar-math/src/lib.rs:152-168`, `493-531`). `saturating_add` on OI can pin `G` at `u64::MAX`; that is not a practical bypass at USDC-atom scale.
- **Staleness on open, hourly clamp, equity session skip.** Open and tail reject a mark older than `staleness_secs` using a 400 ms slot assumption (`ix.rs:1610-1616`). Hourly writes enforce 3,300 s and ±15%. Equity hourly prints outside 14:30–21:00 UTC Monday–Friday return without writing (`ix.rs:371-374`). Those checks are only as honest as the map account H-2 fails to authenticate. Settle does not check staleness; the limit anchor can be a stale mark, which widens H-1.

## Summary

| ID | Severity | Topic | Result |
|---|---|---|---|
| C-1 | Critical | Open slippage vs mark-based F, P, caps, and lock | Self-dealing fill past ~1.54× (long) or below ~0.74× (short) the mark, then permissionless tail, pays the vault’s gap beyond F and beyond the 30% lock |
| H-1 | High | Permissionless settle / tail slippage | Caller sets the close limit down to ~0.01% of mark; no post-fill check; vault pays losses far past the 35% stop |
| H-2 | High | Unauthenticated `PerpAssetMap` | Fake map pins vol at the 25% floor, zeros equity gaps, and permanently poisons `init_market` tick, book, bucket, and leverage |
| H-3 | High | Unchecked Hawkeye program | Wrapper replays a real Hawkeye view of another trader; skipping top-up on a netting close leaves the child liquidatable |
| H-4 | High | Permissionless immutable `initialize` | First caller chooses the mint, can set `mu < 0` and brick every open, or set the crank bounty to the whole funding reserve |
| M-1 | Medium | Funding charged twice | Floor net and unused reserve both subtract positive funding; a flat close loses more than F + P |
| M-2 | Medium | Payout vs NAV | Positive PnL and funding received leave the token account without reducing `total_assets` when Phoenix does not withdraw them |
| M-3 | Medium | Fixed 30% lock | `floor_bps` near 0 makes the stop-to-gap loss larger than the lock and the §6 budget |
| M-4 | Medium | Tier-0 max leverage | Top-up multiplies Hawkeye IM by the highest leverage band and can revert every close |
| M-5 | Medium | Fill return data | `decode_fill` ignores the return-data program id, so a later CPI can forge `p_open` / close price |
| L-1 | Low | Default crank bounty | Configured 0 becomes 50_000 atoms, taken from the user’s reserve on every tail |
| L-2 | Low | Flight builder | Permissionless cranks pick the builder; Kevlar does not cap the builder fee |
| L-3 | Low | Payout cast | `(F + PnL − funding) as u64` truncates above `u64::MAX` and strands the rest |

## Fix status

Each row is fixed. The LiteSVM test is in `programs/kevlar/tests/suite.rs` unless the note says otherwise. The program change is `3c1a654` except where another commit is named.

| ID | Test | Commit | Status |
|---|---|---|---|
| C-1 | `wide_open_slippage_is_rejected`, `fill_stays_inside_the_mark_band` | `3c1a654`, band math `c7924a2` | Fixed |
| H-1 | `fill_stays_inside_the_mark_band` | `3c1a654` | Fixed |
| H-2 | `fake_perp_asset_map_is_rejected` | `3c1a654`, map stored in `3ebbb1e` | Fixed |
| H-3 | `hawkeye_program_must_be_the_real_one` | `e379262` | Fixed |
| H-4 | `initialize_requires_the_upgrade_authority` | `3c1a654` | Fixed |
| M-1 | `funding_reduces_the_payout` | `c7924a2`, `3c1a654` | Fixed |
| M-2 | `settled_profit_keeps_the_nav_identity` | `3c1a654` | Fixed |
| M-3 | `tiny_floor_locks_the_wider_tail` | `c7924a2`, `3c1a654` | Fixed |
| M-4 | `margin_uses_the_tier_for_the_size` | `dcd5c39`, `3c1a654` | Fixed |
| M-5 | `decode_fill` requires the return program to be Phoenix or Flight. Covered by every fill in the suite, and by `hawkeye_program_must_be_the_real_one` for the view-margin return. | `e379262` | Fixed |
| L-1 | `zero_crank_bounty_pays_nothing` | `3c1a654` | Fixed |
| L-2 | `foreign_builder_is_rejected`, `builder_fee_above_the_cap_is_rejected` | `e379262`, `3c1a654` | Fixed |
| L-3 | `settle_payout_rejects_u64_overflow` in `crates/kevlar-math`. A LiteSVM position cannot reach a `u64` overflow on this fixture, so the regression is the math test. | `c7924a2` | Fixed |

Suite result after the fixes: 25 passed, 1 ignored (`export_fork_fixture`). Math: 11 passed, including the L-3 test.
