import { Connection } from "@solana/web3.js";
import { loadKeypair, loadManifest } from "@kevlar/sdk";
import { runCycle } from "./cycle.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const rpc = arg("--rpc") ?? "http://127.0.0.1:8899";
const manifestPath = arg("--manifest") ?? "fixtures/cache/fork/manifest.json";
const keyPath = arg("--keypair");
const dryRun = process.argv.includes("--dry-run");
const once = process.argv.includes("--once");
const interval = Number(arg("--interval") ?? "30");

if (!keyPath) {
  console.error("keeper: --keypair is required");
  process.exit(1);
}

const payer = loadKeypair(keyPath);
const manifest = loadManifest(manifestPath);
const connection = new Connection(rpc, "confirmed");

do {
  const result = await runCycle({ connection, payer, manifest, dryRun });
  console.log(JSON.stringify({ event: "cycle-done", signatures: result.signatures }));
  if (!once) await new Promise((r) => setTimeout(r, interval * 1000));
} while (!once);
