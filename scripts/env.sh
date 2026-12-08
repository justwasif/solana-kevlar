# Source me: toolchain + memory-safe build settings (laptop with ~15 GB RAM, user also working on it).
export PATH="$HOME/.local/opt/agave-4.0.3/solana-release/bin:$HOME/.local/state/nix/profiles/claude-agent/bin:$PATH"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-3}"
export NODE_OPTIONS="--max-old-space-size=2048"
# NixOS: the cc wrapper puts a newer glibc first in RUNPATH, which breaks host build scripts.
unset NIX_LDFLAGS NIX_CFLAGS_LINK NIX_CFLAGS_COMPILE
