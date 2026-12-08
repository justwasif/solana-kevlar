import { programId, proof } from "@/lib/server/proof";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const network = new URL(request.url).searchParams.get("network") === "fork" ? "fork" : "mainnet";
  try {
    const body = await proof(network);
    return Response.json({ ...body, program: programId() });
  } catch (error) {
    return Response.json({ error: publicError(error), program: programId() }, { status: 502 });
  }
}
