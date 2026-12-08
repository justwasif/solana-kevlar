import { symbolStats } from "@/lib/server/markets";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const FOCUS = ["SOL", "BTC", "ETH", "NVDA", "TSLA", "EURUSD", "GBPUSD", "AAPL", "AMZN", "MSFT", "GOLD"];

export async function GET(request: Request) {
  const url = new URL(request.url);
  const asked = url.searchParams.get("symbols");
  const symbols = (asked ? asked.split(",") : FOCUS).map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 12);
  try {
    const stats = [];
    for (const symbol of symbols) {
      try {
        stats.push(await symbolStats(symbol));
      } catch (error) {
        stats.push({ symbol, error: publicError(error) });
      }
    }
    return Response.json({ stats });
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 502 });
  }
}
