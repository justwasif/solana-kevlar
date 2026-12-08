"use client";

import { useState } from "react";
import { useSession } from "./session";

const FORK_RPC = "http://127.0.0.1:8899";

export function Signature({ signature, testId }: { signature: string; testId?: string }) {
  const session = useSession();
  const [copied, setCopied] = useState(false);
  const cluster = session.network === "fork"
    ? `?cluster=custom&customUrl=${encodeURIComponent(FORK_RPC)}`
    : "";
  const href = `https://explorer.solana.com/tx/${signature}${cluster}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(signature);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <p className="sig-line">
      <span className="mono sig" data-testid={testId} title={signature}>{signature}</span>
      <button type="button" className="btn-ghost" onClick={() => { copy().catch(() => undefined); }}>{copied ? "Copied" : "Copy"}</button>
      <a className="btn-ghost" href={href} target="_blank" rel="noreferrer">Explorer</a>
    </p>
  );
}
