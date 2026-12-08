import { PublicKey, SystemProgram } from "@solana/web3.js";

export const KEVLAR_PROGRAM_ID = new PublicKey("y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu");
export const PHOENIX_PROGRAM_ID = new PublicKey("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
export const EMBER_PROGRAM_ID = new PublicKey("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");
export const HAWKEYE_PROGRAM_ID = new PublicKey("RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj");
export const FLIGHT_PROGRAM_ID = new PublicKey("F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W");
export const FLICKER_PROGRAM_ID = new PublicKey("FLickryJ5sBSyBRj7sSzMnsP93jvPxEqNKjvG49q9CEU");
export const PERP_ASSET_MAP_MAINNET = new PublicKey("2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC");
export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const CLOCK_SYSVAR = new PublicKey("SysvarC1ock11111111111111111111111111111111");
export const SYSTEM_PROGRAM_ID = SystemProgram.programId;
export const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

export const TAG_INITIALIZE = 0;
export const TAG_INIT_MARKET = 1;
export const TAG_VAULT_DEPOSIT = 2;
export const TAG_VAULT_WITHDRAW = 3;
export const TAG_RECORD_HOURLY = 4;
export const TAG_RECORD_GAP = 5;
export const TAG_OPEN = 6;
export const TAG_CLOSE_EARLY = 7;
export const TAG_SETTLE = 8;
export const TAG_TAIL = 9;
export const TAG_STAGE = 10;
export const TAG_EXECUTE = 11;
export const TAG_REFUND = 12;

export const CONFIG_SIZE = 340;
export const VAULT_SIZE = 176;
export const MARKET_SIZE = 176;
export const POSITION_SIZE = 168;
export const PENDING_SIZE = 232;
export const VOL_SLOTS = 168;
export const VOL_SIZE = 36 + VOL_SLOTS * 16;
export const GAP_SLOTS = 12;
export const GAP_SIZE = 16 + GAP_SLOTS * 24;

export const CONFIG_MAGIC = 0x4b564c5f43464731n;
export const VAULT_MAGIC = 0x4b564c5f56415554n;
export const MARKET_MAGIC = 0x4b564c5f4d4b5431n;
export const POSITION_MAGIC = 0x4b564c5f504f5331n;
export const PENDING_MAGIC = 0x4b564c5f50454e44n;
export const VOL_MAGIC = 0x4b564c5f564f4c31n;
export const GAP_MAGIC = 0x4b564c5f47415031n;

export const STATUS_OPEN = 1;
export const STATUS_SETTLED = 2;
export const STATUS_TAILED = 3;
export const STOP_BPS = 3500;
export const HOUR_GAP_SECS = 3300;
export const COMPUTE_UNIT_LIMIT = 1_400_000;

/** Priors that reproduce SPEC §5 and the LiteSVM initialize. */
export const SPEC_PRIORS = {
  launchSigmaCrypto: 800_000_000_000n,
  launchSigmaEquity: 500_000_000_000n,
  launchSigmaFx: 400_000_000_000n,
  lambdaCrypto: 8_000_000_000_000n,
  lambdaEquity: 3_000_000_000_000n,
  lambdaFx: 2_000_000_000_000n,
  muCrypto: 45_000_000n,
  muEquity: 35_000_000n,
  muFx: 20_000_000n,
  weekendGapPer1k: 1_200_000n,
};
