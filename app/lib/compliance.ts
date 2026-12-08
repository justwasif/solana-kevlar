import { PublicKey } from "@solana/web3.js";

/** Phoenix REQUIRED_TRADER_CAPABILITIES: place market, deposit, withdraw. */
export const REQUIRED_TRADER_CAPABILITIES = (1 << 2) | (1 << 4) | (1 << 5);

export interface ComplianceCheck {
  exists: boolean;
  ownerIsPhoenix: boolean;
  pdaMatches: boolean;
  authorityMatches: boolean;
  flags: number;
  capabilitiesOk: boolean;
  pass: boolean;
}

export function readCompliance(
  data: Uint8Array | null,
  owner: PublicKey | null,
  phoenixProgram: PublicKey,
  expectedTrader: PublicKey,
  expectedAuthority: PublicKey,
): ComplianceCheck {
  const blank: ComplianceCheck = {
    exists: false,
    ownerIsPhoenix: false,
    pdaMatches: false,
    authorityMatches: false,
    flags: 0,
    capabilitiesOk: false,
    pass: false,
  };
  if (!data || data.length < 100 || !owner) return blank;
  const key = new PublicKey(data.subarray(24, 56));
  const authority = new PublicKey(data.subarray(56, 88));
  const flags = new DataView(data.buffer, data.byteOffset + 96, 4).getUint32(0, true);
  const ownerIsPhoenix = owner.equals(phoenixProgram);
  const pdaMatches = key.equals(expectedTrader);
  const authorityMatches = authority.equals(expectedAuthority);
  const capabilitiesOk = (flags & REQUIRED_TRADER_CAPABILITIES) === REQUIRED_TRADER_CAPABILITIES;
  return {
    exists: true,
    ownerIsPhoenix,
    pdaMatches,
    authorityMatches,
    flags,
    capabilitiesOk,
    pass: ownerIsPhoenix && pdaMatches && authorityMatches && capabilitiesOk,
  };
}
