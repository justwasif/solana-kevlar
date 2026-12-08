import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  assertLanded,
  createLookupTable,
  extendLookupTable,
} from "@kevlar/sdk/alt";
import {
  decodeConfig,
  decodeMarket,
  decodePosition,
  decodeVault,
  type MarketAccount,
  type PositionAccount,
  type VaultAccount,
} from "@kevlar/sdk/accounts";
import {
  instructionFromFixture,
  keypairByPubkey,
  loadManifest,
  nextOracleTimestamp,
  oracleUpdateData,
  phoenixDiscriminant,
  readClock,
  splineUpdateData,
  type ForkManifest,
} from "@kevlar/sdk/fork";
import {
  EMBER_PROGRAM_ID,
  KEVLAR_PROGRAM_ID,
  PHOENIX_PROGRAM_ID,
  POSITION_SIZE,
  SPEC_PRIORS,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@kevlar/sdk/ids";
import {
  closeEarlyIx,
  createAtaIdempotentIx,
  initMarketIx,
  initializeIx,
  openIx,
  recordGapIx,
  recordHourlyIx,
  settleIx,
  tailIx,
  vaultDepositIx,
  vaultWithdrawIx,
  withBudget,
} from "@kevlar/sdk/instructions";
import {
  associatedTokenAddress,
  configPda,
  gapPda,
  lpMintPda,
  marketPda,
  phoenixTrader,
  programDataPda,
  positionPda,
  traderPda,
  vaultPda,
  vaultTokenPda,
  volPda,
} from "@kevlar/sdk/pdas";
import { PhoenixClient } from "@kevlar/sdk/phoenix";
import { findListed, ticksToUsd } from "@kevlar/sdk/perp";
import { readCompliance, type ComplianceCheck } from "../compliance.ts";
import { FORK_RPC, ROOT, forkConnection, publicError } from "./env.ts";

const FORK_DIR = join(ROOT, "fixtures/cache/fork");
const STATE_PATH = join(FORK_DIR, "app-state.json");
const ORDER = ["SOL", "BTC", "NVDA", "TSLA", "EURUSD", "GBPUSD"];

export interface AppState {
  alt?: string;
  oracleTs?: string;
}

interface BuiltTx {
  version: "v0";
  tx: string;
  blockhash: string;
  lastValidBlockHeight: number;
}

let queue: Promise<unknown> = Promise.resolve();

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function readState(): AppState {
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as AppState;
  } catch {
    return {};
  }
}

function writeState(state: AppState): void {
  writeFileSync(STATE_PATH, JSON.stringify(state));
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

function u64(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}

function pk(value: string, label: string): PublicKey {
  try {
    return new PublicKey(value);
  } catch {
    throw new Error(`${label} is not a public key`);
  }
}

const connection = forkConnection();

function manifest(): ForkManifest {
  return loadManifest(join(FORK_DIR, "manifest.json"));
}

function payerOf(m: ForkManifest): Keypair {
  return keypairByPubkey(m, FORK_DIR, m.wiring.payer);
}

async function rpcUp(): Promise<boolean> {
  try {
    await connection.getSlot("confirmed");
    return true;
  } catch {
    return false;
  }
}

async function sendLegacy(label: string, ixs: TransactionInstruction[], payer: Keypair, extra: Keypair[] = []): Promise<string> {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payer.publicKey;
  const latest = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = latest.blockhash;
  const uniq = new Map<string, Keypair>();
  uniq.set(payer.publicKey.toBase58(), payer);
  for (const key of extra) uniq.set(key.publicKey.toBase58(), key);
  tx.sign(...uniq.values());
  try {
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    await connection.confirmTransaction({ signature, ...latest }, "confirmed");
    await assertLanded(connection, signature);
    return signature;
  } catch (error) {
    const logs = (error as { logs?: string[] }).logs?.join("\n") ?? "";
    throw new Error(`${label}: ${publicError(error)}${logs ? `\n${logs}` : ""}`);
  }
}

async function account(address: PublicKey): Promise<Buffer | null> {
  const info = await connection.getAccountInfo(address, "confirmed");
  return info ? Buffer.from(info.data) : null;
}

function emberState(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [PHOENIX_PROGRAM_ID.toBuffer(), Buffer.from("state")],
    EMBER_PROGRAM_ID,
  )[0];
}

function emberVault(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [PHOENIX_PROGRAM_ID.toBuffer(), Buffer.from("vault")],
    EMBER_PROGRAM_ID,
  )[0];
}

function fakeMint(m: ForkManifest): PublicKey {
  const hit = m.keys.find((key) => key.seed === "fake-usdc");
  if (!hit) throw new Error("fake-usdc mint missing from the fork manifest");
  return new PublicKey(hit.pubkey);
}

function mintToIx(mint: PublicKey, dest: PublicKey, authority: PublicKey, amount: bigint): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 7;
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  });
}

function registerTraderIx(payer: PublicKey, authority: PublicKey, traderAccount: PublicKey): TransactionInstruction {
  const data = Buffer.concat([
    phoenixDiscriminant("register_trader"),
    u32(128),
    u32(0),
    Buffer.from([0, 0]),
  ]);
  const r = (pubkey: PublicKey, signer = false) => ({ pubkey, isSigner: signer, isWritable: false });
  const w = (pubkey: PublicKey, signer = false) => ({ pubkey, isSigner: signer, isWritable: true });
  return new TransactionInstruction({
    programId: PHOENIX_PROGRAM_ID,
    keys: [
      r(PHOENIX_PROGRAM_ID),
      r(new PublicKey(manifest().wiring.log)),
      r(new PublicKey(manifest().wiring.global)),
      w(payer, true),
      r(authority),
      w(traderAccount),
      r(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

function capabilitiesIx(payer: PublicKey, traderAccount: PublicKey): TransactionInstruction {
  const m = manifest();
  const body = Buffer.alloc(4 + 12);
  body.writeUInt32LE(6, 0);
  for (let i = 0; i < 6; i++) {
    body[4 + i * 2] = i;
    body[5 + i * 2] = 1;
  }
  const data = Buffer.concat([phoenixDiscriminant("set_trader_capabilities_delegated"), body]);
  const r = (pubkey: PublicKey, signer = false) => ({ pubkey, isSigner: signer, isWritable: false });
  const w = (pubkey: PublicKey, signer = false) => ({ pubkey, isSigner: signer, isWritable: true });
  return new TransactionInstruction({
    programId: PHOENIX_PROGRAM_ID,
    keys: [
      r(PHOENIX_PROGRAM_ID),
      r(new PublicKey(m.wiring.log)),
      r(new PublicKey(m.wiring.global)),
      r(payer, true),
      w(payer),
      w(traderAccount),
      ...m.wiring.gti.map((key) => w(new PublicKey(key))),
      ...m.wiring.atb.map((key) => w(new PublicKey(key))),
    ],
    data,
  });
}

async function complianceOf(user: PublicKey): Promise<ComplianceCheck> {
  const trader = phoenixTrader(user, 0, 0);
  const info = await connection.getAccountInfo(trader, "confirmed");
  return readCompliance(
    info ? new Uint8Array(info.data) : null,
    info ? info.owner : null,
    PHOENIX_PROGRAM_ID,
    trader,
    user,
  );
}

async function ensureAlt(payer: Keypair): Promise<PublicKey> {
  const state = readState();
  if (state.alt) {
    const info = await connection.getAccountInfo(new PublicKey(state.alt), "confirmed");
    if (info) return new PublicKey(state.alt);
  }
  const created = await createLookupTable(connection, payer);
  writeState({ ...readState(), alt: created.address.toBase58() });
  return created.address;
}

async function cover(payer: Keypair, alt: PublicKey, ixs: TransactionInstruction[]): Promise<void> {
  const current = await connection.getAddressLookupTable(alt);
  if (!current.value) throw new Error("lookup table missing");
  const have = new Set(current.value.state.addresses.map((key) => key.toBase58()));
  const missing: PublicKey[] = [];
  const seen = new Set<string>();
  const add = (key: PublicKey) => {
    const id = key.toBase58();
    if (have.has(id) || seen.has(id)) return;
    seen.add(id);
    missing.push(key);
  };
  for (const ix of ixs) {
    add(ix.programId);
    for (const meta of ix.keys) add(meta.pubkey);
  }
  if (missing.length === 0) return;
  await extendLookupTable(connection, payer, alt, missing);
}

function ixSigners(ix: TransactionInstruction, payer: Keypair): Keypair[] {
  const m = manifest();
  const out: Keypair[] = [];
  const seen = new Set<string>([payer.publicKey.toBase58()]);
  for (const meta of ix.keys) {
    if (!meta.isSigner) continue;
    const id = meta.pubkey.toBase58();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(keypairByPubkey(m, FORK_DIR, id));
  }
  return out;
}

/**
 * Publish `usd`, then point the spline at the mark Phoenix actually stored.
 * The returned instructions repeat that same USD (so the slot is fresh and the
 * price does not walk) and move the spline to those ticks.
 */
async function alignBook(symbol: string, usd: number): Promise<{ ixs: TransactionInstruction[]; quotePerLot: bigint }> {
  const m = manifest();
  const spline = m.splines[symbol];
  if (!spline) throw new Error(`${symbol} has no spline instruction`);
  const payer = payerOf(m);
  const publish = instructionFromFixture(m.oracle, oracleUpdateData(nextOracleTimestamp(FORK_DIR), [{ symbol, usd }]));
  await sendLegacy("mark", [publish], payer, ixSigners(publish, payer));
  const data = await account(new PublicKey(m.wiring.map));
  const listed = data ? findListed(data, symbol) : undefined;
  if (!listed) throw new Error(`${symbol} missing from the fork map`);
  const again = instructionFromFixture(m.oracle, oracleUpdateData(nextOracleTimestamp(FORK_DIR), [{ symbol, usd }]));
  return {
    ixs: [again, instructionFromFixture(spline, splineUpdateData(listed.markTicks))],
    quotePerLot: listed.markTicks * listed.tickSize,
  };
}

/** Current mainnet mark, then the fork map if the public API is down. */
async function markUsd(symbol: string): Promise<number> {
  try {
    const live = await new PhoenixClient().marketView(symbol);
    if (live.markUsd > 0) return live.markUsd;
  } catch {
    // The fork map still has the last published mark.
  }
  const m = manifest();
  const data = await account(new PublicKey(m.wiring.map));
  if (!data) throw new Error("fixture perp asset map missing");
  const listed = findListed(data, symbol);
  if (!listed) throw new Error(`${symbol} is not on the fork map`);
  return ticksToUsd(listed.markTicks, listed.tickSize, listed.baseLotDecimals);
}

function tradeTail(m: ForkManifest, market: MarketAccount) {
  const w = m.wiring;
  return {
    phoenix: new PublicKey(w.phoenix),
    hawkeye: new PublicKey(w.hawkeye),
    log: new PublicKey(w.log),
    global: new PublicKey(w.global),
    trader: traderPda()[0],
    child: market.childTrader,
    map: new PublicKey(w.map),
    orderbook: market.orderbook,
    spline: market.spline,
    globalVault: new PublicKey(w.globalVault),
    flight: new PublicKey(w.flight),
    builderAuthority: new PublicKey(w.builderAuthority),
    builderTrader: new PublicKey(w.builderTrader),
    flightGlobal: new PublicKey(w.flightGlobal),
    flightBuilder: new PublicKey(w.flightBuilder),
    gti: w.gti.map((key) => new PublicKey(key)),
    atb: w.atb.map((key) => new PublicKey(key)),
  };
}

async function loadMarket(symbol: string): Promise<{ market: PublicKey; account: MarketAccount; vol: PublicKey; gap: PublicKey }> {
  const meta = manifest().markets[symbol];
  if (!meta) throw new Error(`${symbol} is not listed on the local fork`);
  const market = marketPda(meta.assetId)[0];
  const data = await account(market);
  if (!data) throw new Error(`${symbol} market is not initialized on the fork`);
  return { market, account: decodeMarket(data), vol: volPda(meta.assetId)[0], gap: gapPda(meta.assetId)[0] };
}

async function partialSign(ixs: TransactionInstruction[], user: PublicKey, payer: Keypair): Promise<BuiltTx> {
  const alt = await ensureAlt(payer);
  await cover(payer, alt, ixs);
  const lookup = await connection.getAddressLookupTable(alt);
  if (!lookup.value) throw new Error("lookup table missing");
  const latest = await connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: latest.blockhash,
    instructions: ixs,
  }).compileToV0Message([lookup.value]);
  const tx = new VersionedTransaction(message);
  const required = message.staticAccountKeys.slice(0, message.header.numRequiredSignatures);
  const signers: Keypair[] = [];
  for (const key of required) {
    if (key.equals(user)) continue;
    signers.push(keypairByPubkey(manifest(), FORK_DIR, key.toBase58()));
  }
  tx.sign(signers);
  const sim = await connection.simulateTransaction(tx, { sigVerify: false });
  if (sim.value.err) {
    const logs = (sim.value.logs ?? []).join("\n");
    throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)}\n${logs}`);
  }
  return {
    version: "v0",
    tx: Buffer.from(
      (tx.serialize as (config: { requireAllSignatures: boolean }) => Uint8Array)({
        requireAllSignatures: false,
      }),
    ).toString("base64"),
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  };
}

async function bootstrapInner(): Promise<{ signatures: string[]; markets: string[] }> {
  if (!(await rpcUp())) throw new Error("local fork is not running");
  const m = manifest();
  const payer = payerOf(m);
  const signatures: string[] = [];
  const config = configPda()[0];
  const vault = vaultPda()[0];
  const vaultToken = vaultTokenPda()[0];
  const lpMint = lpMintPda()[0];
  const trader = traderPda()[0];
  const usdc = new PublicKey(m.wiring.usdcMint);
  if (!trader.equals(new PublicKey(m.wiring.trader))) throw new Error("trader pda does not match the fixture");

  if (!(await account(config))) {
    signatures.push(await sendLegacy("initialize", withBudget(initializeIx({
      payer: payer.publicKey,
      config,
      vault,
      vaultToken,
      lpMint,
      usdc,
      trader,
      programAccount: KEVLAR_PROGRAM_ID,
      programData: programDataPda()[0],
      map: new PublicKey(m.wiring.map),
      builder: new PublicKey(m.wiring.builderAuthority),
      args: {
        ...SPEC_PRIORS,
        maxPositionNotional: 1_000_000_000_000n,
        stalenessSecs: 3600,
        crankBounty: 1000n,
        maxSlippageBps: 100,
        maxBuilderFeeBps: 100,
      },
    })), payer));
  }

  const symbols = ORDER.filter((symbol) => m.markets[symbol]);
  for (const symbol of symbols) {
    const meta = m.markets[symbol];
    if (!meta) continue;
    const market = marketPda(meta.assetId)[0];
    if (await account(market)) continue;
    const cfg = decodeConfig((await account(config)) ?? Buffer.alloc(0));
    const child = phoenixTrader(trader, 0, cfg.nextSubaccount);
    signatures.push(await sendLegacy(`init-${symbol}`, withBudget(initMarketIx({
      payer: payer.publicKey,
      config,
      market,
      vol: volPda(meta.assetId)[0],
      gap: gapPda(meta.assetId)[0],
      phoenix: new PublicKey(m.wiring.phoenix),
      log: new PublicKey(m.wiring.log),
      global: new PublicKey(m.wiring.global),
      trader,
      parent: new PublicKey(m.wiring.parent),
      child,
      map: new PublicKey(m.wiring.map),
      gti: m.wiring.gti.map((key) => new PublicKey(key)),
      atbCount: m.wiring.atb.length,
      symbol,
    })), payer));
  }

  for (const symbol of symbols) {
    const meta = m.markets[symbol];
    if (!meta) continue;
    try {
      signatures.push(await sendLegacy(`hourly-${symbol}`, withBudget(recordHourlyIx({
        payer: payer.publicKey,
        config,
        market: marketPda(meta.assetId)[0],
        vol: volPda(meta.assetId)[0],
        map: new PublicKey(m.wiring.map),
      })), payer));
    } catch {
      // A second boot inside the hour is rate-limited. The launch floor still prices.
    }
    if (symbol === "NVDA" || symbol === "TSLA") {
      try {
        signatures.push(await sendLegacy(`gap-${symbol}`, withBudget(recordGapIx({
          payer: payer.publicKey,
          config,
          market: marketPda(meta.assetId)[0],
          gap: gapPda(meta.assetId)[0],
          map: new PublicKey(m.wiring.map),
        })), payer));
      } catch {
        // Gap recording is permissionless and session-shaped. A no-op failure is not fatal.
      }
    }
  }
  await ensureAlt(payer);
  return { signatures, markets: symbols };
}

export function bootstrapFork(): Promise<{ signatures: string[]; markets: string[] }> {
  return serialized(bootstrapInner);
}

export async function forkStatus(): Promise<{ running: boolean; rpc: string }> {
  return { running: await rpcUp(), rpc: FORK_RPC };
}

export async function airdrop(userText: string): Promise<string> {
  if (!(await rpcUp())) throw new Error("local fork is not running");
  const user = pk(userText, "user");
  const signature = await connection.requestAirdrop(user, 2_000_000_000);
  const latest = await connection.getLatestBlockhash("confirmed");
  await connection.confirmTransaction({ signature, ...latest }, "confirmed");
  await assertLanded(connection, signature);
  return signature;
}

export async function onboard(userText: string): Promise<{ signatures: string[]; compliance: ComplianceCheck; trader: string }> {
  return serialized(async () => {
    await bootstrapInner();
    const user = pk(userText, "user");
    const trader = phoenixTrader(user, 0, 0);
    const existing = await complianceOf(user);
    const signatures: string[] = [];
    if (!existing.pass) {
      const m = manifest();
      const payer = payerOf(m);
      if (!existing.exists) {
        signatures.push(await sendLegacy("register-trader", withBudget(registerTraderIx(payer.publicKey, user, trader)), payer));
      }
      if (!existing.capabilitiesOk || !existing.exists) {
        signatures.push(await sendLegacy("capabilities", withBudget(capabilitiesIx(payer.publicKey, trader)), payer));
      }
    }
    const compliance = await complianceOf(user);
    return { signatures, compliance, trader: trader.toBase58() };
  });
}

export async function compliance(userText: string): Promise<{ compliance: ComplianceCheck; trader: string }> {
  const user = pk(userText, "user");
  const trader = phoenixTrader(user, 0, 0);
  if (!(await rpcUp())) return { compliance: await Promise.resolve(readCompliance(null, null, PHOENIX_PROGRAM_ID, trader, user)), trader: trader.toBase58() };
  return { compliance: await complianceOf(user), trader: trader.toBase58() };
}

const FUND_ATOMS = 10_000_000_000n;

export async function buildFund(userText: string): Promise<BuiltTx> {
  return serialized(async () => {
    await bootstrapInner();
    const user = pk(userText, "user");
    const m = manifest();
    const payer = payerOf(m);
    const fake = fakeMint(m);
    const usdc = new PublicKey(m.wiring.usdcMint);
    const fakeAta = associatedTokenAddress(user, fake);
    const usdcAta = associatedTokenAddress(user, usdc);
    const ixs = [
      ...withBudget(createAtaIdempotentIx(payer.publicKey, user, fake)),
      createAtaIdempotentIx(payer.publicKey, user, usdc),
      mintToIx(fake, fakeAta, payer.publicKey, FUND_ATOMS),
      new TransactionInstruction({
        programId: EMBER_PROGRAM_ID,
        keys: [
          { pubkey: user, isSigner: true, isWritable: false },
          { pubkey: emberState(), isSigner: false, isWritable: false },
          { pubkey: fake, isSigner: false, isWritable: false },
          { pubkey: usdc, isSigner: false, isWritable: true },
          { pubkey: fakeAta, isSigner: false, isWritable: true },
          { pubkey: usdcAta, isSigner: false, isWritable: true },
          { pubkey: emberVault(), isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([phoenixDiscriminant("deposit"), u64(FUND_ATOMS)]),
      }),
    ];
    return partialSign(ixs, user, payer);
  });
}

function vaultAccounts(user: PublicKey, m: ForkManifest) {
  const usdc = new PublicKey(m.wiring.usdcMint);
  const lpMint = lpMintPda()[0];
  return {
    user,
    config: configPda()[0],
    vault: vaultPda()[0],
    vaultToken: vaultTokenPda()[0],
    userUsdc: associatedTokenAddress(user, usdc),
    lpMint,
    userLp: associatedTokenAddress(user, lpMint),
    usdc,
    trader: traderPda()[0],
  };
}

export async function buildDeposit(userText: string, amount: bigint): Promise<BuiltTx> {
  return serialized(async () => {
    await bootstrapInner();
    if (amount <= 0n) throw new Error("deposit amount is zero");
    const user = pk(userText, "user");
    const m = manifest();
    const payer = payerOf(m);
    const accounts = vaultAccounts(user, m);
    const ixs = [
      ...withBudget(createAtaIdempotentIx(payer.publicKey, user, accounts.usdc)),
      createAtaIdempotentIx(payer.publicKey, user, accounts.lpMint),
      vaultDepositIx({ ...accounts, amount }),
    ];
    return partialSign(ixs, user, payer);
  });
}

export async function buildWithdraw(userText: string, shares: bigint): Promise<BuiltTx> {
  return serialized(async () => {
    await bootstrapInner();
    if (shares <= 0n) throw new Error("withdraw amount is zero");
    const user = pk(userText, "user");
    const m = manifest();
    const accounts = vaultAccounts(user, m);
    return partialSign(withBudget(vaultWithdrawIx({ ...accounts, amount: shares })), user, payerOf(m));
  });
}

export async function buildOpen(input: {
  user: string;
  symbol: string;
  notional: bigint;
  side: "long" | "short";
  tenor: "24h" | "7d";
  floorBps: number;
  nonce: bigint;
}): Promise<BuiltTx> {
  return serialized(async () => {
    await bootstrapInner();
    if (input.floorBps <= 0 || input.floorBps >= 3500) throw new Error("floor must be between 1 and 3499 bps");
    const user = pk(input.user, "user");
    const check = await complianceOf(user);
    if (!check.pass) throw new Error("Phoenix trader is not onboarded on this fork");
    const loaded = await loadMarket(input.symbol);
    const usd = await markUsd(input.symbol);
    const m = manifest();
    const refresh = await alignBook(input.symbol, usd);
    if (refresh.quotePerLot <= 0n) throw new Error("mark is zero");
    const lots = input.notional / refresh.quotePerLot;
    if (lots < 1n) throw new Error(`notional is below one base lot (mark about $${usd.toFixed(2)})`);
    const payer = payerOf(m);
    const usdc = new PublicKey(m.wiring.usdcMint);
    const position = positionPda(user, loaded.market, input.nonce)[0];
    const open = openIx({
      user,
      userTrader: phoenixTrader(user, 0, 0),
      config: configPda()[0],
      market: loaded.market,
      vol: loaded.vol,
      gap: loaded.gap,
      vault: vaultPda()[0],
      vaultToken: vaultTokenPda()[0],
      userUsdc: associatedTokenAddress(user, usdc),
      usdc,
      position,
      ...tradeTail(m, loaded.account),
      args: {
        baseLots: lots,
        floorBps: input.floorBps,
        tenor: input.tenor === "24h" ? 0 : 1,
        side: input.side === "long" ? 0 : 1,
        slippageBps: 100,
        nonce: input.nonce,
        gtiCount: m.wiring.gti.length,
        atbCount: m.wiring.atb.length,
      },
    });
    const [budget, ix] = withBudget(open);
    if (!budget || !ix) throw new Error("missing instruction");
    return partialSign([budget, ...refresh.ixs, ix], user, payer);
  });
}

export async function buildClose(input: {
  user: string;
  symbol: string;
  nonce: bigint;
  kind: "close" | "settle" | "tail";
}): Promise<BuiltTx> {
  return serialized(async () => {
    await bootstrapInner();
    const user = pk(input.user, "user");
    const loaded = await loadMarket(input.symbol);
    const m = manifest();
    const usd = await markUsd(input.symbol);
    const usdc = new PublicKey(m.wiring.usdcMint);
    const position = positionPda(user, loaded.market, input.nonce)[0];
    const body = {
      signer: user,
      config: configPda()[0],
      market: loaded.market,
      vault: vaultPda()[0],
      vaultToken: vaultTokenPda()[0],
      position,
      userUsdc: associatedTokenAddress(user, usdc),
      bounty: new PublicKey(m.wiring.bounty),
      usdc,
      withdrawQueue: new PublicKey(m.wiring.withdrawQueue),
      ...tradeTail(m, loaded.account),
      args: {
        slippageBps: 100,
        gtiCount: m.wiring.gti.length,
        atbCount: m.wiring.atb.length,
      },
      nonce: input.nonce,
    };
    const ix = input.kind === "close" ? closeEarlyIx(body) : input.kind === "settle" ? settleIx(body) : tailIx(body);
    const refresh = await alignBook(input.symbol, usd);
    const [budget, trade] = withBudget(ix);
    if (!budget || !trade) throw new Error("missing instruction");
    return partialSign([budget, ...refresh.ixs, trade], user, payerOf(m));
  });
}

export interface ForkView {
  running: boolean;
  initialized: boolean;
  clock: { slot: string; unix: string } | null;
  vault: {
    totalAssets: string;
    lockedLiability: string;
    lpSupply: string;
    marginPosted: string;
    cryptoG: string;
    equityG: string;
    fxG: string;
  } | null;
  markets: {
    symbol: string;
    assetId: number;
    grossLong: string;
    grossShort: string;
    bucket: number;
    markUsd: number;
  }[];
  symbols: string[];
}

function vaultView(vault: VaultAccount): ForkView["vault"] {
  return {
    totalAssets: vault.totalAssets.toString(),
    lockedLiability: vault.lockedLiability.toString(),
    lpSupply: vault.lpSupply.toString(),
    marginPosted: vault.marginPosted.toString(),
    cryptoG: vault.cryptoG.toString(),
    equityG: vault.equityG.toString(),
    fxG: vault.fxG.toString(),
  };
}

export async function forkView(): Promise<ForkView> {
  const running = await rpcUp();
  const symbols = ORDER.filter((symbol) => manifest().markets[symbol]);
  if (!running) return { running, initialized: false, clock: null, vault: null, markets: [], symbols };
  const clock = await readClock(connection).catch(() => null);
  const configData = await account(configPda()[0]);
  if (!configData) return { running, initialized: false, clock: clock && { slot: clock.slot.toString(), unix: clock.unix.toString() }, vault: null, markets: [], symbols };
  const vaultData = await account(vaultPda()[0]);
  const markets = [];
  for (const symbol of symbols) {
    const meta = manifest().markets[symbol];
    if (!meta) continue;
    const data = await account(marketPda(meta.assetId)[0]);
    if (!data) continue;
    const decoded = decodeMarket(data);
    markets.push({
      symbol,
      assetId: meta.assetId,
      grossLong: decoded.grossLong.toString(),
      grossShort: decoded.grossShort.toString(),
      bucket: decoded.bucket,
      markUsd: await markUsd(symbol).catch(() => 0),
    });
  }
  return {
    running,
    initialized: true,
    clock: clock && { slot: clock.slot.toString(), unix: clock.unix.toString() },
    vault: vaultData ? vaultView(decodeVault(vaultData)) : null,
    markets,
    symbols,
  };
}

export interface PositionView {
  pubkey: string;
  symbol: string;
  status: number;
  side: number;
  floorBps: number;
  stopBps: number;
  baseLots: string;
  notional: string;
  pOpen: string;
  cumFundingOpen: string;
  premium: string;
  fundingReserve: string;
  marginPosted: string;
  openTs: string;
  expiryTs: string;
  nonce: string;
  markQpl: string;
  cumFunding: string;
}

export async function positionsOf(userText: string): Promise<PositionView[]> {
  if (!(await rpcUp())) return [];
  const user = pk(userText, "user");
  const found = await connection.getProgramAccounts(KEVLAR_PROGRAM_ID, {
    commitment: "confirmed",
    filters: [
      { dataSize: POSITION_SIZE },
      { memcmp: { offset: 24, bytes: user.toBase58() } },
    ],
  });
  const m = manifest();
  const mapData = await account(new PublicKey(m.wiring.map));
  const out: PositionView[] = [];
  for (const row of found) {
    let position: PositionAccount;
    try {
      position = decodePosition(row.account.data);
    } catch {
      continue;
    }
    const marketData = await account(position.market);
    if (!marketData) continue;
    const market = decodeMarket(marketData);
    const listed = mapData ? findListed(mapData, market.symbol) : undefined;
    out.push({
      pubkey: row.pubkey.toBase58(),
      symbol: market.symbol,
      status: position.status,
      side: position.side,
      floorBps: position.floorBps,
      stopBps: position.stopBps,
      baseLots: position.baseLots.toString(),
      notional: position.notional.toString(),
      pOpen: position.pOpen.toString(),
      cumFundingOpen: position.cumFundingOpen.toString(),
      premium: position.premium.toString(),
      fundingReserve: position.fundingReserve.toString(),
      marginPosted: position.marginPosted.toString(),
      openTs: position.openTs.toString(),
      expiryTs: position.expiryTs.toString(),
      nonce: position.nonce.toString(),
      markQpl: listed ? (listed.markTicks * listed.tickSize).toString() : "0",
      cumFunding: listed ? listed.cumFunding.toString() : "0",
    });
  }
  out.sort((a, b) => (a.nonce < b.nonce ? 1 : -1));
  return out;
}

export async function balancesOf(userText: string): Promise<{ sol: string; usdc: string; lp: string }> {
  const user = pk(userText, "user");
  if (!(await rpcUp())) return { sol: "0", usdc: "0", lp: "0" };
  const m = manifest();
  const usdc = new PublicKey(m.wiring.usdcMint);
  const lp = lpMintPda()[0];
  const [sol, usdcBal, lpBal] = await Promise.all([
    connection.getBalance(user, "confirmed"),
    connection.getTokenAccountBalance(associatedTokenAddress(user, usdc), "confirmed").catch(() => null),
    connection.getTokenAccountBalance(associatedTokenAddress(user, lp), "confirmed").catch(() => null),
  ]);
  return {
    sol: sol.toString(),
    usdc: usdcBal?.value.amount ?? "0",
    lp: lpBal?.value.amount ?? "0",
  };
}
