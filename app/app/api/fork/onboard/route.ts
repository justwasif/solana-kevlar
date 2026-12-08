import { compliance, onboard } from "@/lib/server/fork-admin";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const user = new URL(request.url).searchParams.get("user") ?? "";
  try {
    return Response.json(await compliance(user));
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 400 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { user?: string };
    if (!body.user) return Response.json({ error: "user is required" }, { status: 400 });
    return Response.json(await onboard(body.user));
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 400 });
  }
}
