# Kevlar

The stop-loss that can't be wicked out. A Kevlar position is a Phoenix perp plus a spread between a floor you choose and a 35% vault stop. You pay the floor, a premium, and a refundable funding reserve, and you get 1:1 linear exposure. A wick inside that 35% does not close you. The loss stays capped at the floor plus the premium. LPs in the TailVault take the band between the floor and the stop, plus a gap buffer.

No mainnet transaction has been sent. Mainnet in the app is read-only. Phoenix onboarding for the master trader is support ticket **#1892**.

![Trade on the local fork](docs/screenshots/trade-fork.png)

Desktop fork, positions, vault, and the mainnet read-only view:

| Fork trade | Positions | Vault | Mainnet |
|---|---|---|---|
| ![fork](docs/screenshots/trade-fork.png) | ![positions](docs/screenshots/positions.png) | ![vault](docs/screenshots/vault.png) | ![mainnet](docs/screenshots/trade-mainnet.png) |

Phone width is `docs/screenshots/trade-mobile.png`. Wick replay, proof, and the formula page are `wick.png`, `proof.png`, and `how.png` in the same folder.

## Architecture

```mermaid
flowchart TB
  subgraph off [Off chain]
    App[Next.js app]
    Keeper[Keeper]
    SDK["@kevlar/sdk"]
  end
  subgraph on [On chain]
    Program[Kevlar program]
    Phoenix[Phoenix Eternal, Flight, Hawkeye]
    Map[PerpAssetMap]
    Vault[TailVault USDC and LP mint]
  end
  App --> SDK
  Keeper --> SDK
  SDK --> Program
  Program --> Phoenix
  Program --> Map
  Program --> Vault
```

The program prices from Phoenix's own `PerpAssetMap`. There is no external oracle and no admin key after `initialize`. The master Phoenix trader is the PDA `["kevlar-trader"]`. Each listed market gets its own child subaccount, so an equity gap cannot touch a crypto book. Longs and shorts in one market net margin inside that child. Vault risk is still gross one-sided open interest.

## Quick start

Prerequisites: Node 22, pnpm, a Rust stable toolchain (host tests), Solana platform-tools with `cargo-build-sbf` and `solana-test-validator`, and `gcc` (the fork clock shim). Copy `.env.example` to `.env.local` if you want the read-only mainnet RPC. The Phoenix BPF files are not in this repo. The LiteSVM harness fetches them into `$HOME/src/phoenix-bpf-cache` (override with `PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR`).

```
pnpm install
source scripts/env.sh
```

Tests:

```
pnpm -r test
CARGO_BUILD_JOBS=2 cargo +stable test -p kevlar-math --jobs 2 -- --test-threads=1
CARGO_BUILD_JOBS=2 PHOENIX_MAINNET_BPF_PROGRAMS=1 \
  PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR=$HOME/src/phoenix-bpf-cache \
  cargo +stable test -p kevlar --test suite --jobs 2 -- --test-threads=1
```

`rust-toolchain.toml` pins 1.89 for the SBF build. Host tests need `cargo +stable` because `solana-syscalls` uses a newer rustc. One heavy build at a time. If a build is killed, retry with `CARGO_BUILD_JOBS=2`. Do not run `next build` next to cargo.

Fork, keeper, app:

```
bash scripts/fork-up.sh start
pnpm exec tsx scripts/e2e.ts
pnpm keeper
pnpm --filter app build
pnpm --filter app start
```

Open http://127.0.0.1:3000. `bash scripts/fork-up.sh stop` and `status` control the validator. Playwright, with the fork up and the app built: `pnpm --filter app e2e`.

`fork-up.sh start` resets the ledger, loads Kevlar as an upgradeable program (so `initialize` can see ProgramData), and republishes each fixture market's mark from the current Phoenix API. The fork then trades at those prices. Details are in [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md) and [docs/DEMO.md](docs/DEMO.md).

## What's real / what's simulated

| | |
|---|---|
| Real | Mainnet marks, funding APR, and hourly candles, read from Phoenix. σ_RV from those candles. The TypeScript pricer matches `kevlar-math`. |
| Real, on the fork | Initialize, deposit, withdraw, open, close, settle, and the tail stop run the Kevlar program against the Phoenix BPF programs. Fills and premiums are on-chain. Marks are the live Phoenix marks, republished onto the fixture book. |
| Simulated | Fork USDC is the LiteSVM collateral mint, minted through Ember. It is not Circle USDC. The fork clock is Monday 2024-01-08 15:00 UTC. LP APY in the app is labeled modeled. Wick replay is a calculation on historical marks, not an order. |
| Not on mainnet | The app has no mainnet `sendTransaction` path. The master trader is not onboarded. Ticket #1892. |

## Pricing

$1,000 notional, floor 10%, stop 35%, utilization 50%. Jump inputs are the spec vectors, not a fit. σ_eff is `σ_RV · 1.10 · (1 + 0.25 · U²)`.

| Case | σ_eff | Fair (BS + jump) | Charged | Edge |
|---|---|---|---|---|
| SOL 24h (σ_RV 80%) | 0.935 | 1.07 (0.08 + 0.99) | 1.45 | 0.38 |
| SOL 7d | 0.935 | 16.49 (9.59 + 6.90) | 22.66 | 6.17 |
| NVDA 24h (σ_RV 50%) | 0.584 | 0.29 (0.00 + 0.29) | 0.75 (min fee) | 0.46 |
| NVDA 7d with weekend | 0.584 | 5.04 (1.83 + 3.21) | 7.33 | 2.29 |

Minimum premium is $0.75 per $1k for 24h and $2.00 per $1k for 7d. The funding reserve is 15% APR times tenor times notional. Unused reserve is refunded. The full formulas are in [docs/DESIGN.md](docs/DESIGN.md).

## Risk caps

Gross one-sided open interest. Netting saves Phoenix margin only. The dollar tail locked for a position is `(stop − floor) + 5%` of notional, so a 10% floor locks 30% and a 1 bp floor locks just under 40%. Caps below are on that risk-weighted notional, written so a 10% floor still matches the spec's 0.30 × G budget.

| Limit | Cap | Worst case at a 10% floor |
|---|---|---|
| One market | 0.35 V | −10.5% of V |
| Equity bucket | 0.40 V | −12.0% |
| Crypto bucket | 0.50 V | −15.0% |
| FX bucket | 0.50 V | −15.0% |
| All markets | 0.75 V | −22.5% |

A withdrawal cannot leave vault assets below locked liability.

## Security

An independent review is [docs/AUDIT.md](docs/AUDIT.md). Every finding in that file is fixed. The fix status table at the bottom names the regression test for each one. `initialize` is the program's upgrade authority, checked against ProgramData. Fills have to land inside the configured mark band (default 1%, hard cap 2%). The `PerpAssetMap` address is stored on Config and must be owned by Phoenix Eternal. Hawkeye must be the Phoenix Hawkeye program. Fill return data must come from Phoenix or Flight.

## Deployments

Program id `y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu`.

| Cluster | Status |
|---|---|
| Local fork | `bash scripts/fork-up.sh start`, then the app or `pnpm exec tsx scripts/e2e.ts` |
| Devnet | Deployed: program [`y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu`](https://explorer.solana.com/address/y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu?cluster=devnet) (SBPF v3, byte-identical to the local build). Phoenix has no devnet deployment, so it is not initialized there; trading runs on the local mainnet fork. See [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md). |
| Mainnet | Blocked on Phoenix onboarding, ticket #1892. No mainnet transaction has been sent. |
