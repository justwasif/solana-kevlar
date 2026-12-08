const DEFAULT_BASE = "https://perp-api.phoenix.trade";

export interface PhoenixMarket {
  symbol: string;
  marketId?: number;
  raw: unknown;
}

export interface Candle {
  timestamp: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume?: string;
}

export interface FundingRate {
  timestamp: number;
  fundingRatePercentage: string;
}

export class PhoenixClient {
  constructor(private base = DEFAULT_BASE) {}

  async markets(): Promise<PhoenixMarket[]> {
    const body = await this.get("/v1/view/exchange/markets");
    const rows = Array.isArray(body) ? body : [];
    return rows.map((raw) => {
      const row = raw as { symbol?: string; marketId?: number };
      return { symbol: String(row.symbol ?? ""), marketId: row.marketId, raw };
    });
  }

  async candles(symbol: string, opts: { timeframe?: string; startTime?: number; endTime?: number; limit?: number } = {}): Promise<Candle[]> {
    const q = new URLSearchParams();
    q.set("timeframe", opts.timeframe ?? "1h");
    if (opts.startTime !== undefined) q.set("startTime", String(opts.startTime));
    if (opts.endTime !== undefined) q.set("endTime", String(opts.endTime));
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    const body = await this.get(`/v1/candles/${encodeURIComponent(symbol)}?${q}`);
    const rows = Array.isArray(body) ? body : ((body as { candles?: unknown[] }).candles ?? []);
    return rows.map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        timestamp: Number(row.timestamp ?? row.time ?? row.t ?? 0),
        open: String(row.open ?? row.o ?? ""),
        high: String(row.high ?? row.h ?? ""),
        low: String(row.low ?? row.l ?? ""),
        close: String(row.close ?? row.c ?? ""),
        volume: row.volume !== undefined ? String(row.volume) : undefined,
      };
    });
  }

  async fundingRates(symbol: string, limit = 1): Promise<{ marketId?: number; symbol: string; rates: FundingRate[] }> {
    const body = (await this.get(`/v1/funding/${encodeURIComponent(symbol)}/rates?limit=${limit}`)) as {
      marketId?: number;
      symbol?: string;
      rates?: { timestamp?: number; fundingRatePercentage?: string }[];
    };
    return {
      marketId: body.marketId,
      symbol: body.symbol ?? symbol,
      rates: (body.rates ?? []).map((r) => ({
        timestamp: Number(r.timestamp ?? 0),
        fundingRatePercentage: String(r.fundingRatePercentage ?? ""),
      })),
    };
  }

  private async get(path: string): Promise<unknown> {
    const res = await fetch(this.base + path);
    if (!res.ok) throw new Error(`phoenix api ${res.status} ${path}`);
    return res.json();
  }
}
