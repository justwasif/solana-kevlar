import { airdrop } from "@/lib/server/fork-admin";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { user?: string };
    if (!body.user) return Response.json({ error: "user is required" }, { status: 400 });
    const signature = await airdrop(body.user);
    return Response.json({ signature });
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 400 });
  }
}
