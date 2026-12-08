export const KEVLAR_IX_NAMES = [
  "initialize",
  "init_market",
  "vault_deposit",
  "vault_withdraw",
  "record_hourly_mark",
  "record_gap",
  "open_protected_perp",
  "close_early",
  "settle_position",
  "trigger_tail_stop",
  "stage_open",
  "execute_fill",
  "refund_pending",
] as const;

export function kevlarIxName(tag: number): string {
  return KEVLAR_IX_NAMES[tag] ?? `unknown_${tag}`;
}
