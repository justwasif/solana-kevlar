import { cachedPerpMap, rowsFrom, withBoard } from "@/lib/server/markets";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    const markets = await withBoard(rowsFrom(await cachedPerpMap()));
    return Response.json({ markets, fetchedAt: Date.now() });
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 502 });
  }
}
