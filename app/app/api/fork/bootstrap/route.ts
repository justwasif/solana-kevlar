import { bootstrapFork } from "@/lib/server/fork-admin";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST() {
  try {
    return Response.json(await bootstrapFork());
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 400 });
  }
}
