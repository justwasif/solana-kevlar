import type { Candle } from "@kevlar/sdk/phoenix";
import { SPEC_PRIORS } from "@kevlar/sdk/ids";
import { VolAcc, bucketOfSymbol, clampVol, type Bucket } from "@kevlar/sdk/pricing";

export interface Bar {
  /** Unix seconds. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export function barTime(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
}

function num(value: string | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Prefer Phoenix mark prints. Trade prints are the fallback. */
export function candleBar(candle: Candle): Bar | null {
  const o = num(candle.markOpen) || num(candle.open);
  const h = num(candle.markHigh) || num(candle.high);
  const l = num(candle.markLow) || num(candle.low);
  const c = num(candle.markClose) || num(candle.close);
  const t = barTime(candle.timestamp);
  if (!(o > 0) || !(h > 0) || !(l > 0) || !(c > 0) || !t) return null;
  return { t, o, h, l, c };
}

export function barsFrom(candles: Candle[]): Bar[] {
  return candles
    .map(candleBar)
    .filter((bar): bar is Bar => bar !== null)
    .sort((a, b) => a.t - b.t);
}

export function launchSigma(bucket: Bucket): bigint {
  if (bucket === "crypto") return SPEC_PRIORS.launchSigmaCrypto;
  if (bucket === "equity") return SPEC_PRIORS.launchSigmaEquity;
  return SPEC_PRIORS.launchSigmaFx;
}

export interface Realized {
  sigma: bigint;
  samples: number;
  source: "realized" | "launch-floor";
  bucket: Bucket | null;
}

/** Annualized σ from hourly mark closes. Fewer than 24 returns the launch floor. */
export function sigmaFromBars(symbol: string, bars: Bar[]): Realized {
  const bucket = bucketOfSymbol(symbol);
  const floor = bucket ? launchSigma(bucket) : SPEC_PRIORS.launchSigmaCrypto;
  const acc = new VolAcc();
  for (const bar of bars) {
    const price = BigInt(Math.round(bar.c * 1_000_000));
    if (price > 0n) acc.push(price);
  }
  const raw = acc.finish();
  if (!bucket || raw === null) {
    return { sigma: floor, samples: acc.n, source: "launch-floor", bucket };
  }
  return { sigma: clampVol(raw, bucket), samples: acc.n, source: "realized", bucket };
}

/** Last close versus the close nearest to 24h earlier. */
export function change24h(bars: Bar[]): number | null {
  if (bars.length < 2) return null;
  const last = bars[bars.length - 1];
  if (!last) return null;
  const target = last.t - 24 * 3600;
  let prev = bars[0];
  if (!prev) return null;
  for (const bar of bars) {
    if (bar.t <= target) prev = bar;
  }
  if (!(prev.c > 0) || prev.t === last.t) return null;
  return (last.c - prev.c) / prev.c;
}

/** Phoenix `fundingRatePercentage` is a percent per hour. */
export function fundingApr(hourlyPercent: number): number | null {
  if (!Number.isFinite(hourlyPercent)) return null;
  return (hourlyPercent / 100) * 24 * 365;
}

/**
 * One `marketStatsV2` row. `annualizedPercent` is already a percent (11.7 means 11.7% APR).
 * The returned funding APR is a fraction, matching `fundingApr`.
 */
export function statQuote(mark: number, prevDay: number, annualizedPercent: number): { change24h: number | null; fundingApr: number | null } {
  const change24h = mark > 0 && prevDay > 0 ? (mark - prevDay) / prevDay : null;
  const fundingApr = Number.isFinite(annualizedPercent) ? annualizedPercent / 100 : null;
  return { change24h, fundingApr };
}
