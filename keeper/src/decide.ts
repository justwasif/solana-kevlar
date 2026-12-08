import { equitySessionOpen } from "@kevlar/sdk";

export const HOUR_GAP_SECS = 3300n;
export const STOP_BPS_DEFAULT = 3500;
export const STATUS_OPEN = 1;

export interface MarketSnap {
  symbol: string;
  bucket: number;
  market: string;
  volLastTs: bigint;
  markQpl: bigint;
}

export interface PositionSnap {
  address: string;
  status: number;
  side: number;
  market: string;
  pOpen: bigint;
  stopBps: number;
  expiryTs: bigint;
  nonce: bigint;
}

export interface CrankPlan {
  hourly: MarketSnap[];
  gaps: MarketSnap[];
  settles: PositionSnap[];
  tails: PositionSnap[];
}

/** Bucket 1 is equity, matching the program. */
export function decide(now: bigint, markets: MarketSnap[], positions: PositionSnap[]): CrankPlan {
  const hourly = markets.filter((m) => {
    const due = m.volLastTs === 0n || now - m.volLastTs >= HOUR_GAP_SECS;
    if (!due) return false;
    if (m.bucket === 1 && !equitySessionOpen(now)) return false;
    return true;
  });
  const gaps = markets.filter((m) => m.bucket === 1 && gapWindow(now));
  const open = positions.filter((p) => p.status === STATUS_OPEN);
  const byMarket = new Map(markets.map((m) => [m.market, m]));
  const tails = open.filter((p) => {
    const m = byMarket.get(p.market);
    return m !== undefined && m.markQpl > 0n && tailHit(p.side, m.markQpl, p.pOpen, p.stopBps);
  });
  const tailed = new Set(tails.map((p) => p.address));
  const settles = open.filter((p) => now >= p.expiryTs && !tailed.has(p.address));
  return { hourly, gaps, settles, tails };
}

export function tailHit(side: number, markQpl: bigint, pOpen: bigint, stopBps: number): boolean {
  const mark = markQpl * 10_000n;
  if (side === 0) return mark <= pOpen * BigInt(10_000 - stopBps);
  return mark >= pOpen * BigInt(10_000 + stopBps);
}

function gapWindow(now: bigint): boolean {
  if (now < 0n) return false;
  const day = now / 86_400n;
  const weekday = ((day + 4n) % 7n + 7n) % 7n;
  const sec = ((now % 86_400n) + 86_400n) % 86_400n;
  if (weekday === 5n && sec >= 21n * 3600n) return true;
  return equitySessionOpen(now);
}
