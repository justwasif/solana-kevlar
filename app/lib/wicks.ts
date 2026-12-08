import type { Bar } from "./candles.ts";

export interface Wick {
  entryTs: number;
  expiryTs: number;
  entry: number;
  low: number;
  lowTs: number;
  settle: number;
  settleTs: number;
  /** (entry − low) / entry. */
  drawdown: number;
  /** Hourly bars from the entry bar through the settlement bar. */
  path: Bar[];
}

export interface WickQuery {
  /** Minimum drawdown as a fraction (0.10 = 10%). */
  drawdown: number;
  /** Tenor in seconds. Recovery and settlement are both inside this window. */
  tenorSec: number;
  limit?: number;
}

/**
 * A wick is a long's path: mark falls more than `drawdown` from the entry
 * bar's open, then trades back to that open before the tenor ends.
 * Settlement is the close of the last bar inside the tenor, not the rebound high.
 * Windows that start within six hours of an already chosen wick are skipped.
 */
export function detectWicks(bars: Bar[], query: WickQuery): Wick[] {
  if (!(query.drawdown > 0) || !(query.tenorSec > 0)) return [];
  const found: Wick[] = [];
  for (let i = 0; i < bars.length; i++) {
    const entryBar = bars[i];
    if (!entryBar || !(entryBar.o > 0)) continue;
    const entry = entryBar.o;
    const expiryTs = entryBar.t + query.tenorSec;
    let low = entry;
    let lowTs = entryBar.t;
    let lowIndex = i;
    let settle = entryBar.c;
    let settleTs = entryBar.t;
    let settleIndex = i;
    for (let j = i; j < bars.length; j++) {
      const bar = bars[j];
      if (!bar || bar.t > expiryTs) break;
      if (bar.l < low) {
        low = bar.l;
        lowTs = bar.t;
        lowIndex = j;
      }
      settle = bar.c;
      settleTs = bar.t;
      settleIndex = j;
    }
    const drawdown = (entry - low) / entry;
    if (!(drawdown > query.drawdown)) continue;
    let recovered = false;
    for (let j = lowIndex; j <= settleIndex; j++) {
      const bar = bars[j];
      if (!bar) continue;
      if (bar.h >= entry || bar.c >= entry) {
        recovered = true;
        break;
      }
    }
    if (!recovered) continue;
    found.push({
      entryTs: entryBar.t,
      expiryTs,
      entry,
      low,
      lowTs,
      settle,
      settleTs,
      drawdown,
      path: bars.slice(i, settleIndex + 1),
    });
  }
  found.sort((a, b) => b.drawdown - a.drawdown);
  const picked: Wick[] = [];
  const gap = 6 * 3600;
  for (const wick of found) {
    if (picked.some((prev) => Math.abs(prev.entryTs - wick.entryTs) < gap)) continue;
    picked.push(wick);
    if (picked.length >= (query.limit ?? 8)) break;
  }
  return picked;
}
