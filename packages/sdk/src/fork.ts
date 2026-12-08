import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync, cpSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { Writer, symbol16 } from "./codec.ts";
import { CLOCK_SYSVAR, PHOENIX_PROGRAM_ID } from "./ids.ts";
import { phoenixTrader } from "./pdas.ts";

export function phoenixDiscriminant(snake: string): Buffer {
  return createHash("sha256").update(`global:${snake}`).digest().subarray(0, 8);
}

/** Fixture oracle update: borsh timestamp, vec of {symbol, Some(price), spot}, flags. */
export function oracleUpdateData(timestamp: bigint, updates: { symbol: string; usd: number }[]): Buffer {
  const body = new Writer().u64(timestamp).u32(updates.length);
  for (const update of updates) {
    const value = BigInt(Math.round(update.usd * 1000));
    body.bytes(symbol16(update.symbol)).u8(1).u64(value).u8(3).u64(value).u8(3);
  }
  body.u8(0);
  return Buffer.concat([phoenixDiscriminant("update_oracle_prices_with_ordering"), body.finish()]);
}

/** Fixture spline update: ticks, Option<u64>::None, refresh_regions = true. */
export function splineUpdateData(ticks: bigint): Buffer {
  const body = new Writer().u64(ticks).u8(0).u8(1).finish();
  return Buffer.concat([phoenixDiscriminant("update_spline_price"), body]);
}

export interface FixtureIx {
  name: string;
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  signerSeeds: string[];
  dataBase64?: string;
}

export interface ForkManifest {
  unixTimestamp: number;
  slot: number;
  notes: string[];
  programs: Record<string, { id: string; file: string }>;
  wiring: {
    usdcMint: string;
    phoenix: string;
    hawkeye: string;
    log: string;
    global: string;
    map: string;
    globalVault: string;
    withdrawQueue: string;
    flight: string;
    builderAuthority: string;
    builderTrader: string;
    flightGlobal: string;
    flightBuilder: string;
    gti: string[];
    atb: string[];
    payer: string;
    user: string;
    userTrader: string;
    userUsdc: string;
    cranker: string;
    bounty: string;
    trader: string;
    parent: string;
  };
  keys: { seed: string; pubkey: string; file: string }[];
  markets: Record<string, { assetId: number; orderbook: string; spline: string; tickSize: string; baseLotDecimals: number }>;
  oracle: FixtureIx;
  splines: Record<string, FixtureIx>;
  cancels: Record<string, FixtureIx>;
  mainnetPerpAssetMap: string;
}

export function loadManifest(path: string): ForkManifest {
  return JSON.parse(readFileSync(path, "utf8")) as ForkManifest;
}

/**
 * Monotonic oracle timestamp shared by fork-up, e2e, and the app.
 * The LiteSVM dump already accepted updates at 1_900_000_000 + a small
 * sequence, so the shared counter starts above that. Phoenix rejects a
 * timestamp that is not strictly newer (`OracleUpdateOutOfOrder`).
 */
export function nextOracleTimestamp(dir: string): bigint {
  const floor = 1_900_010_000n;
  const file = join(dir, "oracle-ts");
  let prev = floor - 1n;
  try {
    const stored = BigInt(readFileSync(file, "utf8").trim());
    if (stored > prev) prev = stored;
  } catch {
    // First publish on this fixture.
  }
  const next = prev + 1n;
  writeFileSync(file, next.toString());
  return next;
}

export function loadKeypair(file: string): Keypair {
  const raw = JSON.parse(readFileSync(file, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

export function keypairByPubkey(manifest: ForkManifest, root: string, pubkey: string): Keypair {
  const hit = manifest.keys.find((k) => k.pubkey === pubkey);
  if (!hit) throw new Error(`no key for ${pubkey}`);
  return loadKeypair(join(root, hit.file));
}

/** Cancel every resting order for one trader on one market. Data is the CancelAll discriminant. */
export function cancelAllIx(a: {
  authority: PublicKey;
  trader: PublicKey;
  map: PublicKey;
  orderbook: PublicKey;
  spline: PublicKey;
  global: PublicKey;
  log: PublicKey;
  gti: PublicKey[];
  atb: PublicKey[];
}): TransactionInstruction {
  const w = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
  const r = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });
  return new TransactionInstruction({
    programId: PHOENIX_PROGRAM_ID,
    keys: [
      r(PHOENIX_PROGRAM_ID),
      r(a.log),
      w(a.global),
      r(a.authority, true),
      w(a.trader),
      w(a.map),
      ...a.gti.map((k) => w(k)),
      ...a.atb.map((k) => w(k)),
      w(a.orderbook),
      w(a.spline),
    ],
    data: phoenixDiscriminant("cancel_all"),
  });
}

export function orderbookTrader(manifest: ForkManifest, root: string): { authority: Keypair; trader: PublicKey } {
  const hit = manifest.keys.find((k) => k.seed === "orderbook-trader");
  if (!hit) throw new Error("orderbook-trader key missing");
  const authority = loadKeypair(join(root, hit.file));
  return { authority, trader: phoenixTrader(authority.publicKey, 0, 0) };
}

export function instructionFromFixture(ix: FixtureIx, data?: Buffer): TransactionInstruction {
  const raw = data ?? (ix.dataBase64 ? Buffer.from(ix.dataBase64, "base64") : Buffer.alloc(0));
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: a.isSigner,
      isWritable: a.isWritable,
    })),
    data: raw,
  });
}

export interface ClockView {
  slot: bigint;
  unix: bigint;
}

export async function readClock(connection: Connection): Promise<ClockView> {
  const account = await connection.getAccountInfo(CLOCK_SYSVAR, "confirmed");
  if (!account) throw new Error("clock missing");
  const view = new DataView(account.data.buffer, account.data.byteOffset, account.data.byteLength);
  return { slot: view.getBigUint64(0, true), unix: view.getBigInt64(32, true) };
}

export interface AccountJson {
  pubkey: string;
  account: {
    lamports: number;
    data: [string, "base64"];
    owner: string;
    executable: boolean;
    rentEpoch: number;
    space: number;
  };
}

export function writeAccountJson(dir: string, pubkey: string, lamports: number, data: Buffer, owner: string): void {
  mkdirSync(dir, { recursive: true });
  const body: AccountJson = {
    pubkey,
    account: {
      lamports,
      data: [data.toString("base64"), "base64"],
      owner,
      executable: false,
      rentEpoch: 0,
      space: data.length,
    },
  };
  writeFileSync(join(dir, `${pubkey}.json`), JSON.stringify(body));
}

/** Copy the fixture dump, then overlay live program accounts. Skips the cloned mainnet map. */
export async function overlayAccounts(
  connection: Connection,
  baseDir: string,
  outDir: string,
  owners: PublicKey[],
  skip: Set<string>,
): Promise<number> {
  mkdirSync(outDir, { recursive: true });
  for (const name of readdirSync(baseDir)) {
    if (!name.endsWith(".json")) continue;
    cpSync(join(baseDir, name), join(outDir, name));
  }
  let n = 0;
  for (const owner of owners) {
    const accounts = await connection.getProgramAccounts(owner, { commitment: "confirmed" });
    for (const { pubkey, account } of accounts) {
      const key = pubkey.toBase58();
      if (skip.has(key) || account.executable) continue;
      writeAccountJson(outDir, key, account.lamports, Buffer.from(account.data), account.owner.toBase58());
      n += 1;
    }
  }
  return n;
}
