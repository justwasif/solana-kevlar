import { PublicKey } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
  FLIGHT_PROGRAM_ID,
  KEVLAR_PROGRAM_ID,
  PHOENIX_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "./ids.ts";

export function programDataPda(program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([program.toBuffer()], BPF_LOADER_UPGRADEABLE_PROGRAM_ID);
}

export function configPda(program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("config")], program);
}

export function traderPda(program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("kevlar-trader")], program);
}

export function vaultPda(program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("tail-vault")], program);
}

export function vaultTokenPda(program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("vault-token")], program);
}

export function lpMintPda(program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("lp-mint")], program);
}

function assetLe(assetId: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(assetId);
  return b;
}

export function marketPda(assetId: number, program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("market"), assetLe(assetId)], program);
}

export function volPda(assetId: number, program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("vol"), assetLe(assetId)], program);
}

export function gapPda(assetId: number, program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("gap"), assetLe(assetId)], program);
}

export function positionPda(user: PublicKey, market: PublicKey, nonce: bigint, program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  const n = Buffer.alloc(8);
  n.writeBigUInt64LE(nonce);
  return PublicKey.findProgramAddressSync([Buffer.from("pos"), user.toBuffer(), market.toBuffer(), n], program);
}

export function pendingPda(user: PublicKey, nonce: bigint, program = KEVLAR_PROGRAM_ID): [PublicKey, number] {
  const n = Buffer.alloc(8);
  n.writeBigUInt64LE(nonce);
  return PublicKey.findProgramAddressSync([Buffer.from("pending"), user.toBuffer(), n], program);
}

/** Phoenix trader PDA. Seeds: ["trader", authority, [pdaIndex, subaccount]]. */
export function phoenixTrader(authority: PublicKey, pdaIndex: number, subaccount: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("trader"), authority.toBuffer(), Buffer.from([pdaIndex & 0xff, subaccount & 0xff])],
    PHOENIX_PROGRAM_ID,
  )[0];
}

export function splinePda(orderbook: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("spline"), orderbook.toBuffer()], PHOENIX_PROGRAM_ID)[0];
}

export function globalVaultPda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), mint.toBuffer()], PHOENIX_PROGRAM_ID)[0];
}

export function flightGlobalPda(): PublicKey {
  return PublicKey.findProgramAddressSync([PHOENIX_PROGRAM_ID.toBuffer(), Buffer.from("global_state")], FLIGHT_PROGRAM_ID)[0];
}

export function flightBuilderPda(authority: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [PHOENIX_PROGRAM_ID.toBuffer(), authority.toBuffer(), Buffer.from("builder_state")],
    FLIGHT_PROGRAM_ID,
  )[0];
}

export function associatedTokenAddress(owner: PublicKey, mint: PublicKey, tokenProgram = TOKEN_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0];
}
