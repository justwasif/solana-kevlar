#!/usr/bin/env bash
# Start the local Phoenix fixture validator. Mainnet is contacted only to clone
# the PerpAssetMap account (read-only). No mainnet transaction is sent.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck disable=SC1091
source scripts/env.sh
if [[ -f .env.local ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env.local
  set +a
fi

MODE="${1:-start}"
if [[ $# -gt 0 ]]; then shift; fi
UNIX=""
SLOT=""
ACCOUNTS="fixtures/cache/fork/accounts"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --unix) UNIX="$2"; shift 2 ;;
    --slot) SLOT="$2"; shift 2 ;;
    --accounts) ACCOUNTS="$2"; shift 2 ;;
    *) echo "fork-up: unknown arg $1" >&2; exit 1 ;;
  esac
done

PID_FILE=fixtures/cache/fork/validator.pid

stop_validator() {
  if [[ -f "$PID_FILE" ]]; then
    local pid
    pid="$(cat "$PID_FILE")"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        if ! kill -0 "$pid" 2>/dev/null; then break; fi
        sleep 0.25
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -9 "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$PID_FILE"
  fi
  if command -v fuser >/dev/null 2>&1; then
    fuser -k 8899/tcp >/dev/null 2>&1 || true
  fi
  sleep 0.5
}

rpc_up() {
  solana cluster-version -u http://127.0.0.1:8899 >/dev/null 2>&1
}

if [[ "$MODE" == "stop" ]]; then
  stop_validator
  echo "fork stopped"
  exit 0
fi

if [[ "$MODE" == "status" ]]; then
  if rpc_up; then
    pid="down"
    if [[ -f "$PID_FILE" ]]; then pid="$(cat "$PID_FILE")"; fi
    echo "fork running pid=$pid rpc=http://127.0.0.1:8899"
    exit 0
  fi
  if [[ -f "$PID_FILE" ]]; then
    echo "fork stopped stale-pid=$(cat "$PID_FILE")"
  else
    echo "fork stopped"
  fi
  exit 0
fi

if [[ "$MODE" != "start" && "$MODE" != "restart" ]]; then
  echo "fork-up: unknown mode $MODE (use start, restart, stop, or status)" >&2
  exit 1
fi

MANIFEST=fixtures/cache/fork/manifest.json
if [[ ! -f "$MANIFEST" ]]; then
  echo "fork-up: exporting LiteSVM fixture"
  unset CI
  export PHOENIX_MAINNET_BPF_PROGRAMS=1
  export PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR="${PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR:-$HOME/src/phoenix-bpf-cache}"
  CARGO_BUILD_JOBS=2 cargo +stable test -p kevlar --test suite export_fork_fixture --jobs 2 -- --ignored --test-threads=1 --nocapture
fi

if [[ ! -f scripts/clockshim.so ]]; then
  gcc -shared -fPIC -o scripts/clockshim.so scripts/clockshim.c -ldl
fi

manifest_field() {
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const m = JSON.parse(readFileSync(process.argv[1], "utf8"));
    const which = process.argv[2];
    if (which === "unix") process.stdout.write(String(m.unixTimestamp));
    else if (which === "slot") process.stdout.write(String(m.slot));
    else if (which === "map") process.stdout.write(m.mainnetPerpAssetMap);
    else if (which === "payer") process.stdout.write(m.wiring.payer);
    else if (which === "programs") {
      for (const prog of Object.values(m.programs)) process.stdout.write(prog.id + "\t" + prog.file + "\n");
    }
  ' "$MANIFEST" "$1"
}

if [[ -z "$UNIX" ]]; then UNIX="$(manifest_field unix)"; fi
if [[ -z "$SLOT" ]]; then SLOT="$(manifest_field slot)"; fi

scrub_log() {
  if [[ -f fixtures/cache/fork/validator.log ]]; then
    sed -E 's#https?://[^])"]*#<rpc>#g' fixtures/cache/fork/validator.log | tail -n 40 >&2 || true
  fi
}

launch() {
  local offset="$1"
  local do_clone="$2"
  stop_validator
  rm -rf fixtures/cache/fork/ledger
  mkdir -p fixtures/cache/fork
  local args=(
    --reset
    --quiet
    --ledger fixtures/cache/fork/ledger
    --limit-ledger-size 5000
    --rpc-port 8899
    --faucet-port 9901
    --bind-address 127.0.0.1
    --gossip-port 8001
    --dynamic-port-range 8002-8050
    --account-dir "$ACCOUNTS"
    --warp-slot "$SLOT"
  )
  local id file so cache
  cache="${PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR:-$HOME/src/phoenix-bpf-cache}"
  while IFS=$'\t' read -r id file; do
    if [[ "$file" == "kevlar.so" ]]; then
      so="target/deploy/kevlar.so"
    else
      so="$cache/$file"
    fi
    if [[ ! -f "$so" ]]; then
      echo "fork-up: missing program file $so" >&2
      exit 1
    fi
    if [[ "$file" == "kevlar.so" ]]; then
      # initialize checks the upgrade authority on ProgramData. The BPF loader
      # path has no ProgramData account, so Kevlar has to be upgradeable and
      # the authority has to be the fixture payer.
      args+=(--upgradeable-program "$id" "$so" "$(manifest_field payer)")
    else
      args+=(--bpf-program "$id" "$so")
    fi
  done < <(manifest_field programs)
  if [[ "$do_clone" == "1" && -n "${RPC_URL_MAINNET:-}" ]]; then
    args+=(--url "$RPC_URL_MAINNET" --clone "$(manifest_field map)")
  fi
  # nohup so the validator survives the shell that started it.
  nohup env KEVLAR_CLOCK_OFFSET="$offset" LD_PRELOAD="$PWD/scripts/clockshim.so" \
    solana-test-validator "${args[@]}" >fixtures/cache/fork/validator.log 2>&1 &
  echo $! >fixtures/cache/fork/validator.pid
  disown "$!" 2>/dev/null || true
}

wait_rpc() {
  local i
  for i in $(seq 1 90); do
    if solana cluster-version -u http://127.0.0.1:8899 >/dev/null 2>&1; then
      return 0
    fi
    if ! kill -0 "$(cat fixtures/cache/fork/validator.pid)" 2>/dev/null; then
      echo "fork-up: validator exited" >&2
      scrub_log
      return 1
    fi
    sleep 1
  done
  echo "fork-up: rpc did not come up" >&2
  scrub_log
  return 1
}

observe_unix() {
  solana account SysvarC1ock11111111111111111111111111111111 \
    -u http://127.0.0.1:8899 --output json \
    | node --input-type=module -e '
      let raw = "";
      process.stdin.on("data", (c) => { raw += c; });
      process.stdin.on("end", () => {
        const parsed = JSON.parse(raw);
        const data = parsed.account.data;
        const b64 = Array.isArray(data) ? data[0] : data;
        const buf = Buffer.from(b64, "base64");
        process.stdout.write(buf.readBigInt64LE(32).toString());
      });
    '
}

WALL="$(date +%s)"
OFFSET="$((UNIX - WALL))"
CLONE=0
if [[ -n "${RPC_URL_MAINNET:-}" ]]; then CLONE=1; fi
launch "$OFFSET" "$CLONE"
if ! wait_rpc; then
  if [[ "$CLONE" == "1" ]] && grep -q "clone_accounts failed" fixtures/cache/fork/validator.log; then
    echo "fork-up: mainnet account clone failed; continuing with the local fixture only" >&2
    CLONE=0
    launch "$OFFSET" 0
    wait_rpc
  else
    exit 1
  fi
fi
GOT="$(observe_unix)"
DELTA="$((UNIX - GOT))"
if [[ "$DELTA" -gt 2 || "$DELTA" -lt -2 ]]; then
  OFFSET="$((OFFSET + DELTA))"
  launch "$OFFSET" "$CLONE"
  wait_rpc
  GOT="$(observe_unix)"
fi
echo "fork ready mode=$MODE slot=$SLOT unix_target=$UNIX unix_observed=$GOT"
echo "fork-up: publishing current mainnet marks onto the fork"
pnpm exec tsx scripts/live-marks.ts
