import { balancesOf, positionsOf } from "@/lib/server/fork-admin";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const user = new URL(request.url).searchParams.get("user") ?? "";
  try {
    const [balances, positions] = await Promise.all([balancesOf(user), positionsOf(user)]);
    return Response.json({ balances, positions });
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 400 });
  }
}
