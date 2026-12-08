import { forkStatus } from "@/lib/server/fork-admin";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    return Response.json(await forkStatus());
  } catch (error) {
    return Response.json({ running: false, error: publicError(error) });
  }
}
