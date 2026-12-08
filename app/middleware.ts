import { NextResponse, type NextRequest } from "next/server";

const BLOCKED = new Set(["US", "GB", "UK", "CA"]);

/**
 * Best-effort geofence. Local requests and most self-hosted deployments send
 * no country header, so the check does not fire. Vercel (`x-vercel-ip-country`)
 * and Cloudflare (`cf-ipcountry`) populate it when the app sits behind them.
 * The banner in the UI is always shown. This is not a legal control.
 */
export function middleware(request: NextRequest) {
  const country = (
    request.headers.get("x-vercel-ip-country")
    ?? request.headers.get("cf-ipcountry")
    ?? request.headers.get("x-country-code")
    ?? ""
  ).toUpperCase();
  if (!BLOCKED.has(country)) return NextResponse.next();
  if (request.nextUrl.pathname.startsWith("/blocked")) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = "/blocked";
  url.searchParams.set("country", country);
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/).*)"],
};
