/**
 * Fork end-to-end path. Talks only to the local validator, through the SDK.
 * The validator must already be up (`scripts/fork-up.sh start`).
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AddressLookupTableProgram, Connection, Keypair, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { runCycle } from "@kevlar/keeper";
import {
  EMBER_PROGRAM_ID,
  FLICKER_PROGRAM_ID,
  FLIGHT_PROGRAM_ID,
  HAWKEYE_PROGRAM_ID,
  KEVLAR_PROGRAM_ID,
  PHOENIX_PROGRAM_ID,
  SPEC_PRIORS,
  STATUS_SETTLED,
  STATUS_TAILED,
  TOKEN_PROGRAM_ID,
  assertLanded,
  closeEarlyIx,
  configPda,
  createAtaIdempotentIx,
  createLookupTable,
  decodeConfig,
  decodeMarket,
  decodePosition,
  decodeVault,
  decodeVolHeader,
  extendLookupTable,
  findListed,
  gapPda,
  initMarketIx,
  initializeIx,
  instructionFromFixture,
  keypairByPubkey,
  loadManifest,
  nextOracleTimestamp,
  lpMintPda,
  programDataPda,
  marketPda,
  openIx,
  oracleUpdateData,
  overlayAccounts,
  phoenixTrader,
  positionPda,
  readClock,
  recordGapIx,
  recordHourlyIx,
  sendV0,
  settleIx,
  splineUpdateData,
  tailIx,
  traderPda,
  twoTxFallback,
  usdToTicks,
  vaultDepositIx,
  vaultPda,
  vaultTokenPda,
  vaultWithdrawIx,
  volPda,
  waitForLookupTable,
  withBudget,
  ticksToUsd,
  writeAccountJson,
} from "@kevlar/sdk";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const forkDir = join(root, "fixtures/cache/fork");
const rpc = process.env.KEVLAR_RPC ?? "http://127.0.0.1:8899";
const connection = new Connection(rpc, "confirmed");
const manifest = loadManifest(join(forkDir, "manifest.json"));
const w = manifest.wiring;
const payer = keypairByPubkey(manifest, forkDir, w.payer);
const user = keypairByPubkey(manifest, forkDir, w.user);

function pk(s: string): PublicKey {
  return new PublicKey(s);
}

function json(label: string, value: unknown): void {
  console.log(JSON.stringify({ label, value }, (_k, v) => {
    if (typeof v === "bigint") return v.toString();
    if (v && typeof v === "object" && "toBase58" in (v as object) && typeof (v as { toBase58?: unknown }).toBase58 === "function") {
      return (v as { toBase58: () => string }).toBase58();
    }
    return v;
  }));
}

async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[]): Promise<string> {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payer.publicKey;
  const latest = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = latest.blockhash;
  const uniq = new Map<string, Keypair>();
  uniq.set(payer.publicKey.toBase58(), payer);
  for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
  tx.sign(...uniq.values());
  try {
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    await connection.confirmTransaction({ signature, ...latest }, "confirmed");
    await assertLanded(connection, signature);
    console.log(JSON.stringify({ label, signature }));
    return signature;
  } catch (error) {
    const logs = (error as { logs?: string[] }).logs;
    console.log(JSON.stringify({ label, error: String(error), logs }));
    throw error;
  }
}

async function sendVersioned(label: string, ixs: TransactionInstruction[], signers: Keypair[], table: PublicKey): Promise<string> {
  const lookup = await waitForLookupTable(connection, table);
  try {
    const signature = await sendV0(connection, payer, ixs, signers.filter((s) => !s.publicKey.equals(payer.publicKey)), [lookup]);
    console.log(JSON.stringify({ label, signature, version: "v0" }));
    return signature;
  } catch (error) {
    const logs = (error as { logs?: string[] | null }).logs;
    console.log(JSON.stringify({ label, error: String(error), logs }));
    throw error;
  }
}

async function accountData(address: PublicKey): Promise<Buffer> {
  const account = await connection.getAccountInfo(address, "confirmed");
  if (!account) throw new Error(`missing ${address.toBase58()}`);
  return account.data;
}

function signersFor(ix: TransactionInstruction): Keypair[] {
  const out: Keypair[] = [];
  for (const key of ix.keys) {
    if (!key.isSigner) continue;
    if (key.pubkey.equals(payer.publicKey) || key.pubkey.equals(user.publicKey)) continue;
    out.push(keypairByPubkey(manifest, forkDir, key.pubkey.toBase58()));
  }
  return out;
}

interface PublishedMark { usd: number; ticks: string }

function publishedMark(symbol: string): PublishedMark | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(forkDir, "oracle-usd.json"), "utf8")) as Record<string, PublishedMark>;
    const row = raw[symbol];
    if (!row || !(row.usd > 0) || !row.ticks) return undefined;
    return row;
  } catch {
    return undefined;
  }
}

async function markRefresh(items: { symbol: string; usd?: number }[], moveSpline: boolean): Promise<TransactionInstruction[]> {
  const updates: { symbol: string; usd: number }[] = [];
  const splines: TransactionInstruction[] = [];
  for (const item of items) {
    const listed = findListed(await accountData(pk(w.map)), item.symbol);
    if (!listed) throw new Error(`${item.symbol} missing from perp asset map`);
    // Resend the USD that produced the current mark. Converting the mark back
    // to USD and publishing it again walks the price up, and the fill then
    // sits outside the 1% band.
    const known = publishedMark(item.symbol);
    const usd = item.usd ?? known?.usd ?? ticksToUsd(listed.markTicks, listed.tickSize, listed.baseLotDecimals);
    updates.push({ symbol: item.symbol, usd });
    if (!moveSpline) continue;
    const splineMeta = manifest.splines[item.symbol];
    if (!splineMeta) continue;
    let ticks = listed.markTicks;
    if (item.usd !== undefined) {
      const prep = instructionFromFixture(
        manifest.oracle,
        oracleUpdateData(nextOracleTimestamp(forkDir), [{ symbol: item.symbol, usd }]),
      );
      await send(`prep-mark-${item.symbol}`, [prep], signersFor(prep));
      const after = findListed(await accountData(pk(w.map)), item.symbol);
      if (!after) throw new Error(`${item.symbol} missing after the mark publish`);
      ticks = after.markTicks;
    }
    splines.push(instructionFromFixture(splineMeta, splineUpdateData(ticks)));
  }
  const timestamp = nextOracleTimestamp(forkDir);
  json("oracle-refresh", { timestamp: timestamp.toString(), updates, spline: moveSpline });
  return [instructionFromFixture(manifest.oracle, oracleUpdateData(timestamp, updates)), ...splines];
}

function bundle(budgeted: TransactionInstruction[], refresh: TransactionInstruction[]): TransactionInstruction[] {
    const [budget, ...rest] = budgeted;
  if (!budget) throw new Error("missing compute budget");
  return [budget, ...refresh, ...rest];
}

function refreshSigners(ixs: TransactionInstruction[]): Keypair[] {
  const out: Keypair[] = [];
  const seen = new Set<string>();
  for (const ix of ixs) {
    for (const signer of signersFor(ix)) {
      const key = signer.publicKey.toBase58();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(signer);
    }
  }
  return out;
}

async function show(label: string): Promise<void> {
  const config = decodeConfig(await accountData(configPda()[0]));
  const vault = decodeVault(await accountData(vaultPda()[0]));
  json(label, { config, vault });
}

async function restart(unix: bigint, slot: bigint, accounts: string): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn("bash", ["scripts/fork-up.sh", "restart", "--unix", unix.toString(), "--slot", slot.toString(), "--accounts", accounts], {
      cwd: root,
      stdio: "inherit",
    });
    child.on("exit", (code) => (code === 0 ? resolvePromise() : reject(new Error(`fork restart exit ${code}`))));
  });
}

async function dumpAccounts(dir: string): Promise<void> {
  const owners = [
    KEVLAR_PROGRAM_ID,
    PHOENIX_PROGRAM_ID,
    EMBER_PROGRAM_ID,
    TOKEN_PROGRAM_ID,
    HAWKEYE_PROGRAM_ID,
    FLIGHT_PROGRAM_ID,
    FLICKER_PROGRAM_ID,
    AddressLookupTableProgram.programId,
  ];
  const n = await overlayAccounts(connection, join(forkDir, "accounts"), dir, owners, new Set([manifest.mainnetPerpAssetMap]));
  json("overlay", { dir, accounts: n });
}

const gti = w.gti.map(pk);
const atb = w.atb.map(pk);
const trader = traderPda()[0];
const config = configPda()[0];
const vault = vaultPda()[0];
const vaultToken = vaultTokenPda()[0];
const lpMint = lpMintPda()[0];
const userLp = PublicKey.findProgramAddressSync(
  [user.publicKey.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), lpMint.toBuffer()],
  new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
)[0];

function marketOf(symbol: string, sub: number) {
  const meta = manifest.markets[symbol];
  if (!meta) throw new Error(`no ${symbol}`);
  const assetId = meta.assetId;
  return {
    symbol,
    assetId,
    market: marketPda(assetId)[0],
    vol: volPda(assetId)[0],
    gap: gapPda(assetId)[0],
    child: phoenixTrader(trader, 0, sub),
    orderbook: pk(meta.orderbook),
    spline: pk(meta.spline),
    tickSize: BigInt(meta.tickSize),
    baseLotDecimals: meta.baseLotDecimals,
  };
}

const sol = marketOf("SOL", 1);
const nvda = marketOf("NVDA", 2);
let nonce = 1n;
function nextNonce(): bigint {
  const n = nonce;
  nonce += 1n;
  return n;
}

function tradeTail(m: ReturnType<typeof marketOf>) {
  return {
    phoenix: pk(w.phoenix),
    hawkeye: pk(w.hawkeye),
    log: pk(w.log),
    global: pk(w.global),
    trader,
    child: m.child,
    map: pk(w.map),
    orderbook: m.orderbook,
    spline: m.spline,
    globalVault: pk(w.globalVault),
    flight: pk(w.flight),
    builderAuthority: pk(w.builderAuthority),
    builderTrader: pk(w.builderTrader),
    flightGlobal: pk(w.flightGlobal),
    flightBuilder: pk(w.flightBuilder),
    gti,
    atb,
  };
}

function openArgs(lots: bigint, n: bigint) {
  return {
    baseLots: lots,
    floorBps: 1000,
    tenor: 0,
    side: 0,
    slippageBps: 100,
    nonce: n,
    gtiCount: gti.length,
    atbCount: atb.length,
  };
}

async function main(): Promise<void> {
  const clock0 = await readClock(connection);
  json("clock", clock0);
  json("notes", manifest.notes);

  await send("initialize", withBudget(initializeIx({
    payer: payer.publicKey,
    config,
    vault,
    vaultToken,
    lpMint,
    usdc: pk(w.usdcMint),
    trader,
    programAccount: KEVLAR_PROGRAM_ID,
    programData: programDataPda()[0],
    map: pk(w.map),
    builder: pk(w.builderAuthority),
    args: {
      ...SPEC_PRIORS,
      maxPositionNotional: 1_000_000_000_000n,
      stalenessSecs: 3600,
      crankBounty: 1000n,
      maxSlippageBps: 100,
      maxBuilderFeeBps: 100,
    },
  })), [payer]);
  await show("after-initialize");

  await send("lp-ata", [createAtaIdempotentIx(payer.publicKey, user.publicKey, lpMint)], [payer]);

  for (const m of [sol, nvda]) {
    await send(`init-${m.symbol}`, withBudget(initMarketIx({
      payer: payer.publicKey,
      config,
      market: m.market,
      vol: m.vol,
      gap: m.gap,
      phoenix: pk(w.phoenix),
      log: pk(w.log),
      global: pk(w.global),
      trader,
      parent: pk(w.parent),
      child: m.child,
      map: pk(w.map),
      gti,
      atbCount: atb.length,
      symbol: m.symbol,
    })), [payer]);
    json(`market-${m.symbol}`, decodeMarket(await accountData(m.market)));
  }

  await send("vault-deposit", withBudget(vaultDepositIx({
    user: user.publicKey,
    config,
    vault,
    vaultToken,
    userUsdc: pk(w.userUsdc),
    lpMint,
    userLp,
    usdc: pk(w.usdcMint),
    trader,
    amount: 100_000_000_000n,
  })), [user]);
  await show("after-deposit");

  for (const m of [sol, nvda]) {
    await send(`hourly-${m.symbol}`, withBudget(recordHourlyIx({
      payer: payer.publicKey,
      config,
      market: m.market,
      vol: m.vol,
      map: pk(w.map),
    })), [payer]);
    json(`vol-${m.symbol}`, decodeVolHeader(await accountData(m.vol)));
  }
  await send("gap-nvda", withBudget(recordGapIx({
    payer: payer.publicKey,
    config,
    market: nvda.market,
    gap: nvda.gap,
    map: pk(w.map),
  })), [payer]);

  const open = (m: ReturnType<typeof marketOf>, n: bigint, lots = 100n) => openIx({
    user: user.publicKey,
    userTrader: pk(w.userTrader),
    config,
    market: m.market,
    vol: m.vol,
    gap: m.gap,
    vault,
    vaultToken,
    userUsdc: pk(w.userUsdc),
    usdc: pk(w.usdcMint),
    position: positionPda(user.publicKey, m.market, n)[0],
    ...tradeTail(m),
    args: openArgs(lots, n),
  });

  const exitIx = (kind: "close" | "settle" | "tail", m: ReturnType<typeof marketOf>, n: bigint, signer: PublicKey, slippage: number) => {
    const body = {
      signer,
      config,
      market: m.market,
      vault,
      vaultToken,
      position: positionPda(user.publicKey, m.market, n)[0],
      userUsdc: pk(w.userUsdc),
      bounty: pk(w.bounty),
      usdc: pk(w.usdcMint),
      withdrawQueue: pk(w.withdrawQueue),
      ...tradeTail(m),
      args: { slippageBps: slippage, gtiCount: gti.length, atbCount: atb.length },
      nonce: n,
    };
    if (kind === "close") return closeEarlyIx(body);
    if (kind === "settle") return settleIx(body);
    return tailIx(body);
  };

  const { address: alt, signature: altSig } = await createLookupTable(connection, payer);
  console.log(JSON.stringify({ label: "create-alt", signature: altSig, alt: alt.toBase58() }));

  async function cover(ixs: TransactionInstruction[]): Promise<void> {
    const lookup = await waitForLookupTable(connection, alt);
    const have = new Set(lookup.state.addresses.map((a) => a.toBase58()));
    const missing: PublicKey[] = [];
    const seen = new Set<string>();
    const add = (pubkey: PublicKey) => {
      const id = pubkey.toBase58();
      if (have.has(id) || seen.has(id)) return;
      seen.add(id);
      missing.push(pubkey);
    };
    for (const ix of ixs) {
      add(ix.programId);
      for (const key of ix.keys) add(key.pubkey);
    }
    if (missing.length === 0) return;
    const sigs = await extendLookupTable(connection, payer, alt, missing);
    for (const signature of sigs) console.log(JSON.stringify({ label: "extend-alt", signature, added: missing.length }));
  }

  async function sendTrade(
    label: string,
    body: TransactionInstruction,
    signers: Keypair[],
    refresh: { symbol: string; usd?: number }[],
    moveSpline = false,
  ): Promise<void> {
    const extra = await markRefresh(refresh, moveSpline);
    const budget = withBudget(body);
    const ixs = bundle(budget, extra);
    await cover(ixs);
    await sendVersioned(label, ixs, [...signers, ...refreshSigners(extra)], alt);
  }

  async function republish(label: string, items: { symbol: string; usd?: number }[], moveSpline: boolean): Promise<void> {
    const extra = await markRefresh(items, moveSpline);
    const oracleIx = extra[0];
    if (!oracleIx) throw new Error("oracle refresh empty");
    const budget = withBudget(oracleIx)[0];
    if (!budget) throw new Error("missing compute budget");
    const ixs = [budget, ...extra];
    await cover(ixs);
    await sendVersioned(label, ixs, refreshSigners(extra), alt);
  }

  // Each Phoenix child is registered with max_positions = 1, so SOL positions are sequential.
  // Pending opens expire after 30 slots, so every address the fallback will use is
  // written into the lookup table before stage, and execute is sent immediately after.
  const n1 = nextNonce();
  const n2 = nextNonce();
  const nTail = nextNonce();
  const nSettle = nextNonce();
  const nKeeper = nextNonce();
  const pending = PublicKey.findProgramAddressSync(
    [Buffer.from("pending"), user.publicKey.toBuffer(), (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n2); return b; })()],
    KEVLAR_PROGRAM_ID,
  )[0];
  const fallback = twoTxFallback(
    {
      user: user.publicKey,
      userTrader: pk(w.userTrader),
      config,
      market: sol.market,
      vol: sol.vol,
      gap: sol.gap,
      vault,
      vaultToken,
      userUsdc: pk(w.userUsdc),
      usdc: pk(w.usdcMint),
      pending,
      map: pk(w.map),
      args: openArgs(50n, n2),
    },
    {
      payer: payer.publicKey,
      config,
      market: sol.market,
      vault,
      vaultToken,
      pending,
      position: positionPda(user.publicKey, sol.market, n2)[0],
      userUsdc: pk(w.userUsdc),
      usdc: pk(w.usdcMint),
      nonce: n2,
      gtiCount: gti.length,
      atbCount: atb.length,
      ...tradeTail(sol),
    },
    {
      cranker: payer.publicKey,
      pending,
      vault,
      vaultToken,
      userUsdc: pk(w.userUsdc),
      usdc: pk(w.usdcMint),
      config,
      market: sol.market,
      trader,
      nonce: n2,
      gtiCount: gti.length,
      atbCount: atb.length,
    },
  );
  const warmOracle = instructionFromFixture(manifest.oracle, Buffer.alloc(1));
  const warmSplines = Object.values(manifest.splines).map((ix) => instructionFromFixture(ix, Buffer.alloc(1)));
  await cover([
    open(sol, n1),
    exitIx("close", sol, n1, user.publicKey, 100),
    ...fallback.stage,
    ...fallback.execute,
    ...fallback.refund,
    open(sol, nTail),
    exitIx("tail", sol, nTail, payer.publicKey, 100),
    open(sol, nSettle),
    open(nvda, nKeeper, 20n),
    exitIx("settle", sol, nSettle, payer.publicKey, 100),
    exitIx("settle", nvda, nKeeper, payer.publicKey, 100),
    warmOracle,
    ...warmSplines,
  ]);

  await sendTrade("open-sol", open(sol, n1), [user], [{ symbol: "SOL" }]);
  json("position-open", decodePosition(await accountData(positionPda(user.publicKey, sol.market, n1)[0])));
  await sendTrade("close-early", exitIx("close", sol, n1, user.publicKey, 100), [user], [{ symbol: "SOL" }]);
  json("position-closed", decodePosition(await accountData(positionPda(user.publicKey, sol.market, n1)[0])));

  const stageExtra = await markRefresh([{ symbol: "SOL" }], false);
  const execExtra = await markRefresh([{ symbol: "SOL" }], false);
  const stageIxs = bundle(fallback.stage, stageExtra);
  const execIxs = bundle(fallback.execute, execExtra);
  await sendVersioned("stage-open", stageIxs, [user, ...refreshSigners(stageExtra)], alt);
  await sendVersioned("execute-fill", execIxs, refreshSigners(execExtra), alt);
  json("position-staged", decodePosition(await accountData(positionPda(user.publicKey, sol.market, n2)[0])));
  await sendTrade("close-staged", exitIx("close", sol, n2, user.publicKey, 100), [user], [{ symbol: "SOL" }]);

  await sendTrade("open-tail", open(sol, nTail), [user], [{ symbol: "SOL" }]);
  const tailPos = decodePosition(await accountData(positionPda(user.publicKey, sol.market, nTail)[0]));
  json("position-tail-open", tailPos);
  const listed = findListed(await accountData(pk(w.map)), "SOL");
  if (!listed) throw new Error("SOL missing from fixture map");
  const known = publishedMark("SOL");
  const usd = known?.usd ?? ticksToUsd(listed.markTicks, listed.tickSize, listed.baseLotDecimals);
  const crashed = usd * 0.6;
  json("tail-price-plan", {
    usd,
    crashed,
    method: "republish the oracle at 60% of the live mark and move the spline by the same factor Phoenix used when the mark was first published. Maker orders were cancelled at fork start so the spline is the book.",
  });
  const tailBody = exitIx("tail", sol, nTail, payer.publicKey, 100);
  let tailed = false;
  try {
    await sendTrade("tail-stop", tailBody, [payer], [{ symbol: "SOL", usd: crashed }], true);
    tailed = true;
  } catch (error) {
    json("tail-with-spline-failed", { error: String(error), logs: (error as { logs?: string[] | null }).logs });
    try {
      await sendTrade("tail-stop-oracle-only", tailBody, [payer], [{ symbol: "SOL", usd: crashed }], false);
      tailed = true;
    } catch (again) {
      json("tail-oracle-failed", { error: String(again), logs: (again as { logs?: string[] | null }).logs });
    }
  }
  if (!tailed) {
    json("tail-price-fallback", {
      method: "rewrite SOL mark ticks to 60% and set mark_slot ahead of the clock so Hawkeye treats it as fresh, then restart the validator",
    });
    const clock = await readClock(connection);
    const dir = join(forkDir, "restart-price");
    await dumpAccounts(dir);
    const mapFile = JSON.parse(readFileSync(join(dir, `${w.map}.json`), "utf8")) as { account: { lamports: number; data: [string, string]; owner: string } };
    const data = Buffer.from(mapFile.account.data[0], "base64");
    const current = findListed(data, "SOL");
    if (!current) throw new Error("SOL missing in dumped map");
    const ticks = usdToTicks(crashed, current.tickSize, current.baseLotDecimals);
    const at = 48 + current.index * 1584;
    data.writeBigUInt64LE(clock.slot + 50_000n, at + 32);
    data.writeBigUInt64LE(ticks, at + 40);
    writeAccountJson(dir, w.map, mapFile.account.lamports, data, mapFile.account.owner);
    await restart(clock.unix, clock.slot, dir);
    const patched = withBudget(tailBody);
    await cover(patched);
    await sendVersioned("tail-stop-patched", patched, [payer], alt);
  }
  const tailedPos = decodePosition(await accountData(positionPda(user.publicKey, sol.market, nTail)[0]));
  json("position-tailed", tailedPos);
  if (tailedPos.status !== STATUS_TAILED) throw new Error(`tail left status ${tailedPos.status}`);
  json("mark-after-tail", findListed(await accountData(pk(w.map)), "SOL"));
  try {
    await republish("restore-sol", [{ symbol: "SOL", usd }], true);
  } catch (error) {
    json("restore-sol-failed", { error: String(error), logs: (error as { logs?: string[] | null }).logs });
  }

  await sendTrade("open-settle", open(sol, nSettle), [user], [{ symbol: "SOL" }]);
  await sendTrade("open-keeper", open(nvda, nKeeper, 20n), [user], [{ symbol: "NVDA" }]);
  json("position-settle-open", decodePosition(await accountData(positionPda(user.publicKey, sol.market, nSettle)[0])));
  json("position-keeper-open", decodePosition(await accountData(positionPda(user.publicKey, nvda.market, nKeeper)[0])));

  const keeperPreview = await markRefresh([{ symbol: "NVDA" }], false);
  await cover([...keeperPreview, exitIx("settle", nvda, nKeeper, payer.publicKey, 100)]);

  const beforeWarp = await readClock(connection);
  const restartDir = join(forkDir, "restart-settle");
  await dumpAccounts(restartDir);
  const targetUnix = beforeWarp.unix + 25n * 3600n;
  await restart(targetUnix, beforeWarp.slot, restartDir);
  const afterWarp = await readClock(connection);
  json("clock-after-warp", afterWarp);

  await sendTrade("settle", exitIx("settle", sol, nSettle, payer.publicKey, 100), [payer], [{ symbol: "SOL" }]);
  const settledPos = decodePosition(await accountData(positionPda(user.publicKey, sol.market, nSettle)[0]));
  json("position-settled", settledPos);
  if (settledPos.status !== STATUS_SETTLED) throw new Error(`settle left status ${settledPos.status}`);

  const cycle = await runCycle({
    connection,
    payer,
    manifest,
    dryRun: false,
    lookupTable: alt,
    prepareTrade: async (symbol) => {
      const ixs = await markRefresh([{ symbol }], false);
      return { ixs, signers: refreshSigners(ixs) };
    },
  });
  json("keeper-cycle", cycle);
  const kept = decodePosition(await accountData(positionPda(user.publicKey, nvda.market, nKeeper)[0]));
  json("position-keeper", kept);
  if (kept.status !== STATUS_SETTLED) throw new Error(`keeper left status ${kept.status}`);

  const vaultState = decodeVault(await accountData(vault));
  const free = vaultState.totalAssets > vaultState.lockedLiability ? vaultState.totalAssets - vaultState.lockedLiability : 0n;
  const withdrawShares = free > 1_000_000_000n ? 1_000_000_000n : free / 2n;
  if (withdrawShares <= 0n) throw new Error("nothing free to withdraw");
  await send("vault-withdraw", withBudget(vaultWithdrawIx({
    user: user.publicKey,
    config,
    vault,
    vaultToken,
    userUsdc: pk(w.userUsdc),
    lpMint,
    userLp,
    usdc: pk(w.usdcMint),
    trader,
    amount: withdrawShares,
  })), [user]);
  await show("after-withdraw");
  json("done", { settleNonce: nSettle.toString(), keeperNonce: nKeeper.toString(), tailNonce: nTail.toString() });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
