import { usdToAtoms } from "@/lib/format";
import { buildClose, buildDeposit, buildFund, buildOpen, buildWithdraw } from "@/lib/server/fork-admin";
import { publicError } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface Body {
  action?: string;
  user?: string;
  amount?: string;
  shares?: string;
  symbol?: string;
  notional?: string;
  side?: "long" | "short";
  tenor?: "24h" | "7d";
  floorBps?: number;
  nonce?: string;
  kind?: "close" | "settle" | "tail";
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Body;
    if (!body.user) return Response.json({ error: "user is required" }, { status: 400 });
    if (body.action === "fund") return Response.json(await buildFund(body.user));
    if (body.action === "deposit") return Response.json(await buildDeposit(body.user, usdToAtoms(body.amount ?? "0")));
    if (body.action === "withdraw") return Response.json(await buildWithdraw(body.user, usdToAtoms(body.shares ?? "0")));
    if (body.action === "open") {
      return Response.json(await buildOpen({
        user: body.user,
        symbol: (body.symbol ?? "SOL").toUpperCase(),
        notional: usdToAtoms(body.notional ?? "0"),
        side: body.side === "short" ? "short" : "long",
        tenor: body.tenor === "7d" ? "7d" : "24h",
        floorBps: body.floorBps ?? 1000,
        nonce: BigInt(body.nonce ?? "0"),
      }));
    }
    if (body.action === "close") {
      return Response.json(await buildClose({
        user: body.user,
        symbol: (body.symbol ?? "SOL").toUpperCase(),
        nonce: BigInt(body.nonce ?? "0"),
        kind: body.kind === "settle" || body.kind === "tail" ? body.kind : "close",
      }));
    }
    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: publicError(error) }, { status: 400 });
  }
}
