import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { kevlarFloorPnl, modeledApy, stopLossAtWick, worstCaseFraction } from "../lib/pnl.ts";

describe("stopLossAtWick", () => {
  it("liquidates a 10× long when the wick runs through the posted margin", () => {
    const result = stopLossAtWick(100, 80, 0.1, 1000, 10);
    assert.equal(result.notional, 10_000);
    assert.equal(result.stopped, true);
    assert.equal(result.rawPnl, -2000);
    assert.equal(result.liquidated, true);
    assert.equal(result.pnl, -1000);
    assert.equal(result.fill, 80);
  });

  it("does not mark a shallow dip as a stop", () => {
    const result = stopLossAtWick(100, 95, 0.1, 1000, 10);
    assert.equal(result.stopped, false);
    assert.equal(result.liquidated, false);
    assert.equal(result.pnl, -500);
  });
});

describe("kevlarFloorPnl", () => {
  it("keeps a profit after the premium", () => {
    const result = kevlarFloorPnl(100, 105, 10_000, 1000, 50);
    assert.equal(result.realized, 500);
    assert.equal(result.floor, 1000);
    assert.equal(result.retained, 500);
    assert.equal(result.net, 450);
  });

  it("caps a crash at the floor and still subtracts the premium", () => {
    const result = kevlarFloorPnl(100, 70, 10_000, 1000, 50);
    assert.equal(result.realized, -3000);
    assert.equal(result.retained, -1000);
    assert.equal(result.net, -1050);
  });
});

describe("vault formulas", () => {
  it("turns weekly edge into an annualized rate", () => {
    const apy = modeledApy(1, 100);
    assert.ok(apy !== null);
    assert.ok(Math.abs(apy - ((1.01) ** 52 - 1)) < 1e-12);
    assert.equal(modeledApy(1, 0), null);
  });

  it("prices the 30% tail as a fraction of vault assets", () => {
    assert.equal(worstCaseFraction(35, 100), 0.105);
    assert.equal(worstCaseFraction(-1, 100), null);
  });
});
