import assert from "node:assert/strict";
import { test } from "node:test";
import { MARKET_MAGIC, MARKET_SIZE, VAULT_MAGIC, VAULT_SIZE } from "@kevlar/sdk";
import { isMarketAccount } from "../src/cycle.ts";

function withMagic(magic: bigint, len: number): Uint8Array {
  const data = new Uint8Array(len);
  let value = magic;
  for (let i = 0; i < 8; i += 1) {
    data[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return data;
}

test("a vault account is the same size as a market and is not decoded as one", () => {
  assert.equal(VAULT_SIZE, MARKET_SIZE);
  assert.equal(isMarketAccount(withMagic(VAULT_MAGIC, VAULT_SIZE)), false);
  assert.equal(isMarketAccount(withMagic(MARKET_MAGIC, MARKET_SIZE)), true);
  assert.equal(isMarketAccount(new Uint8Array(4)), false);
});
