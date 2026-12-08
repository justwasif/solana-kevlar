import {
  AccountMeta,
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { Writer, symbol16 } from "./codec.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_UNIT_LIMIT,
  KEVLAR_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TAG_CLOSE_EARLY,
  TAG_EXECUTE,
  TAG_INIT_MARKET,
  TAG_INITIALIZE,
  TAG_OPEN,
  TAG_RECORD_GAP,
  TAG_RECORD_HOURLY,
  TAG_REFUND,
  TAG_SETTLE,
  TAG_STAGE,
  TAG_TAIL,
  TAG_VAULT_DEPOSIT,
  TAG_VAULT_WITHDRAW,
  TOKEN_PROGRAM_ID,
} from "./ids.ts";

const program = KEVLAR_PROGRAM_ID;

function w(pubkey: PublicKey, isSigner = false): AccountMeta {
  return { pubkey, isSigner, isWritable: true };
}
function r(pubkey: PublicKey, isSigner = false): AccountMeta {
  return { pubkey, isSigner, isWritable: false };
}

export function withBudget(ix: TransactionInstruction, units = COMPUTE_UNIT_LIMIT): TransactionInstruction[] {
  return [ComputeBudgetProgram.setComputeUnitLimit({ units }), ix];
}

export interface InitializeArgs {
  launchSigmaCrypto: bigint;
  launchSigmaEquity: bigint;
  launchSigmaFx: bigint;
  lambdaCrypto: bigint;
  lambdaEquity: bigint;
  lambdaFx: bigint;
  muCrypto: bigint;
  muEquity: bigint;
  muFx: bigint;
  weekendGapPer1k: bigint;
  maxPositionNotional: bigint;
  stalenessSecs: number;
  crankBounty: bigint;
  maxSlippageBps: number;
  maxBuilderFeeBps: number;
}

export function encodeInitialize(args: InitializeArgs): Buffer {
  return new Writer()
    .u8(TAG_INITIALIZE)
    .i64(args.launchSigmaCrypto)
    .i64(args.launchSigmaEquity)
    .i64(args.launchSigmaFx)
    .i64(args.lambdaCrypto)
    .i64(args.lambdaEquity)
    .i64(args.lambdaFx)
    .i64(args.muCrypto)
    .i64(args.muEquity)
    .i64(args.muFx)
    .i64(args.weekendGapPer1k)
    .u64(args.maxPositionNotional)
    .u32(args.stalenessSecs)
    .u64(args.crankBounty)
    .u16(args.maxSlippageBps)
    .u16(args.maxBuilderFeeBps)
    .finish();
}

export function initializeIx(a: {
  payer: PublicKey;
  config: PublicKey;
  vault: PublicKey;
  vaultToken: PublicKey;
  lpMint: PublicKey;
  usdc: PublicKey;
  trader: PublicKey;
  programAccount: PublicKey;
  programData: PublicKey;
  map: PublicKey;
  builder: PublicKey;
  args: InitializeArgs;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: program,
    keys: [
      w(a.payer, true),
      w(a.config),
      w(a.vault),
      w(a.vaultToken),
      w(a.lpMint),
      r(a.usdc),
      r(SYSTEM_PROGRAM_ID),
      r(TOKEN_PROGRAM_ID),
      w(a.trader),
      r(a.programAccount),
      r(a.programData),
      r(a.map),
      r(a.builder),
    ],
    data: encodeInitialize(a.args),
  });
}

export function initMarketIx(a: {
  payer: PublicKey;
  config: PublicKey;
  market: PublicKey;
  vol: PublicKey;
  gap: PublicKey;
  phoenix: PublicKey;
  log: PublicKey;
  global: PublicKey;
  trader: PublicKey;
  parent: PublicKey;
  child: PublicKey;
  map: PublicKey;
  gti: PublicKey[];
  atbCount: number;
  symbol: string;
}): TransactionInstruction {
  if (a.gti.length === 0) throw new Error("gti required");
  const data = new Writer().u8(TAG_INIT_MARKET).bytes(symbol16(a.symbol)).u8(a.gti.length).u8(a.atbCount).finish();
  return new TransactionInstruction({
    programId: program,
    keys: [
      w(a.payer, true),
      w(a.config),
      w(a.market),
      w(a.vol),
      w(a.gap),
      r(SYSTEM_PROGRAM_ID),
      r(a.phoenix),
      w(a.log),
      w(a.global),
      w(a.trader),
      w(a.parent),
      w(a.child),
      w(a.map),
      ...a.gti.map((k) => w(k)),
    ],
    data,
  });
}

function amountIx(tag: number, a: {
  user: PublicKey;
  config: PublicKey;
  vault: PublicKey;
  vaultToken: PublicKey;
  userUsdc: PublicKey;
  lpMint: PublicKey;
  userLp: PublicKey;
  usdc: PublicKey;
  trader: PublicKey;
  amount: bigint;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: program,
    keys: [
      w(a.user, true),
      r(a.config),
      w(a.vault),
      w(a.vaultToken),
      w(a.userUsdc),
      w(a.lpMint),
      w(a.userLp),
      r(a.usdc),
      r(TOKEN_PROGRAM_ID),
      r(a.trader),
    ],
    data: new Writer().u8(tag).u64(a.amount).finish(),
  });
}

export function vaultDepositIx(a: Parameters<typeof amountIx>[1]): TransactionInstruction {
  return amountIx(TAG_VAULT_DEPOSIT, a);
}

export function vaultWithdrawIx(a: Parameters<typeof amountIx>[1]): TransactionInstruction {
  return amountIx(TAG_VAULT_WITHDRAW, a);
}

export function recordHourlyIx(a: { payer: PublicKey; config: PublicKey; market: PublicKey; vol: PublicKey; map: PublicKey }): TransactionInstruction {
  return new TransactionInstruction({
    programId: program,
    keys: [w(a.payer, true), r(a.config), r(a.market), w(a.vol), r(a.map)],
    data: Buffer.from([TAG_RECORD_HOURLY]),
  });
}

export function recordGapIx(a: { payer: PublicKey; config: PublicKey; market: PublicKey; gap: PublicKey; map: PublicKey }): TransactionInstruction {
  return new TransactionInstruction({
    programId: program,
    keys: [w(a.payer, true), r(a.config), r(a.market), w(a.gap), r(a.map)],
    data: Buffer.from([TAG_RECORD_GAP]),
  });
}

export interface OpenArgs {
  baseLots: bigint;
  floorBps: number;
  /** 0 = 24h, 1 = 7d */
  tenor: number;
  /** 0 = long, 1 = short */
  side: number;
  slippageBps: number;
  nonce: bigint;
  clientOrderIdHi?: bigint;
  clientOrderIdLo?: bigint;
  gtiCount: number;
  atbCount: number;
}

export function encodeOpen(tag: number, args: OpenArgs): Buffer {
  return new Writer()
    .u8(tag)
    .u64(args.baseLots)
    .u32(args.floorBps)
    .u8(args.tenor)
    .u8(args.side)
    .u16(args.slippageBps)
    .u64(args.nonce)
    .u64(args.clientOrderIdHi ?? 0n)
    .u64(args.clientOrderIdLo ?? args.nonce)
    .u8(args.gtiCount)
    .u8(args.atbCount)
    .finish();
}

export interface TradeTail {
  phoenix: PublicKey;
  hawkeye: PublicKey;
  log: PublicKey;
  global: PublicKey;
  trader: PublicKey;
  child: PublicKey;
  map: PublicKey;
  orderbook: PublicKey;
  spline: PublicKey;
  globalVault: PublicKey;
  flight: PublicKey;
  builderAuthority: PublicKey;
  builderTrader: PublicKey;
  flightGlobal: PublicKey;
  flightBuilder: PublicKey;
  gti: PublicKey[];
  atb: PublicKey[];
}

function tailKeys(t: TradeTail): AccountMeta[] {
  return [
    r(t.phoenix),
    r(t.hawkeye),
    w(t.log),
    w(t.global),
    w(t.trader),
    w(t.child),
    w(t.map),
    w(t.orderbook),
    w(t.spline),
    w(t.globalVault),
    r(t.flight),
    r(t.builderAuthority),
    w(t.builderTrader),
    r(t.flightGlobal),
    r(t.flightBuilder),
    ...t.gti.map((k) => w(k)),
    ...t.atb.map((k) => w(k)),
  ];
}

export function openIx(a: {
  user: PublicKey;
  userTrader: PublicKey;
  config: PublicKey;
  market: PublicKey;
  vol: PublicKey;
  gap: PublicKey;
  vault: PublicKey;
  vaultToken: PublicKey;
  userUsdc: PublicKey;
  usdc: PublicKey;
  position: PublicKey;
} & TradeTail & { args: OpenArgs }): TransactionInstruction {
  return new TransactionInstruction({
    programId: program,
    keys: [
      w(a.user, true),
      r(a.userTrader),
      r(a.config),
      w(a.market),
      r(a.vol),
      r(a.gap),
      w(a.vault),
      w(a.vaultToken),
      w(a.userUsdc),
      r(a.usdc),
      w(a.position),
      r(SYSTEM_PROGRAM_ID),
      r(TOKEN_PROGRAM_ID),
      ...tailKeys(a),
    ],
    data: encodeOpen(TAG_OPEN, a.args),
  });
}

export function stageOpenIx(a: {
  user: PublicKey;
  userTrader: PublicKey;
  config: PublicKey;
  market: PublicKey;
  vol: PublicKey;
  gap: PublicKey;
  vault: PublicKey;
  vaultToken: PublicKey;
  userUsdc: PublicKey;
  usdc: PublicKey;
  pending: PublicKey;
  map: PublicKey;
  args: OpenArgs;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: program,
    keys: [
      w(a.user, true),
      r(a.userTrader),
      r(a.config),
      w(a.market),
      r(a.vol),
      r(a.gap),
      w(a.vault),
      w(a.vaultToken),
      w(a.userUsdc),
      r(a.usdc),
      w(a.pending),
      r(SYSTEM_PROGRAM_ID),
      r(TOKEN_PROGRAM_ID),
      r(a.map),
    ],
    data: encodeOpen(TAG_STAGE, a.args),
  });
}

export interface CloseArgs {
  slippageBps: number;
  clientOrderIdHi?: bigint;
  clientOrderIdLo?: bigint;
  gtiCount: number;
  atbCount: number;
}

function encodeClose(tag: number, args: CloseArgs, nonce: bigint): Buffer {
  return new Writer()
    .u8(tag)
    .u16(args.slippageBps)
    .u64(args.clientOrderIdHi ?? 1n)
    .u64(args.clientOrderIdLo ?? nonce)
    .u8(args.gtiCount)
    .u8(args.atbCount)
    .finish();
}

function closeIx(tag: number, a: {
  signer: PublicKey;
  config: PublicKey;
  market: PublicKey;
  vault: PublicKey;
  vaultToken: PublicKey;
  position: PublicKey;
  userUsdc: PublicKey;
  bounty: PublicKey;
  usdc: PublicKey;
  withdrawQueue: PublicKey;
  args: CloseArgs;
  nonce: bigint;
} & TradeTail): TransactionInstruction {
  return new TransactionInstruction({
    programId: program,
    keys: [
      w(a.signer, true),
      r(a.config),
      w(a.market),
      w(a.vault),
      w(a.vaultToken),
      w(a.position),
      w(a.userUsdc),
      w(a.bounty),
      r(a.usdc),
      r(TOKEN_PROGRAM_ID),
      r(a.phoenix),
      r(a.hawkeye),
      w(a.log),
      w(a.global),
      w(a.trader),
      w(a.child),
      w(a.map),
      w(a.orderbook),
      w(a.spline),
      w(a.globalVault),
      w(a.withdrawQueue),
      r(a.flight),
      r(a.builderAuthority),
      w(a.builderTrader),
      r(a.flightGlobal),
      r(a.flightBuilder),
      ...a.gti.map((k) => w(k)),
      ...a.atb.map((k) => w(k)),
    ],
    data: encodeClose(tag, a.args, a.nonce),
  });
}

export function closeEarlyIx(a: Parameters<typeof closeIx>[1]): TransactionInstruction {
  return closeIx(TAG_CLOSE_EARLY, a);
}
export function settleIx(a: Parameters<typeof closeIx>[1]): TransactionInstruction {
  return closeIx(TAG_SETTLE, a);
}
export function tailIx(a: Parameters<typeof closeIx>[1]): TransactionInstruction {
  return closeIx(TAG_TAIL, a);
}

export function executeFillIx(a: {
  payer: PublicKey;
  config: PublicKey;
  market: PublicKey;
  vault: PublicKey;
  vaultToken: PublicKey;
  pending: PublicKey;
  position: PublicKey;
  userUsdc: PublicKey;
  usdc: PublicKey;
  nonce: bigint;
  gtiCount: number;
  atbCount: number;
} & TradeTail): TransactionInstruction {
  const data = new Writer().u8(TAG_EXECUTE).u64(a.nonce).u8(a.gtiCount).u8(a.atbCount).finish();
  return new TransactionInstruction({
    programId: program,
    keys: [
      w(a.payer, true),
      r(a.config),
      w(a.market),
      w(a.vault),
      w(a.vaultToken),
      w(a.pending),
      w(a.position),
      w(a.userUsdc),
      r(TOKEN_PROGRAM_ID),
      r(a.usdc),
      ...(() => {
        const tail = tailKeys(a);
        const flight = 15;
        return [...tail.slice(0, flight), r(SYSTEM_PROGRAM_ID), ...tail.slice(flight)];
      })(),
    ],
    data,
  });
}

export function refundPendingIx(a: {
  cranker: PublicKey;
  pending: PublicKey;
  vault: PublicKey;
  vaultToken: PublicKey;
  userUsdc: PublicKey;
  usdc: PublicKey;
  config: PublicKey;
  market: PublicKey;
  trader: PublicKey;
  nonce: bigint;
  gtiCount: number;
  atbCount: number;
}): TransactionInstruction {
  const data = new Writer().u8(TAG_REFUND).u64(a.nonce).u8(a.gtiCount).u8(a.atbCount).finish();
  return new TransactionInstruction({
    programId: program,
    keys: [
      w(a.cranker, true),
      w(a.pending),
      w(a.vault),
      w(a.vaultToken),
      w(a.userUsdc),
      r(a.usdc),
      r(a.config),
      w(a.market),
      r(TOKEN_PROGRAM_ID),
      r(a.trader),
    ],
    data,
  });
}

/** stage_open, then execute_fill. refund_pending is the expiry path. */
export function twoTxFallback(stage: Parameters<typeof stageOpenIx>[0], exec: Parameters<typeof executeFillIx>[0], refund: Parameters<typeof refundPendingIx>[0]) {
  return {
    stage: withBudget(stageOpenIx(stage)),
    execute: withBudget(executeFillIx(exec)),
    refund: withBudget(refundPendingIx(refund)),
  };
}

export function createAtaIdempotentIx(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  const ata = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0];
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [w(payer, true), w(ata), r(owner), r(mint), r(SYSTEM_PROGRAM_ID), r(TOKEN_PROGRAM_ID)],
    data: Buffer.from([1]),
  });
}
