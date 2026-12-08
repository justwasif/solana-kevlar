import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { statQuote, type Bar } from "../lib/candles.ts";
import { detectWicks } from "../lib/wicks.ts";

function bar(t: number, o: number, h: number, l: number, c: number): Bar {
  return { t, o, h, l, c };
}

const DAY = 24 * 3600;

describe("detectWicks", () => {
  it("keeps a drop that trades back to the entry open inside the tenor", () => {
    const bars = [
      bar(0, 100, 100, 100, 100),
      bar(3600, 100, 101, 80, 90),
      bar(7200, 90, 102, 89, 101),
    ];
    const found = detectWicks(bars, { drawdown: 0.1, tenorSec: DAY });
    assert.equal(found.length, 1);
    const wick = found[0];
    assert.ok(wick);
    assert.equal(wick.entry, 100);
    assert.equal(wick.low, 80);
    assert.equal(wick.settle, 101);
    assert.ok(Math.abs(wick.drawdown - 0.2) < 1e-9);
    assert.equal(wick.path.length, 3);
  });

  it("ignores a dip that never reaches the threshold", () => {
    const bars = [
      bar(0, 100, 100, 96, 99),
      bar(3600, 99, 101, 95, 100),
    ];
    assert.equal(detectWicks(bars, { drawdown: 0.1, tenorSec: DAY }).length, 0);
  });

  it("ignores a crash that does not recover before the tenor ends", () => {
    const bars = [
      bar(0, 100, 101, 99, 100),
      bar(3600, 72, 73, 70, 71),
      bar(7200, 71, 74, 70, 72),
      bar(DAY + 10, 72, 130, 71, 120),
    ];
    assert.equal(detectWicks(bars, { drawdown: 0.1, tenorSec: DAY }).length, 0);
  });

  it("keeps the deeper window when two starts sit inside six hours", () => {
    const bars = [
      bar(0, 100, 100, 88, 90),
      bar(3600, 90, 101, 89, 100),
      bar(7200, 100, 100, 70, 80),
      bar(10800, 80, 110, 79, 105),
    ];
    const found = detectWicks(bars, { drawdown: 0.1, tenorSec: DAY, limit: 8 });
    assert.equal(found.length, 1);
    assert.equal(found[0]?.low, 70);
  });
});

describe("statQuote", () => {
  it("turns a marketStatsV2 percent into a fraction and a day-over-day change", () => {
    const quote = statQuote(59.78, 61.22, 10.257611241217798);
    assert.ok(quote.change24h != null && Math.abs(quote.change24h - (59.78 - 61.22) / 61.22) < 1e-12);
    assert.ok(quote.fundingApr != null && Math.abs(quote.fundingApr - 0.10257611241217798) < 1e-12);
    assert.equal(statQuote(0, 1, 10).change24h, null);
    assert.equal(statQuote(1, 1, Number.NaN).fundingApr, null);
  });
});
