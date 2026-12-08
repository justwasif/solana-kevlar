import { PhoenixClient, type Candle } from "@kevlar/sdk/phoenix";
import { fetchPerpAssetMap, ticksToUsd, type ListedMarket } from "@kevlar/sdk/perp";
import { bucketOfSymbol } from "@kevlar/sdk/pricing";
import { barsFrom, change24h, fundingApr, sigmaFromBars } from "../candles.ts";
import { mainnetConnection } from "./env.ts";

export interface MarketRow {
  symbol: string;
  assetId: number;
  markUsd: number;
  bucket: string | null;
  index: number;
}

export interface SymbolStats {
  symbol: string;
  change24h: number | null;
  fundingHourlyPct: number | null;
  fundingApr: number | null;
  sigma: string;
  sigmaPct: number;
  samples: number;
  source: "realized" | "launch-floor";
  bucket: string | null;
  markClose: number | null;
}

const MAP_TTL = 15_000;
const STATS_TTL = 60_000;

let mapCache: { at: number; markets: ListedMarket[] } | null = null;
const statsCache = new Map<string, { at: number; stats: SymbolStats }>();

export async function cachedPerpMap(): Promise<ListedMarket[]> {
  const now = Date.now();
  if (mapCache && now - mapCache.at < MAP_TTL) return mapCache.markets;
  try {
    const markets = await fetchPerpAssetMap(mainnetConnection());
    mapCache = { at: now, markets };
    return markets;
  } catch (error) {
    if (mapCache) return mapCache.markets;
    throw error;
  }
}

export function rowsFrom(markets: ListedMarket[]): MarketRow[] {
  return markets
    .map((market) => ({
      symbol: market.symbol,
      assetId: market.assetId,
      markUsd: ticksToUsd(market.markTicks, market.tickSize, market.baseLotDecimals),
      bucket: bucketOfSymbol(market.symbol),
      index: market.index,
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

async function pageCandles(symbol: string, days: number): Promise<Candle[]> {
  const api = new PhoenixClient();
  const end = Date.now();
  let cursor = end - days * 24 * 3600 * 1000;
  const out: Candle[] = [];
  while (cursor < end && out.length < 8000) {
    const page = await api.candles(symbol, { timeframe: "1h", startTime: cursor, endTime: end, limit: 1000 });
    if (page.length === 0) break;
    const sorted = [...page].sort((a, b) => a.timestamp - b.timestamp);
    const last = out[out.length - 1];
    const fresh = last ? sorted.filter((row) => row.timestamp > last.timestamp) : sorted;
    if (fresh.length === 0) break;
    out.push(...fresh);
    const tail = fresh[fresh.length - 1];
    if (!tail) break;
    const step = tail.timestamp > 1e12 ? 3_600_000 : 3600;
    cursor = tail.timestamp + step;
    if (page.length < 1000) break;
  }
  return out;
}

export async function symbolStats(symbol: string): Promise<SymbolStats> {
  const key = symbol.toUpperCase();
  const hit = statsCache.get(key);
  if (hit && Date.now() - hit.at < STATS_TTL) return hit.stats;
  const api = new PhoenixClient();
  const [candles, funding] = await Promise.all([
    pageCandles(key, 40),
    api.fundingRates(key, 1).catch(() => ({ symbol: key, rates: [] as { fundingRatePercentage: string }[] })),
  ]);
  const bars = barsFrom(candles);
  const realized = sigmaFromBars(key, bars);
  const hourly = funding.rates[0] ? Number(funding.rates[0].fundingRatePercentage) : null;
  const last = bars[bars.length - 1];
  const stats: SymbolStats = {
    symbol: key,
    change24h: change24h(bars),
    fundingHourlyPct: hourly,
    fundingApr: hourly === null ? null : fundingApr(hourly),
    sigma: realized.sigma.toString(),
    sigmaPct: Number(realized.sigma) / 1e12,
    samples: realized.samples,
    source: realized.source,
    bucket: realized.bucket,
    markClose: last ? last.c : null,
  };
  statsCache.set(key, { at: Date.now(), stats });
  return stats;
}

export async function loadCandles(symbol: string, days: number): Promise<Candle[]> {
  return pageCandles(symbol.toUpperCase(), days);
}
