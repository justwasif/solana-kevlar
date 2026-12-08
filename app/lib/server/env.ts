import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Connection } from "@solana/web3.js";

export const FORK_RPC = "http://127.0.0.1:8899";
export const ROOT = resolve(process.cwd(), "..");

export function forkConnection(): Connection {
  return new Connection(FORK_RPC, "confirmed");
}

let mainnetUrl: string | undefined;

/** Read the mainnet URL without logging it. The value contains an API key. */
export function mainnetRpc(): string {
  if (mainnetUrl) return mainnetUrl;
  const text = readFileSync(resolve(ROOT, ".env.local"), "utf8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("RPC_URL_MAINNET=")) continue;
    mainnetUrl = trimmed.slice("RPC_URL_MAINNET=".length).replace(/^["']|["']$/g, "");
    return mainnetUrl;
  }
  throw new Error("RPC_URL_MAINNET is unset");
}

export function mainnetConnection(): Connection {
  return new Connection(mainnetRpc(), {
    commitment: "confirmed",
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(25_000) }),
  });
}

export function publicError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/https?:\/\/\S+/g, "<rpc>").slice(0, 4000);
}
