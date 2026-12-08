# Three-minute demo

This is the local fork. Nothing here sends a mainnet transaction. Have two terminals in the repo.

## Before you start (30 seconds, off the clock)

```
source scripts/env.sh
bash scripts/fork-up.sh start
pnpm --filter app build && pnpm --filter app start
```

`start` resets the ledger and prints each market's live mark (SOL should be the current Phoenix price, not the $150 fixture). Wait until it says `fork ready` and `fork marks`. The app is http://127.0.0.1:3000.

If the page says the fork is not running, the validator died. `bash scripts/fork-up.sh status`, then `start` again.

## 0:00 Trade

1. The header should already say **Local fork**. If it says Mainnet, click **Local fork**.
2. Click **Fork dev wallet**. The line under it shows a short pubkey. That key stays in the browser.
3. Wait until the market list fills. Every row has a mark, a 24h change, and a funding APR. SOL is near the live price.
4. Click the **SOL** row. The order card on the right shows the quote: floor, premium, funding reserve, max loss `F+P`, and "wick-proof inside 35%". A second line is the launch-floor premium, which is what the program charges until 24 hourly marks exist.
5. Leave notional at **50**, floor at **10**, tenor **24h**, side **Long**.
6. Click **Onboard on fork**. The compliance line should read **Compliance pass**.
7. Deposit amount is already **1000**. Click **Deposit to vault**. The last signature appears truncated, with **Copy** and an Explorer link. The explorer URL is the local cluster (`cluster=custom&customUrl=http://127.0.0.1:8899`).
8. **Open protected perp** enables. Click it. A second signature lands. The button is disabled while the transaction is in flight.

## 1:15 Positions

9. Click **Positions** in the nav.
10. The row says **open**. Times are the fork clock (January 2024), plus time left until expiry. The PnL bar runs from the stop to the mirror profit, with markers at the floor (−F) and the stop (−35%).
11. Click **Close**. Status becomes **settled**. That is take-profit: the loss was still above the floor, so close-early is allowed.

## 1:50 Vault

12. Click **Vault**. Assets are the deposit minus the premium the vault kept, not `$0.00`. The cap table is gross one-sided open interest against the spec limits. APY is labeled modeled.

## 2:15 Wick, proof, how

13. Click **Wick replay**. Change **Tenor** to **7d**. The chart is a real Phoenix hourly wick: a 10× stop filled at the low, against a Kevlar floor that settles at the expiry close.
14. Click **Proof**. The heading is there. Fork signatures from this session show up after the indexer catches them. Mainnet has none.
15. Click **How it works**. The formulas match `docs/DESIGN.md`. The bottom card states ticket **#1892**.

## 2:45 Mainnet stays off

16. Click **Trade**, then **Mainnet read-only**.
17. The banner says no transaction is sent and ticket #1892 is open. Markets still load, with live marks. **Open protected perp** is disabled, and the disabled-trade note is on the card.
18. Narrow the window to a phone width if you want the stacked layout. The order card stays inside the column.

Stop the validator when you are done: `bash scripts/fork-up.sh stop`.
