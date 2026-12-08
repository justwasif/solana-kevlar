import { SPEC_PRIORS } from "@kevlar/sdk/ids";
import { bucketOfSymbol, quote, spansClosedSession, tenorSeconds, type Bucket, type Tenor } from "@kevlar/sdk/pricing";
import { barsFrom, launchSigma, sigmaFromBars } from "@/lib/candles";
import { detectWicks } from "@/lib/wicks";
import { loadCandles } from "@/lib/server/markets";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const symbol = (url.searchParams.get("symbol") ?? "SOL").toUpperCase();
  const drawdown = Number(url.searchParams.get("drawdown") ?? "0.10");
  const tenor: Tenor = url.searchParams.get("tenor") === "7d" ? "7d" : "24h";
  if (!(drawdown > 0) || drawdown > 0.5) {
    return Response.json({ error: "drawdown must be between 0 and 0.5" }, { status: 400 });
  }
  try {
    const candles = await loadCandles(symbol, 100);
    const bars = barsFrom(candles);
    const tenorSec = Number(tenorSeconds(tenor));
    const wicks = detectWicks(bars, { drawdown, tenorSec, limit: 8 }).map((wick) => ({
      ...wick,
      path: wick.path.map((bar) => ({ t: bar.t, o: bar.o, h: bar.h, l: bar.l, c: bar.c })),
    }));
    const realized = sigmaFromBars(symbol, bars);
    const bucket = (bucketOfSymbol(symbol) ?? "crypto") as Bucket;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const priced = quote({
      notionalMicro: 10_000_000_000n,
      floorBps: 1000,
      stopBps: 3500,
      sigmaRv: realized.source === "realized" ? realized.sigma : launchSigma(bucket),
      tenor,
      uLiab: 0n,
      lambdaPerYear: bucket === "crypto" ? SPEC_PRIORS.lambdaCrypto : bucket === "equity" ? SPEC_PRIORS.lambdaEquity : SPEC_PRIORS.lambdaFx,
      muExcessPer1kMicro: bucket === "crypto" ? SPEC_PRIORS.muCrypto : bucket === "equity" ? SPEC_PRIORS.muEquity : SPEC_PRIORS.muFx,
      weekendGapPer1kMicro: bucket === "equity" ? SPEC_PRIORS.weekendGapPer1k : 0n,
      spansClosedSession: spansClosedSession(now, now + tenorSeconds(tenor), bucket),
      side: "long",
    });
    return Response.json({
      symbol,
      bars: bars.length,
      drawdown,
      tenor,
      sigma: realized.sigma.toString(),
      sigmaSource: realized.source,
      samples: realized.samples,
      premiumMicro: priced.premiumMicro.toString(),
      floorMicro: priced.floorMicro.toString(),
      chargedMicro: priced.chargedMicro.toString(),
      bsMicro: priced.bsRvMicro.toString(),
      jumpMicro: priced.jFairMicro.toString(),
      wicks,
    });
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 502 });
  }
}
