import { PublicKey } from "@solana/web3.js";
import { Reader } from "./codec.ts";
import {
  CONFIG_MAGIC,
  CONFIG_SIZE,
  GAP_MAGIC,
  GAP_SIZE,
  GAP_SLOTS,
  MARKET_MAGIC,
  MARKET_SIZE,
  PENDING_MAGIC,
  PENDING_SIZE,
  POSITION_MAGIC,
  POSITION_SIZE,
  VAULT_MAGIC,
  VAULT_SIZE,
  VOL_MAGIC,
  VOL_SIZE,
  VOL_SLOTS,
} from "./ids.ts";
import { pubkeyOf, symbolFrom } from "./codec.ts";

function need(data: Uint8Array, len: number, magic: bigint, label: string): Reader {
  if (data.length < len) throw new Error(`${label} short`);
  const r = new Reader(data);
  if (r.u64() !== magic) throw new Error(`${label} magic`);
  return r;
}

export interface ConfigAccount {
  bump: number;
  traderBump: number;
  nextSubaccount: number;
  stalenessSecs: number;
  maxPosition: bigint;
  crankBounty: bigint;
  launchCrypto: bigint;
  launchEquity: bigint;
  launchFx: bigint;
  lambdaCrypto: bigint;
  lambdaEquity: bigint;
  lambdaFx: bigint;
  muCrypto: bigint;
  muEquity: bigint;
  muFx: bigint;
  weekendGap: bigint;
  usdcMint: PublicKey;
  vault: PublicKey;
  lpMint: PublicKey;
  trader: PublicKey;
  parentTrader: PublicKey;
  perpAssetMap: PublicKey;
  maxSlippageBps: number;
  maxBuilderFeeBps: number;
  builderAuthority: PublicKey;
}

export function decodeConfig(data: Uint8Array): ConfigAccount {
  const r = need(data, CONFIG_SIZE, CONFIG_MAGIC, "config");
  const bump = r.u8();
  const traderBump = r.u8();
  const nextSubaccount = r.u8();
  const initialized = r.u8();
  if (initialized !== 1) throw new Error("config not initialized");
  return {
    bump,
    traderBump,
    nextSubaccount,
    stalenessSecs: r.u32(),
    maxPosition: r.u64(),
    crankBounty: r.u64(),
    launchCrypto: r.i64(),
    launchEquity: r.i64(),
    launchFx: r.i64(),
    lambdaCrypto: r.i64(),
    lambdaEquity: r.i64(),
    lambdaFx: r.i64(),
    muCrypto: r.i64(),
    muEquity: r.i64(),
    muFx: r.i64(),
    weekendGap: r.i64(),
    usdcMint: pubkeyOf(r.bytes(32)),
    vault: pubkeyOf(r.bytes(32)),
    lpMint: pubkeyOf(r.bytes(32)),
    trader: pubkeyOf(r.bytes(32)),
    parentTrader: pubkeyOf(r.bytes(32)),
    perpAssetMap: pubkeyOf(r.bytes(32)),
    maxSlippageBps: r.u16(),
    maxBuilderFeeBps: r.u16(),
    builderAuthority: pubkeyOf(r.bytes(32)),
  };
}

export interface VaultAccount {
  bump: number;
  tokenBump: number;
  lpBump: number;
  usdcMint: PublicKey;
  vaultToken: PublicKey;
  lpMint: PublicKey;
  totalAssets: bigint;
  userEscrow: bigint;
  lockedLiability: bigint;
  lpSupply: bigint;
  marginPosted: bigint;
  cryptoG: bigint;
  equityG: bigint;
  fxG: bigint;
}

export function decodeVault(data: Uint8Array): VaultAccount {
  const r = need(data, VAULT_SIZE, VAULT_MAGIC, "vault");
  const bump = r.u8();
  const tokenBump = r.u8();
  const lpBump = r.u8();
  r.bytes(5);
  return {
    bump,
    tokenBump,
    lpBump,
    usdcMint: pubkeyOf(r.bytes(32)),
    vaultToken: pubkeyOf(r.bytes(32)),
    lpMint: pubkeyOf(r.bytes(32)),
    totalAssets: r.u64(),
    userEscrow: r.u64(),
    lockedLiability: r.u64(),
    lpSupply: r.u64(),
    marginPosted: r.u64(),
    cryptoG: r.u64(),
    equityG: r.u64(),
    fxG: r.u64(),
  };
}

export interface MarketAccount {
  bucket: number;
  subaccountIndex: number;
  baseLotDecimals: number;
  bump: number;
  assetId: number;
  symbol: string;
  orderbook: PublicKey;
  spline: PublicKey;
  childTrader: PublicKey;
  tickSize: bigint;
  grossLong: bigint;
  grossShort: bigint;
  maxLeverage: bigint;
  riskLong: bigint;
  riskShort: bigint;
}

export function decodeMarket(data: Uint8Array): MarketAccount {
  const r = need(data, MARKET_SIZE, MARKET_MAGIC, "market");
  const bucket = r.u8();
  const subaccountIndex = r.u8();
  const baseLotDecimals = r.i8();
  const bump = r.u8();
  return {
    bucket,
    subaccountIndex,
    baseLotDecimals,
    bump,
    assetId: r.u32(),
    symbol: symbolFrom(r.bytes(16)),
    orderbook: pubkeyOf(r.bytes(32)),
    spline: pubkeyOf(r.bytes(32)),
    childTrader: pubkeyOf(r.bytes(32)),
    tickSize: r.u64(),
    grossLong: r.u64(),
    grossShort: r.u64(),
    maxLeverage: r.u64(),
    riskLong: r.u64(),
    riskShort: r.u64(),
  };
}

export interface PositionAccount {
  status: number;
  side: number;
  bucket: number;
  bump: number;
  floorBps: number;
  stopBps: number;
  owner: PublicKey;
  market: PublicKey;
  baseLots: bigint;
  notional: bigint;
  pOpen: bigint;
  cumFundingOpen: bigint;
  premium: bigint;
  fundingReserve: bigint;
  marginPosted: bigint;
  openTs: bigint;
  expiryTs: bigint;
  nonce: bigint;
}

export function decodePosition(data: Uint8Array): PositionAccount {
  const r = need(data, POSITION_SIZE, POSITION_MAGIC, "position");
  const status = r.u8();
  const side = r.u8();
  const bucket = r.u8();
  const bump = r.u8();
  const floorBps = r.u32();
  const stopBps = r.u32();
  r.bytes(4);
  return {
    status,
    side,
    bucket,
    bump,
    floorBps,
    stopBps,
    owner: pubkeyOf(r.bytes(32)),
    market: pubkeyOf(r.bytes(32)),
    baseLots: r.u64(),
    notional: r.u64(),
    pOpen: r.u64(),
    cumFundingOpen: r.i64(),
    premium: r.u64(),
    fundingReserve: r.u64(),
    marginPosted: r.u64(),
    openTs: r.i64(),
    expiryTs: r.i64(),
    nonce: r.u64(),
  };
}

export interface PendingAccount {
  bump: number;
  side: number;
  bucket: number;
  tenor: number;
  floorBps: number;
  owner: PublicKey;
  market: PublicKey;
  baseLots: bigint;
  notional: bigint;
  markQpl: bigint;
  limitTicks: bigint;
  cumFunding: bigint;
  premium: bigint;
  floorMicro: bigint;
  reserve: bigint;
  margin: bigint;
  openTs: bigint;
  expiryTs: bigint;
  slotExpiry: bigint;
  nonce: bigint;
  clientHi: bigint;
  clientLo: bigint;
}

export function decodePending(data: Uint8Array): PendingAccount {
  const r = need(data, PENDING_SIZE, PENDING_MAGIC, "pending");
  const bump = r.u8();
  const side = r.u8();
  const bucket = r.u8();
  const tenor = r.u8();
  return {
    bump,
    side,
    bucket,
    tenor,
    floorBps: r.u32(),
    owner: pubkeyOf(r.bytes(32)),
    market: pubkeyOf(r.bytes(32)),
    baseLots: r.u64(),
    notional: r.u64(),
    markQpl: r.u64(),
    limitTicks: r.u64(),
    cumFunding: r.i64(),
    premium: r.u64(),
    floorMicro: r.u64(),
    reserve: r.u64(),
    margin: r.u64(),
    openTs: r.i64(),
    expiryTs: r.i64(),
    slotExpiry: r.u64(),
    nonce: r.u64(),
    clientHi: r.u64(),
    clientLo: r.u64(),
  };
}

export interface VolHeader {
  count: number;
  cursor: number;
  lastTs: bigint;
  lastPrice: bigint;
  bump: number;
}

export function decodeVolHeader(data: Uint8Array): VolHeader {
  const r = need(data, VOL_SIZE, VOL_MAGIC, "vol");
  const count = r.u16();
  const cursor = r.u16();
  const lastTs = r.i64();
  const lastPrice = r.u64();
  const bump = data[28] ?? 0;
  return { count, cursor, lastTs, lastPrice, bump };
}

export function volSlot(data: Uint8Array, index: number): { ts: bigint; price: bigint } {
  const at = 36 + index * 16;
  const r = new Reader(data.subarray(at, at + 16));
  return { ts: r.i64(), price: r.u64() };
}

export interface GapSlot {
  week: bigint;
  friday: bigint;
  reopen: bigint;
}

export function decodeGap(data: Uint8Array): GapSlot[] {
  need(data, GAP_SIZE, GAP_MAGIC, "gap");
  const slots: GapSlot[] = [];
  for (let i = 0; i < GAP_SLOTS; i++) {
    const at = 16 + i * 24;
    const r = new Reader(data.subarray(at, at + 24));
    slots.push({ week: r.u64(), friday: r.u64(), reopen: r.u64() });
  }
  return slots;
}

export function volPrices(data: Uint8Array): bigint[] {
  const header = decodeVolHeader(data);
  const n = header.count;
  const out: bigint[] = [];
  if (n === 0) return out;
  if (n < VOL_SLOTS) {
    for (let i = 0; i < n; i++) out.push(volSlot(data, i).price);
  } else {
    const start = header.cursor % VOL_SLOTS;
    for (let i = 0; i < VOL_SLOTS; i++) out.push(volSlot(data, (start + i) % VOL_SLOTS).price);
  }
  return out;
}
