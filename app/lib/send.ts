import { Keypair, Transaction, VersionedTransaction, Connection } from "@solana/web3.js";

const FORK = "http://127.0.0.1:8899";

export interface UnsignedTx {
  version: "v0";
  tx: string;
  blockhash: string;
  lastValidBlockHeight: number;
}

/** Sign with the browser key and submit to the local fork only. */
export async function signAndSend(built: UnsignedTx, secret: Uint8Array): Promise<string> {
  const connection = new Connection(FORK, "confirmed");
  const payer = Keypair.fromSecretKey(secret);
  const raw = Buffer.from(built.tx, "base64");
  let wire: Uint8Array;
  try {
    const tx = VersionedTransaction.deserialize(raw);
    tx.sign([payer]);
    wire = tx.serialize();
  } catch {
    const legacy = Transaction.from(raw);
    legacy.partialSign(payer);
    wire = legacy.serialize();
  }
  const signature = await connection.sendRawTransaction(wire, { skipPreflight: false });
  await connection.confirmTransaction(
    { signature, blockhash: built.blockhash, lastValidBlockHeight: built.lastValidBlockHeight },
    "confirmed",
  );
  const landed = await connection.getTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  if (!landed) throw new Error("transaction was not found after confirm");
  if (landed.meta?.err) {
    const logs = (landed.meta.logMessages ?? []).slice(-12).join("\n");
    throw new Error(`${JSON.stringify(landed.meta.err)}\n${logs}`);
  }
  return signature;
}

export function remember(entry: { signature: string; kind: string; symbol?: string; nonce?: string }): void {
  const key = "kevlar.sigs";
  const prev = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[];
  prev.unshift({ ...entry, ts: Date.now() });
  localStorage.setItem(key, JSON.stringify(prev.slice(0, 40)));
}
