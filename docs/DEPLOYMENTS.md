# Deployments

Program id `y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu`. The keypair is gitignored `keys/kevlar-program.json`. The deployer is gitignored `keys/deployer.json`. Neither file is printed or committed.

No mainnet transaction has been sent. Mainnet RPC is read-only.

## Local fork

```
source scripts/env.sh
bash scripts/fork-up.sh start
```

What that does:

1. If `fixtures/cache/fork/manifest.json` is missing, it runs the ignored LiteSVM test `export_fork_fixture`. That dump is gitignored. The Phoenix BPF files it names live in `$HOME/src/phoenix-bpf-cache`, which the harness fetches. They are not vendored here.
2. Builds `scripts/clockshim.so` with gcc if it is missing (also gitignored). The shim pins the validator clock to the fixture session, Monday 2024-01-08 15:00 UTC.
3. Starts `solana-test-validator --reset` on `127.0.0.1:8899`. Phoenix programs load with `--bpf-program` from the cache. Kevlar loads with `--upgradeable-program` and the fixture payer as upgrade authority, because `initialize` reads ProgramData.
4. Tries a read-only `--clone` of the mainnet PerpAssetMap. On this machine that fetch fails (`clone_accounts failed`) and the script relaunches without it. The fork then uses the fixture map. That is expected. The log redacts RPC URLs.
5. Runs `scripts/live-marks.ts`. It reads each market's current mark from the public Phoenix API (read-only), cancels the fixture maker ladder, publishes one oracle update per market, reads the ticks Phoenix actually stored, and sets the spline to those ticks. The spline is the book. A later refresh resends the same USD. Round-tripping ticks back through `usdToTicks` walks the mark up, because Phoenix's conversion sits a fraction of a percent above that helper, and a 1% band then rejects the fill. The published USD and the measured ticks are in gitignored `fixtures/cache/fork/oracle-usd.json`. Oracle timestamps live in gitignored `fixtures/cache/fork/oracle-ts` and start at `1_900_010_000`, because the dump already accepted `1_900_000_001` through `1_900_000_006`.

`bash scripts/fork-up.sh stop` frees port 8899. `status` prints whether it is up. `restart` is what `scripts/e2e.ts` uses to warp the clock; it reloads an account overlay and publishes marks again.

Then:

```
pnpm exec tsx scripts/e2e.ts
pnpm --filter app build
pnpm --filter app start
```

The end-to-end script deposits, opens, closes, stages, tails a 40% crash, warps 25 hours, settles, runs one keeper cycle, and withdraws. `pnpm keeper` is the same cycle on a loop.

## Devnet

**Deployed** on Dec 8, 2026.

| | |
|---|---|
| Program ID | `y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu` ([explorer](https://explorer.solana.com/address/y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu?cluster=devnet)) |
| ProgramData | `APzHo5msactaqAZ5ZdbK1zvEcvZni5D9Hg3BzEQuBLwH` |
| Upgrade authority | `Cfo7jvE8do9UEL1fKDR74pUicugHuWxfTYBYMtytg6we` (the deployer) |
| Deploy tx | [`3KsHsqFd…Fe4Zm`](https://explorer.solana.com/tx/3KsHsqFdiPkmwK18bBxJ7N1U91YCCu8x1dqLgcACPbPmmtZwLkKwPbmJ6rL3W6YeuveYDFewZ7Sikie1zZRFe4Zm?cluster=devnet), finalized in slot 530866320 |
| Binary | SBPF v3, 290,752 bytes. `solana program dump` of the deployed program matches `target/deploy/kevlar.so` byte for byte |

Devnet rejects new SBPF v0 programs (`Detected sbpf_version required by the executable which are not enabled`), so the program is built with `--arch v3`. The full LiteSVM suite (25 passed, 1 ignored) was rerun on the v3 build before the deploy.

There is no Phoenix deployment on devnet, so this is the Kevlar program on its own. `initialize` and `init_market` need a Phoenix `PerpAssetMap` and Phoenix programs, so the devnet program is not initialized; trading is shown on the local mainnet fork.

Build and redeploy (one cargo at a time):

```
source scripts/env.sh
CARGO_BUILD_JOBS=2 cargo-build-sbf --arch v3 --jobs 2 --skip-tools-install --patch-binaries-for-nix false --manifest-path programs/kevlar/Cargo.toml
set -a && source .env.local && set +a
solana program deploy target/deploy/kevlar.so --program-id keys/kevlar-program.json --keypair keys/deployer.json --url "$RPC_URL_DEVNET"
```

On NixOS, do not let `cargo-build-sbf` nix-build its toolchain. Platform-tools are already installed. Do not pass `--force-tools-install`.

## Mainnet

Blocked. The master trader PDA `["kevlar-trader"]` needs Phoenix onboarding before it can trade. That request is support ticket **#1892**, and it is still open. The app's mainnet switch loads marks and disables every trade button. There is no mainnet send path in the app, the keeper, or the scripts.
