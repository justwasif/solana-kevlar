# Kevlar demo: voice-over script

The silent cut is `video/kevlar-demo-16x9.mp4` (1920×1080, 2:44). Its scenes and captions follow this file one to one, so narration can be laid on top without re-editing. Timestamps below are the rendered timeline (`video/build/demo/timeline.json` after `node video/render.mjs`).

Pace is about 150 words per minute (2.5 words a second). Each scene's narration is sized to leave roughly 10–15% air. Read the hook slightly faster and scenes 3–4 (the mechanism) slower. Say "ten-x", "F plus P", "thirty-five percent".

All app footage is a real recording of the running app, driven by Playwright (`video/record.mjs`). The cursor is drawn by that script and the clicks are real clicks. Transaction waits are sped up and labeled "sped up N×" on screen. Trades run on a local mainnet fork. Mainnet mode is read-only.

## Timeline

| # | Time | Scene | Seconds | Words | Spoken at 150 wpm |
|---|---|---|---|---|---|
| 1 | 0:00–0:15 | Hook: one real wick, two traders | 15.0 | 36 | 14.4 s |
| 2 | 0:15–0:21 | Title | 6.0 | 13 | 5.2 s |
| 3 | 0:21–0:44 | How it works: F + P, TailVault | 23.0 | 49 | 19.6 s |
| 4 | 0:44–0:54 | European floor, American take-profit | 10.0 | 23 | 9.2 s |
| 5 | 0:54–1:07.5 | Demo: fork, markets, quote | 13.5 | 30 | 12.0 s |
| 6 | 1:07.5–1:19.6 | Demo: onboard, vault deposit | 12.1 | 26 | 10.4 s |
| 7 | 1:19.6–1:26.4 | Demo: open | 6.8 | 14 | 5.6 s |
| 8 | 1:26.4–1:34.8 | Demo: positions, take profit | 8.4 | 20 | 8.0 s |
| 9 | 1:34.8–1:39.5 | Demo: proof | 4.7 | 10 | 4.0 s |
| 10 | 1:39.5–1:53.0 | Wick replay | 13.5 | 28 | 11.2 s |
| 11 | 1:53.0–2:08.0 | Pricing and risk | 15.0 | 35 | 14.0 s |
| 12 | 2:08.0–2:19.0 | Security audit | 11.0 | 24 | 9.6 s |
| 13 | 2:19.0–2:39.1 | What's real vs simulated | 20.1 | 42 | 16.8 s |
| 14 | 2:39.1–2:44.1 | Close | 5.0 | 9 | 3.6 s |
| | | **Total** | **164.1** | **359** | **2:24** |

## Scenes

### 1. Hook: one real wick, two traders (0:00–0:15)

**On screen:** Wick replay page, ETH, 24h tenor, real Phoenix hourly marks. Entry open $1,409.30 on 2026-12-05 08:00 UTC, wick low $1,246.00 (−11.6%), 24h close $1,397.90. Captions, in order: "ETH · 2026-12-05T08:00 UTC · drops 11.6% inside 24h, then trades back" → "10× long, −10% stop: filled at the wick low $1,246.00 → −$1,000.00 · liquidated" → "Kevlar floor: survives, settles at the expiry close $1,397.90 → net −$92.82".

**Narration (36 words):**
> ETH drops almost twelve percent in hours, then trades back. A ten-x long with a ten percent stop gets filled at the low. Minus a thousand dollars. Kevlar's floor holds and settles at expiry: minus ninety-three.

### 2. Title (0:15–0:21)

**On screen:** Title card. "KEVLAR" / "The stop-loss that can't be wicked out." / "Capped-loss perps on Phoenix · TailVault LPs · on-chain pricing".

**Narration (13 words):**
> This is Kevlar: the stop-loss that can't be wicked out, built on Phoenix.

### 3. How it works (0:21–0:44)

**On screen:** Card "Max loss = F + P" with three lines: real Phoenix perp with 1:1 exposure; pick a floor F, pay a premium P; a wick inside a 35% move can't close you. Footnote: refundable funding reserve, perp plus put spread from K1 = S·(1−F) to K2 = S·(1−0.35). Then the TailVault card: trader's loss down to −F, the vault's band from −F to −35%, a 5% gap buffer; LPs earn the premiums; anyone can trigger the tail stop through −35%.

**Narration (49 words):**
> A Kevlar position is a real Phoenix perp with one-to-one exposure. You pick a floor, F, and pay a premium, P. F plus P is your maximum loss. LPs in the TailVault earn that premium and cover the band from your floor down to a thirty-five percent tail stop.

### 4. European floor, American take-profit (0:44–0:54)

**On screen:** Two-panel card. "Floor · European: settles at expiry." / "Take-profit · American: close any time, while PnL − funding is above −F." Footer: "Tenors: 24h or 7d. The only early stop is the −35% tail."

**Narration (23 words):**
> The floor is European: it settles at expiry, so the path doesn't matter. Take-profit is American: close any time you're above the floor.

### 5. Demo: fork, markets, quote (0:54–1:07.5)

**On screen:** The app. Click "Local fork", then "Fork dev wallet". The market list shows every Phoenix market with its live mark, 24h change and funding APR (SOL $58.87, −4.64%, 11.0% APR at recording time). Click SOL, type notional 50. Zoom on the quote: σ_RV 83.16% (959 hours), BS spread $0.0053, jump $0.0491, charged premium $0.0700, funding reserve $0.0205, max loss F+P $5.07, "wick-proof inside 35%".

**Narration (30 words):**
> Here's the app on a local fork running Phoenix's real mainnet programs, at live Phoenix prices. Fifty dollars of SOL, ten percent floor, twenty-four hours. Max loss: five dollars seven.

### 6. Demo: onboard and vault deposit (1:07.5–1:19.6)

**On screen:** Click "Onboard on fork"; the line turns to "Compliance pass · flags 62". Then "Deposit to vault" with 1,000 fork USDC; the new signature appears with Copy and Explorer. Label "sped up 3×".

**Narration (26 words):**
> Onboarding registers a Phoenix trader on the fork and passes Kevlar's compliance check. Then, as an LP, I deposit a thousand fork USDC into the TailVault.

### 7. Demo: open (1:19.6–1:26.4)

**On screen:** Click "Open protected perp". The button disables while the transaction is in flight, then the open signature lands. Label "sped up 3×".

**Narration (14 words):**
> Open protected perp: one transaction that prices on-chain and buys on Phoenix through Flight.

### 8. Demo: positions and take profit (1:26.4–1:34.8)

**On screen:** Positions page: "SOL long · open", notional $49.82, the PnL bar from the −35% stop through the floor (−10%) to profit, fork-clock times (opened 2024-01-08 15:10:12Z, expiry 24h later). Click "Take profit" (sped up 3×). Status becomes "settled", with close, open and deposit signatures.

**Narration (20 words):**
> Positions shows the floor and the stop on the PnL bar. I'm above the floor, so I take profit. Settled.

### 9. Demo: proof (1:34.8–1:39.5)

**On screen:** Proof page: this session's `close_early`, `open_protected_perp` and `vault_deposit` transactions read back from the fork, with Phoenix, Flight and Hawkeye return data and "kevlar: position closed" in the logs.

**Narration (10 words):**
> The Proof page reads every Kevlar transaction back from chain.

### 10. Wick replay (1:39.5–1:53.0)

**On screen:** Wick replay page. Switch market to ETH; the chips list the recovered 10%+ wicks in 100 days of hourly Phoenix marks. The chart: entry line, −10% line, the wick low dot. A second wick (2026-12-03): stop −$1,000, Kevlar net −$433.69.

**Narration (28 words):**
> Wick replay scans a hundred days of real Phoenix hourly marks for drops that trade back. The stop fills at the low. Kevlar settles at expiry, premium included.

### 11. Pricing and risk (1:53.0–2:08.0)

**On screen:** "The math" card from How it works: σ_eff = σ_RV · 1.10 · (1 + 0.25 · U²), P_charged = max(BS_spread(σ_eff) + 1.20 · J_fair, P_min). Then the Vault page: "Open interest vs caps" (gross per market against a 0.35 V cap, buckets at 50% / 40% / 50% of V), and "Worst case if the losing side runs to −40%": one market 10.5% of V, all markets 22.5% of V.

**Narration (35 words):**
> The premium is priced on-chain: a Black-Scholes put spread plus a jump term, with volatility from hourly marks. Vault caps use gross one-sided open interest. Worst case at the caps: twenty-two and a half percent.

### 12. Security audit (2:08.0–2:19.0)

**On screen:** Card "Audit: 13 findings, 13 fixed": 1 critical, 4 high, 5 medium, 3 low. Each fix has a LiteSVM regression test; fills inside the mark band (default 1%, hard cap 2%); PerpAssetMap must be Phoenix-owned, Hawkeye must be the real program; `initialize` only by the upgrade authority.

**Narration (24 words):**
> An independent review found thirteen issues, one critical. All thirteen are fixed, each with a regression test. Fills must land inside the mark band.

### 13. What's real vs simulated (2:19.0–2:39.1)

**On screen:** The app switched to "Mainnet read-only": live marks, banner "Mainnet is read-only. No transaction is sent… ticket #1892", "Open protected perp" disabled. Then Solana Explorer on devnet: program `y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu`, Executable: Yes, Upgradeable: Yes, last deployed slot 530,866,320. Then the "What's real" card: Real / Real on a fork / Deployed on devnet / Simulated / Not yet.

**Narration (42 words):**
> To be clear: trading here runs on a local mainnet fork. Mainnet mode is read-only, live data, no send path. The program is deployed on devnet, but Phoenix isn't there, so it's not initialized. Mainnet waits on Phoenix onboarding, ticket eighteen ninety-two.

### 14. Close (2:39.1–2:44.1)

**On screen:** End card. "KEVLAR" / "Stopped at your floor. Not at the wick." / "github.com/justwasif/solana-kevlar".

**Narration (9 words):**
> Kevlar. Stopped at your floor, not at the wick.

## Short (9:16, `video/kevlar-short-9x16.mp4`, 0:26)

Result first, silent with captions in a top band; the app is recorded at phone width so the panel fills the frame. Optional voice-over, 49 words:

| Time | On screen | Narration |
|---|---|---|
| 0:00–0:03 | "Same ETH wick · two traders": ETH fell 11.6% in hours, then traded back (chart) | "Same ETH wick. Two traders." |
| 0:03–0:09 | "10× long · −10% stop": stopped at the low $1,246.00, −$1,000.00, liquidated | "Ten-x with a ten percent stop: filled at the low. Minus a thousand." |
| 0:09–0:15 | "Kevlar · 10% floor": survived, settled at $1,397.90, net −$92.82 incl. premium | "Kevlar's floor holds through the wick and settles at expiry. Minus ninety-three." |
| 0:15–0:19 | "Another real ETH wick · 2026-12-03": 10× stop −$1,000, Kevlar net −$433.69 | "Another real wick, same story." |
| 0:19–0:22 | "Max loss = floor + premium": wick-proof inside a 35% move, settles at expiry | "Max loss is floor plus premium." |
| 0:22–0:26 | End card | "Kevlar. The stop-loss that can't be wicked out." |

## Fact check

Every claim in the narration and captions, with where it was checked.

| Claim | Source |
|---|---|
| ETH wick 2026-12-05 08:00 UTC: open $1,409.30, low $1,246.00 (−11.6%), 24h close $1,397.90 | App Wick replay (ETH, 24h, X = 10%) during the recording; `video/raw/main.marks.json` `info.wick` and `info.wickApi`. The 24h window closed on 2026-12-06 08:00 UTC, before the recording. |
| 10× long, −10% stop, $1,000 margin: stopped at $1,246.00, PnL −$1,000.00, liquidated | Same row of the app. The app fills the stop at the wick low (`app/components/wick.tsx`, `stopLossAtWick`). |
| Kevlar: realized −$80.89, premium $11.93, net −$92.82 | Same page: $10,000 notional, 10% floor, SDK pricer on 2,399 hourly samples. Check: 10,000 × (1,397.90 / 1,409.30 − 1) = −80.89. |
| Second wick 2026-12-03: stop −$1,000, Kevlar net −$433.69 | Wick replay chip 2: 1,659.70 → 1,481.70 → 1,589.70; 10,000 × (1,589.70 / 1,659.70 − 1) − 11.93 = −433.69. |
| Why 24h and not the 7d tenor in DEMO.md | Several 7d windows from the last week have not ended yet, so their "expiry close" would be the latest bar. The 24h wicks shown are complete. |
| Max loss = F + P; 1:1 linear exposure; wick-proof inside 35% | README.md intro, SPEC.md, DESIGN.md Math, How it works page. |
| TailVault takes the band from floor to the 35% stop plus a gap buffer; LPs earn premiums | README.md intro; DESIGN.md: lock is (stop − floor) + 500 bps, 30% at a 10% floor. |
| Tail stop is permissionless past −35% from the position's fill | DESIGN.md `trigger_tail_stop`. |
| Floor European (settles at expiry), take-profit American (close while PnL − funding > −F) | DESIGN.md `settle_position`, `close_early`. |
| Fork runs Phoenix's real mainnet programs with fixture accounts; marks republished from the live Phoenix API | README.md "What's real"; DEPLOYMENTS.md Local fork; `fork-up.sh start` log ("fork marks", SOL $58.8). |
| Quote: σ_RV 83.16% (959 h), BS $0.0053, jump $0.0491, premium $0.0700, reserve $0.0205, max loss $5.07 | Recording, `info.quote`. The fork program charges the launch-floor σ until 24 hourly marks exist ($0.0672 on the card's second line; $0.0670 on the position). |
| Onboard → "Compliance pass · flags 62"; deposit 1,000 fork USDC; open; take profit → settled | Recording marks `onboarded`, `deposited`, `opened`, `settled`; signatures in `info.depositSig`, `info.openSig`. The take-profit closed at −$0.126 PnL, above the −10% floor, which is what allows close-early. |
| Open is one transaction with Phoenix CPI via Flight | DESIGN.md `open_protected_perp` (Flight-routed IOC); Proof page shows Phoenix (Etrn…), Flight (F1ight…) and Hawkeye (RiSe…) return data in the open transaction. |
| Proof page reads Kevlar transactions back from the fork | `app/components/proof.tsx`, recording `info.proof`. |
| Wick replay: 100 days of hourly Phoenix marks | `docs/PROGRESS.md` Phase C; API returned 2,400 bars. |
| On-chain pricing: BS put spread + 1.20 × jump, σ_eff = σ_RV · 1.10 · (1 + 0.25 U²), vol from on-chain hourly marks | DESIGN.md Math; `record_hourly_mark` writes the VolBuffer the program prices from. |
| Gross one-sided OI caps 0.35 / 0.40 / 0.50 / 0.50 / 0.75 V; worst case 22.5% of V at a 10% floor | README.md Risk caps; Vault page. |
| Audit: 13 findings (1 critical, 4 high, 5 medium, 3 low), all fixed with regression tests | docs/AUDIT.md fix-status table (C-1, H-1–H-4, M-1–M-5, L-1–L-3). Suite after fixes: 25 passed, 1 ignored. |
| Fills inside the mark band, default 1%, hard cap 2% | README.md Security; DESIGN.md Fills. |
| Mainnet mode read-only, no send path, trade disabled, ticket #1892 | App banner and `trade-disabled` note in the recording; README.md; DEPLOYMENTS.md Mainnet. |
| Devnet deploy y2LEyb…qBcu, SBPF v3, byte-identical, not initialized (no Phoenix on devnet) | DEPLOYMENTS.md Devnet; Solana Explorer recording shows Executable Yes, Upgradeable Yes, last deployed slot 530,866,320 (matches the deploy tx slot). |
| No users, no traction, no mainnet trades | Not claimed anywhere. README.md: "No mainnet transaction has been sent." |

## How the videos are made

```
source scripts/env.sh
bash scripts/fork-up.sh start
pnpm --filter app build && pnpm --filter app start   # separate terminal
node video/record.mjs main       # 16:9 walkthrough, ~3 min wall clock
node video/record.mjs short      # phone-width wick replay
node video/record.mjs explorer   # devnet Solana Explorer page (read-only)
node video/render.mjs            # writes video/kevlar-demo-16x9.mp4 and video/kevlar-short-9x16.mp4
bash scripts/fork-up.sh stop
```

Raw recordings and intermediate files (`video/raw/`, `video/build/`) are gitignored. Numbers on the captions are read from `video/raw/*.marks.json`, so a new recording re-renders with its own numbers; update this script if they change.
