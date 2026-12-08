import { type Connection, type VersionedTransactionResponse } from "@solana/web3.js";
import { KEVLAR_PROGRAM_ID } from "@kevlar/sdk/ids";
import { kevlarIxName } from "../ix-names.ts";
import { FORK_RPC, forkConnection, mainnetConnection } from "./env.ts";

export interface ProofRow {
  signature: string;
  slot: number;
  time: number | null;
  err: string | null;
  instructions: string[];
  fills: string[];
}

function rowsFrom(tx: VersionedTransactionResponse, signature: string): ProofRow {
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses });
  const names: string[] = [];
  const compiled = tx.transaction.message.compiledInstructions;
  for (const ix of compiled) {
    const program = keys.get(ix.programIdIndex);
    if (!program || !program.equals(KEVLAR_PROGRAM_ID)) continue;
    names.push(kevlarIxName(ix.data[0] ?? 255));
  }
  const fills = (tx.meta?.logMessages ?? []).filter((line) =>
    line.includes("kevlar:") || line.includes("Program return") || line.includes("Program data:"),
  );
  return {
    signature,
    slot: tx.slot,
    time: tx.blockTime ?? null,
    err: tx.meta?.err ? JSON.stringify(tx.meta.err) : null,
    instructions: names,
    fills,
  };
}

async function recent(connection: Connection, limit: number): Promise<ProofRow[]> {
  let signatures: { signature: string }[] = [];
  try {
    signatures = await connection.getSignaturesForAddress(KEVLAR_PROGRAM_ID, { limit }, "confirmed");
  } catch {
    return [];
  }
  const out: ProofRow[] = [];
  for (const row of signatures) {
    const tx = await connection.getTransaction(row.signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (!tx) continue;
    out.push(rowsFrom(tx, row.signature));
  }
  return out;
}

export async function proof(network: string): Promise<{ network: string; rpc: string; rows: ProofRow[] }> {
  if (network === "fork") {
    return { network, rpc: FORK_RPC, rows: await recent(forkConnection(), 20) };
  }
  const rows = await recent(mainnetConnection(), 12);
  return { network: "mainnet", rpc: "mainnet-read-only", rows };
}

export function programId(): string {
  return KEVLAR_PROGRAM_ID.toBase58();
}
