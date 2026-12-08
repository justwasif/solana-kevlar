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
  markOpen?: string;
  markHigh?: string;
  markLow?: string;
  markClose?: string;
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
        markOpen: row.markOpen !== undefined ? String(row.markOpen) : undefined,
        markHigh: row.markHigh !== undefined ? String(row.markHigh) : undefined,
        markLow: row.markLow !== undefined ? String(row.markLow) : undefined,
        markClose: row.markClose !== undefined ? String(row.markClose) : undefined,
        volume: row.volume !== undefined ? String(row.volume) : undefined,
      };
    });
  }

  async marketView(symbol: string): Promise<{ markUsd: number; fundingApr: number | null }> {
    const body = (await this.get(`/v1/view/market/${encodeURIComponent(symbol)}`)) as {
      market?: { markPrice?: { price?: number | string }; annualizedFundingRatePercentage?: number | string };
    };
    const markUsd = Number(body.market?.markPrice?.price ?? 0);
    const aprPct = Number(body.market?.annualizedFundingRatePercentage);
    return {
      markUsd,
      fundingApr: Number.isFinite(aprPct) ? aprPct / 100 : null,
    };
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
    let last = "unknown";
    for (let i = 0; i < 4; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 400 * 3 ** (i - 1)));
      try {
        const res = await fetch(this.base + path, { signal: AbortSignal.timeout(25_000) });
        if (!res.ok) throw new Error(`phoenix api ${res.status} ${path}`);
        return await res.json();
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
    }
    throw new Error(`phoenix api failed after 4 tries: ${last}`);
  }
}
