import { forkView } from "@/lib/server/fork-admin";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    return Response.json(await forkView());
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 502 });
  }
}
