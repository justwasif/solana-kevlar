export function usdToAtoms(input: string): bigint {
  const text = input.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error("amount must be a positive number");
  const [whole, frac = ""] = text.split(".");
  if (whole.length > 12) throw new Error("amount is too large");
  if (frac.length > 6) throw new Error("USDC has 6 decimals");
  return BigInt(whole) * 1_000_000n + BigInt((frac + "000000").slice(0, 6));
}

export function atomsToUsd(atoms: bigint, digits = 2): string {
  const neg = atoms < 0n;
  const v = neg ? -atoms : atoms;
  const scale = 10n ** BigInt(digits);
  const base = 1_000_000n / scale;
  const rounded = (v + base / 2n) / base;
  const whole = rounded / scale;
  const frac = (rounded % scale).toString().padStart(digits, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${frac}`;
}

export function pctFromScaled(scaled: bigint): string {
  const bps = (scaled < 0n ? -scaled : scaled) * 10_000n / 1_000_000_000_000n;
  const whole = bps / 100n;
  const frac = (bps % 100n).toString().padStart(2, "0");
  return `${scaled < 0n ? "-" : ""}${whole.toString()}.${frac}%`;
}

export function usdNumber(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  return `${sign}${abs.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function shortKey(key: string): string {
  if (key.length < 12) return key;
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export function shortSig(sig: string): string {
  if (sig.length < 16) return sig;
  return `${sig.slice(0, 8)}…${sig.slice(-8)}`;
}
