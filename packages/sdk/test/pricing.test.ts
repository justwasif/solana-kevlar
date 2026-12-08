import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { cents, quote, roundMilli, type QuoteInput, type Side, type Tenor } from "../src/pricing.ts";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function withinHalfPercent(got: bigint, want: bigint): boolean {
  if (got === want) return true;
  const diff = got > want ? got - want : want - got;
  const base = want < 0n ? -want : want;
  if (base === 0n) return diff === 0n;
  return diff * 1000n <= base * 5n;
}

test("spec section 5 vectors match to the cent", () => {
  const rows: { label: string; tenor: Tenor; sigma: bigint; j: bigint; sigmaMilli: bigint; fair: bigint; charged: bigint; edge: bigint }[] = [
    { label: "SOL 24h", tenor: "24h", sigma: 800_000_000_000n, j: 990_000n, sigmaMilli: 935n, fair: 107n, charged: 145n, edge: 38n },
    { label: "SOL 7d", tenor: "7d", sigma: 800_000_000_000n, j: 6_900_000n, sigmaMilli: 935n, fair: 1649n, charged: 2266n, edge: 617n },
    { label: "NVDA 24h", tenor: "24h", sigma: 500_000_000_000n, j: 290_000n, sigmaMilli: 584n, fair: 29n, charged: 75n, edge: 46n },
    { label: "NVDA 7d", tenor: "7d", sigma: 500_000_000_000n, j: 3_210_000n, sigmaMilli: 584n, fair: 504n, charged: 733n, edge: 229n },
  ];
  for (const row of rows) {
    const q = quote({
      notionalMicro: 1_000_000_000n,
      floorBps: 1000,
      stopBps: 3500,
      sigmaRv: row.sigma,
      tenor: row.tenor,
      uLiab: 500_000_000_000n,
      jFairOverrideMicro: row.j,
      lambdaPerYear: 0n,
      muExcessPer1kMicro: 0n,
      weekendGapPer1kMicro: 0n,
      spansClosedSession: false,
      side: "long",
    });
    assert.equal(roundMilli(q.sigmaEff), row.sigmaMilli, row.label);
    assert.equal(cents(q.fairMicro), row.fair, `${row.label} fair`);
    assert.equal(cents(q.chargedMicro), row.charged, `${row.label} charged`);
    assert.equal(cents(q.edgeMicro), row.edge, `${row.label} edge`);
  }
});

test("rust grid matches the typescript pricer within 0.5%", { timeout: 300_000 }, async () => {
  const { stdout } = await exec(
    "bash",
    ["-lc", "source scripts/env.sh && CARGO_BUILD_JOBS=2 cargo +stable run --quiet -p kevlar-math --example grid --jobs 2"],
    { cwd: root, maxBuffer: 8 * 1024 * 1024 },
  );
  const lines = stdout.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{"));
  assert.ok(lines.length >= 9, `grid lines ${lines.length}`);
  for (const line of lines) {
    const row = JSON.parse(line) as Record<string, string | number | boolean | null>;
    const tenor: Tenor = Number(row.tenorSecs) === 86_400 ? "24h" : "7d";
    const input: QuoteInput = {
      notionalMicro: BigInt(String(row.notional)),
      floorBps: Number(row.floorBps),
      stopBps: Number(row.stopBps),
      sigmaRv: BigInt(String(row.sigmaRv)),
      tenor,
      uLiab: BigInt(String(row.uLiab)),
      jFairOverrideMicro: row.jOverride === null ? null : BigInt(String(row.jOverride)),
      lambdaPerYear: BigInt(String(row.lambda)),
      muExcessPer1kMicro: BigInt(String(row.mu)),
      weekendGapPer1kMicro: BigInt(String(row.weekend)),
      spansClosedSession: Boolean(row.spans),
      side: String(row.side) as Side,
    };
    const q = quote(input);
    const pairs: [bigint, bigint, string][] = [
      [q.sigmaEff, BigInt(String(row.sigmaEff)), "sigmaEff"],
      [q.bsRvMicro, BigInt(String(row.bsRv)), "bsRv"],
      [q.bsEffMicro, BigInt(String(row.bsEff)), "bsEff"],
      [q.jFairMicro, BigInt(String(row.jFair)), "jFair"],
      [q.fairMicro, BigInt(String(row.fair)), "fair"],
      [q.chargedMicro, BigInt(String(row.charged)), "charged"],
      [q.edgeMicro, BigInt(String(row.edge)), "edge"],
      [q.premiumMicro, BigInt(String(row.premium)), "premium"],
      [q.floorMicro, BigInt(String(row.floor)), "floor"],
      [q.fundingReserveMicro, BigInt(String(row.reserve)), "reserve"],
      [q.pMinMicro, BigInt(String(row.pMin)), "pMin"],
    ];
    for (const [got, want, name] of pairs) {
      assert.ok(withinHalfPercent(got, want), `${row.label} ${name} ts=${got} rust=${want}`);
    }
  }
});
