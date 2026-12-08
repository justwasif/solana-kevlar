/**
 * Point every fork market at the current mainnet mark.
 * Reads the public Phoenix API (no key). Falls back to a read-only mainnet
 * account read of the PerpAssetMap. Never sends a mainnet transaction.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, PublicKey, Transaction, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import { fetchPerpAssetMap, findListed, ticksToUsd } from "@kevlar/sdk/perp";
import { PhoenixClient } from "@kevlar/sdk/phoenix";
import {
  cancelAllIx,
  instructionFromFixture,
  keypairByPubkey,
  loadManifest,
  nextOracleTimestamp,
  oracleUpdateData,
  orderbookTrader,
  splineUpdateData,
} from "@kevlar/sdk/fork";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const forkDir = join(root, "fixtures/cache/fork");
const manifest = loadManifest(join(forkDir, "manifest.json"));
const connection = new Connection("http://127.0.0.1:8899", "confirmed");

function mainnetUrl(): string | null {
  try {
    const text = readFileSync(join(root, ".env.local"), "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("RPC_URL_MAINNET=")) continue;
      return trimmed.slice("RPC_URL_MAINNET=".length).replace(/^["']|["']$/g, "");
    }
  } catch {
    return null;
  }
  return null;
}

async function liveUsd(symbol: string): Promise<number> {
  try {
    const view = await new PhoenixClient().marketView(symbol);
    if (view.markUsd > 0) return view.markUsd;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${symbol}: api mark failed (${message.replace(/https?:\/\/\S+/g, "<rpc>")})`);
  }
  const url = mainnetUrl();
  if (!url) throw new Error(`${symbol}: no API mark and RPC_URL_MAINNET is unset`);
  const map = new PublicKey(manifest.mainnetPerpAssetMap);
  const listed = (await fetchPerpAssetMap(new Connection(url, "confirmed"), map)).find((m) => m.symbol === symbol);
  if (!listed) throw new Error(`${symbol} is not on the mainnet PerpAssetMap`);
  const usd = ticksToUsd(listed.markTicks, listed.tickSize, listed.baseLotDecimals);
  if (!(usd > 0)) throw new Error(`${symbol} mainnet mark is zero`);
  return usd;
}

function signersFor(ixs: TransactionInstruction[], payer: Keypair): Keypair[] {
  const signers = new Map<string, Keypair>();
  signers.set(payer.publicKey.toBase58(), payer);
  for (const ix of ixs) {
    for (const meta of ix.keys) {
      if (!meta.isSigner) continue;
      const id = meta.pubkey.toBase58();
      if (signers.has(id)) continue;
      signers.set(id, keypairByPubkey(manifest, forkDir, id));
    }
  }
  return [...signers.values()];
}

/** Legacy transactions stay under the packet limit. Cancels go out before the new mark. */
async function land(payer: Keypair, ixs: TransactionInstruction[]): Promise<string[]> {
  const signatures: string[] = [];
  let batch: TransactionInstruction[] = [];
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const sending = batch;
    batch = [];
    const latest = await connection.getLatestBlockhash("confirmed");
    const tx = new Transaction().add(...sending);
    tx.feePayer = payer.publicKey;
    tx.recentBlockhash = latest.blockhash;
    tx.sign(...signersFor(sending, payer));
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    await connection.confirmTransaction({ signature, ...latest }, "confirmed");
    signatures.push(signature);
  };
  for (const ix of ixs) {
    if (batch.length > 0) {
      const latest = await connection.getLatestBlockhash("confirmed");
      const trial = new Transaction().add(...batch, ix);
      trial.feePayer = payer.publicKey;
      trial.recentBlockhash = latest.blockhash;
      trial.sign(...signersFor([...batch, ix], payer));
      if (trial.serialize().length > 1100) await flush();
    }
    batch.push(ix);
  }
  await flush();
  return signatures;
}

async function main(): Promise<void> {
  const symbols = Object.keys(manifest.markets).sort();
  const updates: { symbol: string; usd: number }[] = [];
  for (const symbol of symbols) {
    const usd = await liveUsd(symbol);
    updates.push({ symbol, usd });
    console.log(`${symbol} $${usd}`);
  }
  const payer = keypairByPubkey(manifest, forkDir, manifest.wiring.payer);
  const maker = orderbookTrader(manifest, forkDir);
  const cancels = [
    ...symbols.flatMap((symbol) => {
      const ix = manifest.cancels[symbol];
      return ix ? [instructionFromFixture(ix)] : [];
    }),
  ];
  if (cancels.length === 0) {
    const w = manifest.wiring;
    for (const symbol of symbols) {
      const meta = manifest.markets[symbol];
      if (!meta) continue;
      cancels.push(cancelAllIx({
        authority: maker.authority.publicKey,
        trader: maker.trader,
        map: new PublicKey(w.map),
        orderbook: new PublicKey(meta.orderbook),
        spline: new PublicKey(meta.spline),
        global: new PublicKey(w.global),
        log: new PublicKey(w.log),
        gti: w.gti.map((key) => new PublicKey(key)),
        atb: w.atb.map((key) => new PublicKey(key)),
      }));
    }
  }
  if (cancels.length > 0) {
    const cleared = await land(payer, cancels);
    console.log(`fork makers cancelled ${cleared[cleared.length - 1]}`);
  }
  const oracleIxs = updates.map((update) => {
    const timestamp = nextOracleTimestamp(forkDir);
    return instructionFromFixture(manifest.oracle, oracleUpdateData(timestamp, [update]));
  });
  const oracleSigs = await land(payer, oracleIxs);
  const map = await connection.getAccountInfo(new PublicKey(manifest.wiring.map), "confirmed");
  if (!map) throw new Error("fork perp asset map missing after the oracle update");
  const record: Record<string, { usd: number; ticks: string }> = {};
  const splines = updates.map((update) => {
    const spline = manifest.splines[update.symbol];
    const listed = findListed(map.data, update.symbol);
    if (!spline || !listed) throw new Error(`${update.symbol} has no spline or mark`);
    record[update.symbol] = { usd: update.usd, ticks: listed.markTicks.toString() };
    return instructionFromFixture(spline, splineUpdateData(listed.markTicks));
  });
  writeFileSync(join(forkDir, "oracle-usd.json"), JSON.stringify(record));
  const splineSigs = await land(payer, splines);
  console.log(`fork marks ${oracleSigs[oracleSigs.length - 1]} ${splineSigs[splineSigs.length - 1]}`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message.replace(/https?:\/\/\S+/g, "<rpc>"));
  process.exit(1);
});
