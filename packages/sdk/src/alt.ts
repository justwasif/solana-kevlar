import {
  AddressLookupTableAccount,
  AddressLookupTableProgram,
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

export async function createLookupTable(
  connection: Connection,
  payer: Keypair,
  recentSlot?: number,
): Promise<{ address: PublicKey; signature: string }> {
  const slot = recentSlot ?? (await connection.getSlot("confirmed"));
  let last: unknown;
  for (let back = 1; back <= 32; back *= 2) {
    const trySlot = slot > back ? slot - back : 0;
    const [ix, address] = AddressLookupTableProgram.createLookupTable({
      authority: payer.publicKey,
      payer: payer.publicKey,
      recentSlot: trySlot,
    });
    try {
      const signature = await sendV0(connection, payer, [ix], []);
      return { address, signature };
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

export async function extendLookupTable(
  connection: Connection,
  payer: Keypair,
  table: PublicKey,
  addresses: PublicKey[],
): Promise<string[]> {
  const sigs: string[] = [];
  for (let i = 0; i < addresses.length; i += 20) {
    const chunk = addresses.slice(i, i + 20);
    const ix = AddressLookupTableProgram.extendLookupTable({
      payer: payer.publicKey,
      authority: payer.publicKey,
      lookupTable: table,
      addresses: chunk,
    });
    sigs.push(await sendV0(connection, payer, [ix], []));
  }
  const extendedAt = await connection.getSlot("confirmed");
  for (let i = 0; i < 40; i++) {
    const slot = await connection.getSlot("confirmed");
    if (slot > extendedAt) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  return sigs;
}

export async function waitForLookupTable(connection: Connection, address: PublicKey): Promise<AddressLookupTableAccount> {
  for (let i = 0; i < 30; i++) {
    const res = await connection.getAddressLookupTable(address);
    if (res.value && res.value.state.addresses.length > 0) return res.value;
    await new Promise((r) => setTimeout(r, 500));
  }
  const last = await connection.getAddressLookupTable(address);
  if (!last.value) throw new Error("lookup table missing");
  return last.value;
}

export async function sendV0(
  connection: Connection,
  payer: Keypair,
  instructions: TransactionInstruction[],
  extra: Keypair[],
  tables: AddressLookupTableAccount[] = [],
): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions,
  }).compileToV0Message(tables);
  const tx = new VersionedTransaction(message);
  const signers = [payer, ...extra.filter((k) => !k.publicKey.equals(payer.publicKey))];
  tx.sign(signers);
  const sim = await connection.simulateTransaction(tx, { sigVerify: false });
  if (sim.value.err) {
    const err = new Error(`simulation failed: ${JSON.stringify(sim.value.err)}`);
    (err as Error & { logs?: string[] | null }).logs = sim.value.logs;
    throw err;
  }
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  await assertLanded(connection, signature);
  return signature;
}

/** confirmTransaction resolves when the signature lands, including failed instructions. */
export async function assertLanded(connection: Connection, signature: string): Promise<void> {
  let landed: Awaited<ReturnType<Connection["getTransaction"]>> = null;
  for (let i = 0; i < 12; i++) {
    landed = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (landed) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!landed) throw new Error(`transaction ${signature} not found after confirm`);
  if (landed.meta?.err) {
    const err = new Error(`transaction failed: ${JSON.stringify(landed.meta.err)}`);
    (err as Error & { logs?: string[] | null }).logs = landed.meta.logMessages ?? null;
    throw err;
  }
}
