/**
 * Hero comparison on a long.
 * Stop-loss: 10×, posted collateral, filled at the wick low (through the stop).
 * Loss cannot exceed the collateral once the account is liquidated.
 * Kevlar: linear perp on the same notional, loss capped at floor F, premium paid up front.
 * Settlement uses the expiry close. Net is retained PnL minus the premium.
 */

export interface StopLossResult {
  entry: number;
  fill: number;
  leverage: number;
  collateral: number;
  notional: number;
  rawPnl: number;
  pnl: number;
  liquidated: boolean;
  /** True when the wick traded through the stop. */
  stopped: boolean;
}

export function stopLossAtWick(
  entry: number,
  wickLow: number,
  stopFrac = 0.1,
  collateral = 1000,
  leverage = 10,
): StopLossResult {
  if (!(entry > 0) || !(wickLow > 0) || !(collateral > 0) || !(leverage > 0)) {
    throw new Error("domain");
  }
  const notional = collateral * leverage;
  const stopPx = entry * (1 - stopFrac);
  const stopped = wickLow <= stopPx;
  const fill = stopped ? wickLow : wickLow;
  const rawPnl = (notional * (fill - entry)) / entry;
  const liquidated = rawPnl <= -collateral;
  return {
    entry,
    fill,
    leverage,
    collateral,
    notional,
    rawPnl,
    pnl: liquidated ? -collateral : rawPnl,
    liquidated,
    stopped,
  };
}

export interface KevlarPnl {
  entry: number;
  settle: number;
  notional: number;
  floor: number;
  premium: number;
  realized: number;
  /** max(−F, realized). The floor is the most the trader loses before premium. */
  retained: number;
  net: number;
}

export function kevlarFloorPnl(
  entry: number,
  settle: number,
  notional: number,
  floorBps: number,
  premium: number,
): KevlarPnl {
  if (!(entry > 0) || !(settle > 0) || !(notional > 0) || floorBps <= 0) throw new Error("domain");
  const realized = (notional * (settle - entry)) / entry;
  const floor = (notional * floorBps) / 10_000;
  const retained = Math.max(-floor, realized);
  return { entry, settle, notional, floor, premium, realized, retained, net: retained - premium };
}

/** APY = (1 + WeeklyEdge / V) ^ 52 − 1. WeeklyEdge and V are the same unit. */
export function modeledApy(weeklyEdge: number, vault: number): number | null {
  if (!(vault > 0) || !Number.isFinite(weeklyEdge)) return null;
  return (1 + weeklyEdge / vault) ** 52 - 1;
}

/** 0.30 of one-sided gross, as a fraction of vault assets. */
export function worstCaseFraction(gross: number, vault: number): number | null {
  if (!(vault > 0) || !(gross >= 0) || !Number.isFinite(gross)) return null;
  return (0.3 * gross) / vault;
}
