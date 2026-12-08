/**
 * Fixed-point pricing. Same operations as crates/kevlar-math: 1e12 rates,
 * USDC atoms for cash, Abramowitz-Stegun 26.2.17, 365-day year.
 * Division truncates toward zero, matching Rust i128.
 */

export const SCALE = 1_000_000_000_000n;
export const MICRO = 1_000_000n;
const CENT = 10_000n;
const SECONDS_PER_YEAR = 365n * 24n * 60n * 60n;
const LN2 = 693_147_180_560n;
const SQRT_2PI = 2_506_628_238_084n;
const B0 = 231_641_900_000n;
const B1 = 319_381_530_000n;
const B2 = -356_563_782_000n;
const B3 = 1_781_477_937_000n;
const B4 = -1_821_255_978_000n;
const B5 = 1_330_274_429_000n;

export const ALPHA_TAIL = SCALE / 10n;
export const BETA_UTIL = SCALE / 4n;
export const STOP_BPS = 3_500;
export const GAP_BUFFER_BPS = 500;
export const MAX_SLIPPAGE_BPS = 200;
export const FUNDING_APR_BPS = 1_500;
export const TAIL_LIABILITY_BPS = 3_000;
export const LOG_RETURN_CLAMP = 150_000_000_000n;
export const SINGLE_MARKET_BPS = 3_500;
export const EQUITY_BUCKET_BPS = 4_000;
export const CRYPTO_BUCKET_BPS = 5_000;
export const FX_BUCKET_BPS = 5_000;
export const GLOBAL_BPS = 7_500;

export type Bucket = "crypto" | "equity" | "fx";
export type Side = "long" | "short";
export type Tenor = "24h" | "7d";

export interface Quote {
  sigmaEff: bigint;
  bsRvMicro: bigint;
  bsEffMicro: bigint;
  jFairMicro: bigint;
  fairMicro: bigint;
  chargedMicro: bigint;
  edgeMicro: bigint;
  premiumMicro: bigint;
  floorMicro: bigint;
  fundingReserveMicro: bigint;
  pMinMicro: bigint;
}

export interface QuoteInput {
  notionalMicro: bigint;
  floorBps: number;
  stopBps: number;
  sigmaRv: bigint;
  tenor: Tenor;
  uLiab: bigint;
  jFairOverrideMicro?: bigint | null;
  lambdaPerYear: bigint;
  muExcessPer1kMicro: bigint;
  weekendGapPer1kMicro: bigint;
  spansClosedSession: boolean;
  side: Side;
}

export function tenorSeconds(tenor: Tenor): bigint {
  return tenor === "24h" ? 86_400n : 7n * 86_400n;
}

function mul(a: bigint, b: bigint): bigint {
  return (a * b) / SCALE;
}

function div(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new Error("domain");
  return (a * SCALE) / b;
}

function mulMicroByRatio(amount: bigint, num: bigint, den: bigint): bigint {
  return (amount * num) / den;
}

function isqrt(n: bigint): bigint {
  if (n <= 0n) return 0n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

function sqrtScaled(a: bigint): bigint {
  if (a < 0n) throw new Error("domain");
  if (a === 0n) return 0n;
  return isqrt(a * SCALE);
}

export function expScaled(x: bigint): bigint {
  if (x > 40n * SCALE) return 40n * SCALE;
  if (x < -40n * SCALE) return 0n;
  let n = x / LN2;
  let r = x - n * LN2;
  const half = LN2 / 2n;
  if (r > half) {
    r -= LN2;
    n += 1n;
  } else if (r < -half) {
    r += LN2;
    n -= 1n;
  }
  let term = SCALE;
  let sum = SCALE;
  let k = 1n;
  while (k < 40n) {
    term = (term * r) / SCALE / k;
    if (term === 0n) break;
    sum += term;
    k += 1n;
  }
  if (n >= 0n) return sum << n;
  return sum >> -n;
}

export function lnScaled(x: bigint): bigint {
  if (x <= 0n) throw new Error("domain");
  let v = x;
  let exp2 = 0n;
  while (v >= 2n * SCALE) {
    v /= 2n;
    exp2 += 1n;
  }
  while (v < SCALE) {
    v *= 2n;
    exp2 -= 1n;
  }
  const z = div(v - SCALE, v + SCALE);
  const z2 = mul(z, z);
  let term = z;
  let sum = z;
  let k = 1n;
  while (k < 30n) {
    term = mul(term, z2);
    if (term === 0n) break;
    sum += term / (2n * k + 1n);
    k += 1n;
  }
  return sum * 2n + exp2 * LN2;
}

function lnRatio(a: bigint, b: bigint): bigint {
  if (a <= 0n || b <= 0n) throw new Error("domain");
  return lnScaled(a) - lnScaled(b);
}

/** Abramowitz-Stegun 26.2.17. Argument and result are 1e12-scaled. */
export function ncdf(x: bigint): bigint {
  if (x < 0n) return SCALE - ncdf(-x);
  if (x > 8n * SCALE) return SCALE;
  const t = div(SCALE, SCALE + mul(B0, x));
  let inner = mul(t, B5);
  inner = mul(t, B4 + inner);
  inner = mul(t, B3 + inner);
  inner = mul(t, B2 + inner);
  const poly = mul(t, B1 + inner);
  const x2 = mul(x, x);
  const phi = div(expScaled(-(x2 / 2n)), SQRT_2PI);
  return SCALE - mul(phi, poly);
}

export function sigmaEff(sigmaRv: bigint, uLiab: bigint): bigint {
  const u2 = mul(uLiab, uLiab);
  const util = SCALE + mul(BETA_UTIL, u2);
  const tail = SCALE + ALPHA_TAIL;
  return mul(mul(sigmaRv, tail), util);
}

export function fundingReserveMicro(notionalMicro: bigint, seconds: bigint): bigint {
  return (notionalMicro * BigInt(FUNDING_APR_BPS) * seconds) / (10_000n * SECONDS_PER_YEAR);
}

export function floorMicro(notionalMicro: bigint, floorBps: number): bigint {
  return (notionalMicro * BigInt(floorBps)) / 10_000n;
}

export function liabilityBps(floorBps: number, stopBps: number): number {
  if (stopBps <= floorBps) throw new Error("domain");
  return stopBps - floorBps + GAP_BUFFER_BPS;
}

export function tailLiabilityMicro(notionalMicro: bigint, floorBps: number, stopBps = STOP_BPS): bigint {
  return (notionalMicro * BigInt(liabilityBps(floorBps, stopBps))) / 10_000n;
}

export function riskNotional(notionalMicro: bigint, floorBps: number, stopBps = STOP_BPS): bigint {
  return (notionalMicro * BigInt(liabilityBps(floorBps, stopBps))) / BigInt(TAIL_LIABILITY_BPS);
}

export function priceWithinBps(price: bigint, mark: bigint, bps: number): boolean {
  if (price <= 0n || mark <= 0n || bps > 10_000) return false;
  const lo = (mark * BigInt(10_000 - bps)) / 10_000n;
  const hi = (mark * BigInt(10_000 + bps)) / 10_000n;
  return price >= lo && price <= hi;
}

export function pMinMicro(notionalMicro: bigint, tenor: Tenor): bigint {
  const per = tenor === "24h" ? 750_000n : 2_000_000n;
  return (notionalMicro * per) / (1_000n * MICRO);
}

export function utilization(globalG: bigint, vaultAssets: bigint): bigint {
  if (vaultAssets === 0n) throw new Error("domain");
  const denom = (vaultAssets * BigInt(GLOBAL_BPS)) / 10_000n;
  if (denom === 0n) throw new Error("domain");
  return (globalG * SCALE) / denom;
}

export function jumpFairMicro(
  notionalMicro: bigint,
  floorBps: number,
  stopBps: number,
  seconds: bigint,
  lambdaPerYear: bigint,
  muExcessPer1kMicro: bigint,
  weekendGapPer1kMicro: bigint,
  spansClosedSession: boolean,
): bigint {
  if (stopBps <= floorBps || lambdaPerYear < 0n || muExcessPer1kMicro < 0n) {
    throw new Error("domain");
  }
  const notional = notionalMicro;
  const width = (notional * BigInt(stopBps - floorBps)) / 10_000n;
  const mu = (notional * muExcessPer1kMicro) / (1_000n * MICRO);
  let expected = 0n;
  if (mu !== 0n) {
    const ratio = -div(width, mu);
    const e = expScaled(ratio);
    expected = mul(mu, SCALE - e);
  }
  const t = div(seconds, SECONDS_PER_YEAR);
  let j = mul(mul(lambdaPerYear, t), expected);
  if (spansClosedSession && weekendGapPer1kMicro > 0n) {
    j += (notional * weekendGapPer1kMicro) / (1_000n * MICRO);
  }
  const bound = mul(mul(lambdaPerYear, t), width);
  if (j < 0n || (weekendGapPer1kMicro === 0n && j > bound + 1n)) throw new Error("domain");
  return j;
}

function d1d2(s: bigint, k: bigint, t: bigint, sigma: bigint): [bigint, bigint] {
  const vol = mul(sigma, sqrtScaled(t));
  if (vol === 0n) throw new Error("domain");
  const variance = mul(mul(sigma, sigma), t);
  const num = lnRatio(s, k) + variance / 2n;
  const d1 = div(num, vol);
  return [d1, d1 - vol];
}

export function bsPut(s: bigint, k: bigint, t: bigint, sigma: bigint): bigint {
  if (s <= 0n || k <= 0n) throw new Error("domain");
  if (t <= 0n || sigma <= 0n) return k - s > 0n ? k - s : 0n;
  const [d1, d2] = d1d2(s, k, t, sigma);
  const nd1 = ncdf(-d1);
  const nd2 = ncdf(-d2);
  return mul(k, nd2) - mul(s, nd1);
}

export function bsCall(s: bigint, k: bigint, t: bigint, sigma: bigint): bigint {
  if (s <= 0n || k <= 0n) throw new Error("domain");
  if (t <= 0n || sigma <= 0n) return s - k > 0n ? s - k : 0n;
  const [d1, d2] = d1d2(s, k, t, sigma);
  return mul(s, ncdf(d1)) - mul(k, ncdf(d2));
}

export function spreadMicro(
  notionalMicro: bigint,
  floorBps: number,
  stopBps: number,
  seconds: bigint,
  sigma: bigint,
  side: Side,
): bigint {
  const s = notionalMicro;
  const k1Bps = side === "long" ? 10_000 - floorBps : 10_000 + floorBps;
  const k2Bps = side === "long" ? 10_000 - stopBps : 10_000 + stopBps;
  const k1 = (s * BigInt(k1Bps)) / 10_000n;
  const k2 = (s * BigInt(k2Bps)) / 10_000n;
  const t = div(seconds, SECONDS_PER_YEAR);
  const price = side === "long" ? bsPut(s, k1, t, sigma) - bsPut(s, k2, t, sigma) : bsCall(s, k1, t, sigma) - bsCall(s, k2, t, sigma);
  return price < 0n ? 0n : price;
}

export function quote(input: QuoteInput): Quote {
  if (input.notionalMicro === 0n || input.stopBps <= input.floorBps) throw new Error("domain");
  const sigma = sigmaEff(input.sigmaRv, input.uLiab);
  const seconds = tenorSeconds(input.tenor);
  const j =
    input.jFairOverrideMicro === undefined || input.jFairOverrideMicro === null
      ? jumpFairMicro(
          input.notionalMicro,
          input.floorBps,
          input.stopBps,
          seconds,
          input.lambdaPerYear,
          input.muExcessPer1kMicro,
          input.weekendGapPer1kMicro,
          input.spansClosedSession,
        )
      : input.jFairOverrideMicro;
  const bsRv = spreadMicro(input.notionalMicro, input.floorBps, input.stopBps, seconds, input.sigmaRv, input.side);
  const bsEff = spreadMicro(input.notionalMicro, input.floorBps, input.stopBps, seconds, sigma, input.side);
  const fair = bsRv + j;
  const loaded = bsEff + mulMicroByRatio(j, 120n, 100n);
  const pMin = pMinMicro(input.notionalMicro, input.tenor);
  const charged = loaded > pMin ? loaded : pMin;
  return {
    sigmaEff: sigma,
    bsRvMicro: bsRv,
    bsEffMicro: bsEff,
    jFairMicro: j,
    fairMicro: fair,
    chargedMicro: charged,
    edgeMicro: charged - fair,
    premiumMicro: charged,
    floorMicro: floorMicro(input.notionalMicro, input.floorBps),
    fundingReserveMicro: fundingReserveMicro(input.notionalMicro, seconds),
    pMinMicro: pMin,
  };
}

export class VolAcc {
  prev = 0n;
  n = 0;
  sumSq = 0n;

  push(price: bigint): void {
    if (price === 0n) return;
    if (this.prev !== 0n) {
      const r = logReturn(this.prev, price);
      this.sumSq += mul(r, r);
      this.n += 1;
    }
    this.prev = price;
  }

  finish(): bigint | null {
    if (this.n < 24) return null;
    const meanSq = this.sumSq / BigInt(this.n);
    const hourly = sqrtScaled(meanSq);
    const periods = SCALE * 24n * 365n;
    return mul(hourly, sqrtScaled(periods));
  }
}

export function realizedVol(logReturns: bigint[]): bigint | null {
  if (logReturns.length < 24) return null;
  let sumSq = 0n;
  for (const r of logReturns) sumSq += mul(r, r);
  const meanSq = sumSq / BigInt(logReturns.length);
  const hourly = sqrtScaled(meanSq);
  return mul(hourly, sqrtScaled(SCALE * 24n * 365n));
}

export function clampVol(sigma: bigint, bucket: Bucket): bigint {
  const bands: Record<Bucket, [bigint, bigint]> = {
    crypto: [250_000_000_000n, 2_000_000_000_000n],
    equity: [200_000_000_000n, 1_500_000_000_000n],
    fx: [150_000_000_000n, 1_000_000_000_000n],
  };
  const [lo, hi] = bands[bucket];
  if (sigma < lo) return lo;
  if (sigma > hi) return hi;
  return sigma;
}

export function clampPrice(prev: bigint, next: bigint): bigint {
  if (prev === 0n || next === 0n) return next;
  const r = lnRatio(next, prev);
  const clamped = r < -LOG_RETURN_CLAMP ? -LOG_RETURN_CLAMP : r > LOG_RETURN_CLAMP ? LOG_RETURN_CLAMP : r;
  if (clamped === r) return next;
  const scaled = mul(prev, expScaled(clamped));
  if (scaled <= 0n) throw new Error("domain");
  return scaled;
}

export function logReturn(prev: bigint, next: bigint): bigint {
  if (prev === 0n || next === 0n) throw new Error("domain");
  return lnRatio(next, prev);
}

export function realizedPnl(side: Side, baseLots: bigint, pOpen: bigint, pClose: bigint): bigint {
  const dir = side === "long" ? 1n : -1n;
  return dir * baseLots * (pClose - pOpen);
}

export function fundingPaid(side: Side, baseLots: bigint, cumOpen: bigint, cumClose: bigint): bigint {
  const dir = side === "long" ? 1n : -1n;
  return dir * baseLots * (cumClose - cumOpen);
}

export interface Payout {
  userMicro: bigint;
  vaultPnlMicro: bigint;
  bountyMicro: bigint;
  unusedReserveMicro: bigint;
}

export function settlePayout(floor: bigint, reserve: bigint, pnl: bigint, funding: bigint, bountyCap: bigint): Payout {
  let bounty = bountyCap < reserve ? bountyCap : reserve;
  if (bounty < 0n) bounty = 0n;
  const afterBounty = reserve - bounty;
  const fundingPos = funding > 0n ? funding : 0n;
  const fromReserve = fundingPos < afterBounty ? fundingPos : afterBounty;
  const fromFloor = fundingPos - fromReserve;
  const received = funding < 0n ? -funding : 0n;
  const userI = floor + pnl - fromFloor + received;
  if (userI > 0xffff_ffff_ffff_ffffn) throw new Error("overflow");
  const userFromFloor = userI > 0n ? userI : 0n;
  const unused = afterBounty - fromReserve;
  if (unused < 0n) throw new Error("overflow");
  return {
    userMicro: userFromFloor + unused,
    vaultPnlMicro: userI < 0n ? userI : 0n,
    bountyMicro: bounty,
    unusedReserveMicro: unused,
  };
}

export type CapReject = "maxPosition" | "singleMarket" | "bucket" | "global" | "emptyVault";

function exceeds(g: bigint, vault: bigint, bps: number): boolean {
  return g * 10_000n > vault * BigInt(bps);
}

export function checkCaps(
  vaultAssets: bigint,
  maxPosition: bigint,
  notional: bigint,
  newMarketG: bigint,
  bucket: Bucket,
  bucketGAfter: bigint,
  globalGAfter: bigint,
): CapReject | null {
  if (vaultAssets === 0n) return "emptyVault";
  if (notional > maxPosition) return "maxPosition";
  if (exceeds(newMarketG, vaultAssets, SINGLE_MARKET_BPS)) return "singleMarket";
  const bucketBps = bucket === "crypto" ? CRYPTO_BUCKET_BPS : bucket === "equity" ? EQUITY_BUCKET_BPS : FX_BUCKET_BPS;
  if (exceeds(bucketGAfter, vaultAssets, bucketBps)) return "bucket";
  if (exceeds(globalGAfter, vaultAssets, GLOBAL_BPS)) return "global";
  return null;
}

export function newGross(longOi: bigint, shortOi: bigint, side: Side, notional: bigint): { long: bigint; short: bigint; gross: bigint } {
  const long = side === "long" ? longOi + notional : longOi;
  const short = side === "short" ? shortOi + notional : shortOi;
  return { long, short, gross: long > short ? long : short };
}

const CRYPTO = ["SOL", "BTC", "ETH", "WETH", "WBTC", "BONK", "WIF", "JUP", "PYTH", "JTO", "RNDR", "LINK", "DOGE", "AVAX", "SUI", "APT", "ARB", "OP"];
const EQUITY = ["NVDA", "TSLA", "AAPL", "AMZN", "MSFT", "GOOGL", "GOOG", "META", "AMD", "COIN", "ANT", "NFLX", "AVGO", "PLTR", "MSTR", "HOOD"];
const FX = ["EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "USDCHF"];

export function bucketOfSymbol(symbol: string): Bucket | null {
  const sym = symbol.replace(/\0+$/, "").trim();
  if (CRYPTO.includes(sym)) return "crypto";
  if (EQUITY.includes(sym)) return "equity";
  if (FX.includes(sym)) return "fx";
  return null;
}

/** US cash session approximated as 14:30–21:00 UTC, Monday–Friday. */
export function equitySessionOpen(unix: bigint): boolean {
  if (unix < 0n) return false;
  const day = unix / 86_400n;
  const weekday = ((day + 4n) % 7n + 7n) % 7n;
  if (weekday === 0n || weekday === 6n) return false;
  const sec = ((unix % 86_400n) + 86_400n) % 86_400n;
  return sec >= 14n * 3600n + 30n * 60n && sec < 21n * 3600n;
}

export function spansClosedSession(startUnix: bigint, endUnix: bigint, bucket: Bucket): boolean {
  if (bucket !== "equity" || endUnix <= startUnix) return false;
  let t = startUnix;
  const step = 3600n;
  while (t < endUnix) {
    if (!equitySessionOpen(t)) return true;
    t += step;
  }
  return !equitySessionOpen(endUnix - 1n);
}

const U64_MAX = (1n << 64n) - 1n;

export function marginTopUp(effectiveCollateral: bigint, initialMargin: bigint, maxLeverage: bigint): bigint {
  if (maxLeverage <= 2n || initialMargin === 0n) return 0n;
  const required = (initialMargin * maxLeverage) / 2n;
  if (effectiveCollateral >= required) return 0n;
  const gap = required - effectiveCollateral;
  return gap > U64_MAX ? U64_MAX : gap;
}

export interface LevTier {
  upperBound: bigint;
  maxLeverage: bigint;
}

export function leverageForSize(tiers: readonly LevTier[], size: bigint): bigint {
  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i];
    if (!tier || tier.upperBound === 0n) continue;
    if (size <= tier.upperBound) {
      const here = tier.maxLeverage < 1n ? 1n : tier.maxLeverage;
      if (i === 0) return here;
      const prev = tiers[i - 1];
      if (!prev || prev.upperBound === 0n) return here;
      const prevLev = prev.maxLeverage < 1n ? 1n : prev.maxLeverage;
      return interpolateLeverage(prev.upperBound, prevLev, tier.upperBound, here, size);
    }
  }
  return 1n;
}

function interpolateLeverage(x1: bigint, y1: bigint, x2: bigint, y2: bigint, x: bigint): bigint {
  if (x1 >= x2 || y1 === y2 || x <= x1) return y1 < 1n ? 1n : y1;
  if (x >= x2) return y2 < 1n ? 1n : y2;
  const y = y1 + ((y2 - y1) * (x - x1)) / (x2 - x1);
  return y < 1n ? 1n : y;
}

export function cents(micro: bigint): bigint {
  if (micro >= 0n) return (micro + CENT / 2n) / CENT;
  return (micro - CENT / 2n) / CENT;
}

export function roundMilli(scaled: bigint): bigint {
  return (scaled * 1000n + SCALE / 2n) / SCALE;
}
