import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  configPda,
  decodeConfig,
  decodeMarket,
  decodePosition,
  decodeVault,
  assertLanded,
  decodeVolHeader,
  findListed,
  gapPda,
  KEVLAR_PROGRAM_ID,
  MARKET_MAGIC,
  MARKET_SIZE,
  markQpl,
  POSITION_SIZE,
  positionPda,
  readClock,
  recordGapIx,
  recordHourlyIx,
  sendV0,
  settleIx,
  STATUS_OPEN,
  tailIx,
  vaultPda,
  volPda,
  waitForLookupTable,
  withBudget,
  type ForkManifest,
} from "@kevlar/sdk";
import { decide, type PositionSnap } from "./decide.ts";

export interface KeeperConfig {
  connection: Connection;
  payer: Keypair;
  manifest: ForkManifest;
  dryRun: boolean;
  programId?: PublicKey;
  /** v0 table for settle/tail. Hawkeye rejects a mark that is more than a few slots old, so those cranks are bundled with a same-transaction oracle republish on the fork. */
  lookupTable?: PublicKey;
  prepareTrade?: (symbol: string) => Promise<{ ixs: TransactionInstruction[]; signers: Keypair[] }>;
}

export interface CycleResult {
  unix: string;
  slot: string;
  hourly: string[];
  gaps: string[];
  settles: string[];
  tails: string[];
  signatures: { label: string; signature: string }[];
}

function log(event: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

function pk(s: string): PublicKey {
  return new PublicKey(s);
}

/** Vault and market accounts are both 176 bytes, so a dataSize scan is not a market list. */
export function isMarketAccount(data: Uint8Array): boolean {
  if (data.length < 8) return false;
  let magic = 0n;
  for (let i = 0; i < 8; i += 1) magic |= BigInt(data[i]!) << (8n * BigInt(i));
  return magic === MARKET_MAGIC;
}

export async function runCycle(cfg: KeeperConfig): Promise<CycleResult> {
  const programId = cfg.programId ?? KEVLAR_PROGRAM_ID;
  const clock = await readClock(cfg.connection);
  const w = cfg.manifest.wiring;
  const mapKey = pk(w.map);
  const mapAccount = await cfg.connection.getAccountInfo(mapKey, "confirmed");
  if (!mapAccount) throw new Error("fixture perp asset map missing");
  const configKey = configPda(programId)[0];
  const configAccount = await cfg.connection.getAccountInfo(configKey, "confirmed");
  if (!configAccount) throw new Error("config missing");
  const config = decodeConfig(configAccount.data);
  const vaultKey = vaultPda(programId)[0];
  const vaultAccount = await cfg.connection.getAccountInfo(vaultKey, "confirmed");
  if (!vaultAccount) throw new Error("vault missing");
  const vault = decodeVault(vaultAccount.data);

  const marketRows = await cfg.connection.getProgramAccounts(programId, {
    commitment: "confirmed",
    filters: [{ dataSize: MARKET_SIZE }],
  });
  const positionRows = await cfg.connection.getProgramAccounts(programId, {
    commitment: "confirmed",
    filters: [{ dataSize: POSITION_SIZE }],
  });

  const decoded = new Map<string, ReturnType<typeof decodeMarket>>();
  const snaps = [];
  for (const row of marketRows) {
    if (!isMarketAccount(row.account.data)) continue;
    const market = decodeMarket(row.account.data);
    decoded.set(row.pubkey.toBase58(), market);
    const vol = await cfg.connection.getAccountInfo(volPda(market.assetId, programId)[0], "confirmed");
    const header = vol ? decodeVolHeader(vol.data) : { lastTs: 0n };
    const listed = findListed(mapAccount.data, market.symbol);
    snaps.push({
      symbol: market.symbol,
      bucket: market.bucket,
      market: row.pubkey.toBase58(),
      volLastTs: header.lastTs,
      markQpl: listed ? markQpl(listed.markTicks, listed.tickSize || market.tickSize) : 0n,
    });
  }

  const posByAddr = new Map<string, ReturnType<typeof decodePosition>>();
  const posSnaps: PositionSnap[] = [];
  for (const row of positionRows) {
    let pos;
    try {
      pos = decodePosition(row.account.data);
    } catch {
      continue;
    }
    if (pos.status !== STATUS_OPEN) continue;
    const address = row.pubkey.toBase58();
    posByAddr.set(address, pos);
    posSnaps.push({
      address,
      status: pos.status,
      side: pos.side,
      market: pos.market.toBase58(),
      pOpen: pos.pOpen,
      stopBps: pos.stopBps,
      expiryTs: pos.expiryTs,
      nonce: pos.nonce,
    });
  }

  const plan = decide(clock.unix, snaps, posSnaps);
  const result: CycleResult = {
    unix: clock.unix.toString(),
    slot: clock.slot.toString(),
    hourly: plan.hourly.map((m) => m.symbol),
    gaps: plan.gaps.map((m) => m.symbol),
    settles: plan.settles.map((p) => p.address),
    tails: plan.tails.map((p) => p.address),
    signatures: [],
  };
  log("cycle", {
    dryRun: cfg.dryRun,
    unix: result.unix,
    slot: result.slot,
    hourly: result.hourly,
    gaps: result.gaps,
    settles: result.settles,
    tails: result.tails,
  });

  const gti = w.gti.map(pk);
  const atb = w.atb.map(pk);
  const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], versioned = false) => {
    if (cfg.dryRun) {
      log("dry-run", { label });
      result.signatures.push({ label, signature: "dry-run" });
      return;
    }
    try {
      let signature: string;
      if (versioned && cfg.lookupTable) {
        const table = await waitForLookupTable(cfg.connection, cfg.lookupTable);
        signature = await sendV0(cfg.connection, cfg.payer, ixs, signers, [table]);
      } else {
        const tx = new Transaction().add(...ixs);
        const uniq = new Map<string, Keypair>();
        uniq.set(cfg.payer.publicKey.toBase58(), cfg.payer);
        for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
        signature = await sendAndConfirmTransaction(cfg.connection, tx, [...uniq.values()], { commitment: "confirmed" });
        await assertLanded(cfg.connection, signature);
      }
      log("sent", { label, signature });
      result.signatures.push({ label, signature });
    } catch (error) {
      const logs = (error as { logs?: string[] | null }).logs;
      log("send-failed", { label, error: String(error), logs });
      throw error;
    }
  };

  for (const m of plan.hourly) {
    const market = decoded.get(m.market);
    if (!market) continue;
    await send(
      `hourly:${m.symbol}`,
      withBudget(recordHourlyIx({
        payer: cfg.payer.publicKey,
        config: configPda(programId)[0],
        market: pk(m.market),
        vol: volPda(market.assetId, programId)[0],
        map: mapKey,
      })),
    );
  }
  for (const m of plan.gaps) {
    const market = decoded.get(m.market);
    if (!market) continue;
    await send(
      `gap:${m.symbol}`,
      withBudget(recordGapIx({
        payer: cfg.payer.publicKey,
        config: configPda(programId)[0],
        market: pk(m.market),
        gap: gapPda(market.assetId, programId)[0],
        map: mapKey,
      })),
    );
  }

  const closeOne = async (kind: "settle" | "tail", snap: PositionSnap) => {
    const pos = posByAddr.get(snap.address);
    const market = pos ? decoded.get(pos.market.toBase58()) : undefined;
    if (!pos || !market) return;
    if (!pos.owner.equals(pk(w.user))) {
      log("skip-owner", { kind, position: snap.address, owner: pos.owner.toBase58() });
      return;
    }
    const derived = positionPda(pos.owner, pos.market, pos.nonce, programId)[0];
    const body = {
      signer: cfg.payer.publicKey,
      config: configKey,
      market: pos.market,
      vault: vaultKey,
      vaultToken: vault.vaultToken,
      position: derived,
      userUsdc: pk(w.userUsdc),
      bounty: pk(w.bounty),
      usdc: config.usdcMint,
      withdrawQueue: pk(w.withdrawQueue),
      phoenix: pk(w.phoenix),
      hawkeye: pk(w.hawkeye),
      log: pk(w.log),
      global: pk(w.global),
      trader: config.trader,
      child: market.childTrader,
      map: mapKey,
      orderbook: market.orderbook,
      spline: market.spline,
      globalVault: pk(w.globalVault),
      flight: pk(w.flight),
      builderAuthority: pk(w.builderAuthority),
      builderTrader: pk(w.builderTrader),
      flightGlobal: pk(w.flightGlobal),
      flightBuilder: pk(w.flightBuilder),
      gti,
      atb,
      args: { slippageBps: 100, gtiCount: gti.length, atbCount: atb.length },
      nonce: pos.nonce,
    };
    const ix = kind === "settle" ? settleIx(body) : tailIx(body);
    const prep = cfg.prepareTrade ? await cfg.prepareTrade(market.symbol) : { ixs: [], signers: [] };
    const [budget, crank] = withBudget(ix);
    await send(`${kind}:${market.symbol}:${pos.nonce}`, [budget, ...prep.ixs, crank], prep.signers, true);
  };
  for (const p of plan.tails) await closeOne("tail", p);
  for (const p of plan.settles) await closeOne("settle", p);
  return result;
}
