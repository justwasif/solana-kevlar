# Kevlar

The stop-loss that can't be wicked out: capped-loss perps on Phoenix (Solana).

See [SPEC.md](SPEC.md) and [docs/PROGRESS.md](docs/PROGRESS.md).

## Run the app

```
source scripts/env.sh
pnpm install
bash scripts/fork-up.sh start
pnpm --filter app build
pnpm --filter app start
```

Open http://127.0.0.1:3000. The local fork can trade. Mainnet is read-only: the app does not send a mainnet transaction. `bash scripts/fork-up.sh stop` and `status` control the validator.

`pnpm --filter app test` is the wick and PnL unit tests. `pnpm --filter app e2e` is the Playwright run and needs the fork up plus a production build. Do not run `next build` at the same time as cargo.
