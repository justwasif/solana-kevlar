import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { encodeInitialize, encodeOpen } from "../src/instructions.ts";
import { phoenixDiscriminant } from "../src/fork.ts";
import { configPda, phoenixTrader, positionPda, traderPda } from "../src/pdas.ts";
import { SPEC_PRIORS } from "../src/ids.ts";
import { decodeConfig } from "../src/accounts.ts";
import { Writer } from "../src/codec.ts";
import { CONFIG_MAGIC } from "../src/ids.ts";

test("instruction payloads are unpadded borsh", () => {
  const init = encodeInitialize({
    ...SPEC_PRIORS,
    maxPositionNotional: 1n,
    stalenessSecs: 3600,
    crankBounty: 1000n,
    maxSlippageBps: 100,
    maxBuilderFeeBps: 100,
  });
  assert.equal(init.length, 1 + 10 * 8 + 8 + 4 + 8 + 2 + 2);
  const open = encodeOpen(6, {
    baseLots: 100n,
    floorBps: 1000,
    tenor: 0,
    side: 0,
    slippageBps: 400,
    nonce: 1n,
    gtiCount: 1,
    atbCount: 1,
  });
  assert.equal(open.length, 1 + 8 + 4 + 1 + 1 + 2 + 8 + 8 + 8 + 1 + 1);
});

test("oracle discriminant matches the phoenix catalog", () => {
  const d = phoenixDiscriminant("update_oracle_prices_with_ordering");
  assert.deepEqual([...d], [164, 0, 14, 250, 58, 198, 25, 24]);
  assert.equal(phoenixDiscriminant("update_spline_price").length, 8);
});

test("config decoder reads the packed layout", () => {
  const trader = traderPda()[0];
  const parent = phoenixTrader(trader, 0, 0);
  const config = configPda()[0];
  const usdc = PublicKey.unique();
  const vault = PublicKey.unique();
  const lp = PublicKey.unique();
  const packed = new Writer()
    .u64(CONFIG_MAGIC)
    .u8(1)
    .u8(2)
    .u8(3)
    .u8(1)
    .u32(3600)
    .u64(99n)
    .u64(1000n)
    .i64(SPEC_PRIORS.launchSigmaCrypto)
    .i64(SPEC_PRIORS.launchSigmaEquity)
    .i64(SPEC_PRIORS.launchSigmaFx)
    .i64(SPEC_PRIORS.lambdaCrypto)
    .i64(SPEC_PRIORS.lambdaEquity)
    .i64(SPEC_PRIORS.lambdaFx)
    .i64(SPEC_PRIORS.muCrypto)
    .i64(SPEC_PRIORS.muEquity)
    .i64(SPEC_PRIORS.muFx)
    .i64(SPEC_PRIORS.weekendGapPer1k)
    .bytes(usdc.toBytes())
    .bytes(vault.toBytes())
    .bytes(lp.toBytes())
    .bytes(trader.toBytes())
    .bytes(parent.toBytes())
    .bytes(PublicKey.unique().toBytes())
    .u16(100)
    .u16(100)
    .bytes(PublicKey.unique().toBytes())
    .finish();
  const decoded = decodeConfig(packed);
  assert.equal(decoded.stalenessSecs, 3600);
  assert.equal(decoded.nextSubaccount, 3);
  assert.equal(decoded.crankBounty, 1000n);
  assert.ok(decoded.parentTrader.equals(parent));
  assert.ok(decoded.trader.equals(trader));
  const pos = positionPda(PublicKey.unique(), config, 7n)[0];
  assert.equal(pos.toBytes().length, 32);
});
