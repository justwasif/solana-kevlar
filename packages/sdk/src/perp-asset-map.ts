import { Connection, PublicKey } from "@solana/web3.js";
import { Reader } from "./codec.ts";
import { PERP_ASSET_MAP_MAINNET } from "./ids.ts";
import { symbolFrom } from "./codec.ts";

/** On-chain PerpAssetMap layout used by programs/kevlar/src/market_view.rs. */
const HEADER = 48;
const ENTRY = 1584;
const OFF_MARK_SLOT = 32;
const OFF_MARK_TICKS = 40;
const OFF_MARKET = 920;
const OFF_TICK = 952;
const OFF_ASSET_LO = 960;
const OFF_DECIMALS = 962;
const OFF_ASSET_HI = 964;
const OFF_MAX_LEV = 1040;
const OFF_CUM = 1328;
const OFF_TOMB = 1466;
const OFF_VARIANT = 1583;

export interface ListedMarket {
  symbol: string;
  assetId: number;
  markTicks: bigint;
  markSlot: bigint;
  tickSize: bigint;
  baseLotDecimals: number;
  cumFunding: bigint;
  maxLeverage: bigint;
  orderbook: PublicKey;
  index: number;
}

function u64(entry: Uint8Array, at: number): bigint {
  return new Reader(entry.subarray(at, at + 8)).u64();
}
function i64(entry: Uint8Array, at: number): bigint {
  return new Reader(entry.subarray(at, at + 8)).i64();
}
function u16(entry: Uint8Array, at: number): number {
  return new Reader(entry.subarray(at, at + 2)).u16();
}

export function decodePerpAssetMap(data: Uint8Array): ListedMarket[] {
  if (data.length < HEADER + ENTRY) return [];
  const slotsUsed = new Reader(data.subarray(32, 36)).u32();
  const out: ListedMarket[] = [];
  const n = Math.min(slotsUsed, 1024);
  for (let i = 0; i < n; i++) {
    const at = HEADER + i * ENTRY;
    if (at + ENTRY > data.length) break;
    const entry = data.subarray(at, at + ENTRY);
    if (entry[OFF_VARIANT] !== 0 || entry[OFF_TOMB] !== 0) continue;
    const symbol = symbolFrom(entry.subarray(0, 16));
    if (!symbol) continue;
    const assetId = u16(entry, OFF_ASSET_LO) | (u16(entry, OFF_ASSET_HI) << 16);
    out.push({
      symbol,
      assetId,
      markTicks: u64(entry, OFF_MARK_TICKS),
      markSlot: u64(entry, OFF_MARK_SLOT),
      tickSize: u64(entry, OFF_TICK),
      baseLotDecimals: new DataView(entry.buffer, entry.byteOffset + OFF_DECIMALS, 1).getInt8(0),
      cumFunding: i64(entry, OFF_CUM),
      maxLeverage: u64(entry, OFF_MAX_LEV),
      orderbook: new PublicKey(entry.subarray(OFF_MARKET, OFF_MARKET + 32)),
      index: i,
    });
  }
  return out;
}

export function findListed(data: Uint8Array, symbol: string): ListedMarket | undefined {
  return decodePerpAssetMap(data).find((m) => m.symbol === symbol);
}

const DEFAULT_ATTEMPTS = 4;
const DEFAULT_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Drop RPC URLs so a Helius key in the endpoint cannot land in a log. */
export function redactRpc(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/https?:\/\/\S+/g, "<rpc>");
}

/**
 * Read and decode the PerpAssetMap. Helius often takes 8–12s on this ~1.6 MB
 * account and sometimes drops the socket. Four tries, exponential backoff,
 * and a 20s cap on each try.
 */
export async function fetchPerpAssetMap(
  connection: Connection,
  address: PublicKey = PERP_ASSET_MAP_MAINNET,
  opts: { attempts?: number; timeoutMs?: number } = {},
): Promise<ListedMarket[]> {
  const attempts = opts.attempts ?? DEFAULT_ATTEMPTS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let last = "unknown";
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(400 * 3 ** (i - 1));
    try {
      const account = await Promise.race([
        connection.getAccountInfo(address, "confirmed"),
        sleep(timeoutMs).then(() => {
          throw new Error(`timeout after ${timeoutMs}ms`);
        }),
      ]);
      if (!account) throw new Error("perp asset map missing");
      return decodePerpAssetMap(account.data);
    } catch (error) {
      last = redactRpc(error);
    }
  }
  throw new Error(`perp asset map read failed after ${attempts} tries: ${last}`);
}

/** Quote lots per base lot, matching the program's ticks * tick_size. */
export function markQpl(markTicks: bigint, tickSize: bigint): bigint {
  return markTicks * tickSize;
}

/**
 * USD to Phoenix ticks. expo 3 fixture prices, quote decimals 6.
 * ticks = price_in_quote_lots / (tick_size * 10^base_lot_decimals) when decimals >= 0.
 */
export function usdToTicks(usd: number, tickSize: bigint, baseLotDecimals: number, quoteDecimals = 6): bigint {
  const value = BigInt(Math.round(usd * 1000));
  const priceInQuote = value * 10n ** BigInt(quoteDecimals - 3);
  if (baseLotDecimals >= 0) {
    return priceInQuote / (tickSize * 10n ** BigInt(baseLotDecimals));
  }
  return (priceInQuote * 10n ** BigInt(-baseLotDecimals)) / tickSize;
}

export function ticksToUsd(ticks: bigint, tickSize: bigint, baseLotDecimals: number, quoteDecimals = 6): number {
  let quote = ticks * tickSize;
  if (baseLotDecimals >= 0) quote *= 10n ** BigInt(baseLotDecimals);
  else quote /= 10n ** BigInt(-baseLotDecimals);
  return Number(quote) / 10 ** quoteDecimals;
}
