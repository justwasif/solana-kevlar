import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Connection, PublicKey } from "@solana/web3.js";
import { PhoenixClient } from "../src/phoenix-api.ts";
import { PERP_ASSET_MAP_MAINNET } from "../src/ids.ts";
import { decodePerpAssetMap } from "../src/perp-asset-map.ts";

test("phoenix public api serves markets, candles, and funding", { timeout: 60_000 }, async () => {
  const api = new PhoenixClient();
  const markets = await api.markets();
  assert.ok(markets.some((m) => m.symbol === "SOL"), "SOL market");
  const candles = await api.candles("SOL", { timeframe: "1h", limit: 2 });
  assert.ok(candles.length > 0, "candles");
  assert.ok(candles[0].close.length > 0, "candle close");
  const funding = await api.fundingRates("SOL", 1);
  assert.equal(funding.symbol, "SOL");
  assert.ok(funding.rates.length > 0, "funding rate");
});

function mainnetRpc(): string | undefined {
  try {
    const text = readFileSync(new URL("../../../.env.local", import.meta.url), "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("RPC_URL_MAINNET=")) continue;
      return trimmed.slice("RPC_URL_MAINNET=".length).replace(/^["']|["']$/g, "");
    }
  } catch {
    return undefined;
  }
  return undefined;
}

test("mainnet perp asset map decodes SOL read-only", { timeout: 60_000 }, async () => {
  const rpc = mainnetRpc();
  if (!rpc) {
    console.log(JSON.stringify({ event: "skip-mainnet-map", reason: "RPC_URL_MAINNET unset" }));
    return;
  }
  const connection = new Connection(rpc, "confirmed");
  let data: Buffer;
  try {
    const account = await connection.getAccountInfo(PERP_ASSET_MAP_MAINNET, "confirmed");
    if (!account) throw new Error("missing");
    data = account.data;
  } catch {
    throw new Error("mainnet perp asset map read failed");
  }
  const markets = decodePerpAssetMap(data);
  const sol = markets.find((m) => m.symbol === "SOL");
  assert.ok(sol, "SOL listed");
  assert.ok(sol.markTicks > 0n);
  assert.ok(sol.tickSize > 0n);
  assert.ok(sol.orderbook instanceof PublicKey);
});
