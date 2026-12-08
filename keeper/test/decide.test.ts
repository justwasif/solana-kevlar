import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, tailHit } from "../src/decide.ts";

const SESSION = 1_704_726_000n;

test("hourly is due on an empty buffer and after 3300s", () => {
  const markets = [
    { symbol: "SOL", bucket: 0, market: "m1", volLastTs: 0n, markQpl: 100n },
    { symbol: "NVDA", bucket: 1, market: "m2", volLastTs: SESSION, markQpl: 100n },
  ];
  const early = decide(SESSION + 10n, markets, []);
  assert.deepEqual(early.hourly.map((m) => m.symbol), ["SOL"]);
  const later = decide(SESSION + 3300n, markets, []);
  assert.deepEqual(later.hourly.map((m) => m.symbol).sort(), ["NVDA", "SOL"]);
});

test("equity hourly waits for the cash session", () => {
  const saturday = 1_705_158_000n;
  const markets = [{ symbol: "NVDA", bucket: 1, market: "m2", volLastTs: 0n, markQpl: 100n }];
  assert.equal(decide(saturday, markets, []).hourly.length, 0);
  assert.equal(decide(SESSION, markets, []).hourly.length, 1);
});

test("settle at expiry and tail on a 35% breach, tail preferred", () => {
  const open = {
    address: "p1",
    status: 1,
    side: 0,
    market: "m1",
    pOpen: 1_000_000n,
    stopBps: 3500,
    expiryTs: SESSION + 86_400n,
    nonce: 1n,
  };
  const markets = [{ symbol: "SOL", bucket: 0, market: "m1", volLastTs: SESSION, markQpl: 1_000_000n }];
  assert.equal(decide(SESSION, markets, [open]).settles.length, 0);
  assert.equal(decide(SESSION + 90_000n, markets, [open]).settles.length, 1);
  const crashed = [{ ...markets[0], markQpl: 600_000n }];
  const both = decide(SESSION + 90_000n, crashed, [open]);
  assert.equal(both.tails.length, 1);
  assert.equal(both.settles.length, 0);
  assert.equal(tailHit(0, 650_000n, 1_000_000n, 3500), true);
  assert.equal(tailHit(0, 660_000n, 1_000_000n, 3500), false);
  assert.equal(tailHit(1, 1_350_000n, 1_000_000n, 3500), true);
});
