"use client";

import { useEffect, useState } from "react";
import { fundingPaid, realizedPnl } from "@kevlar/sdk/pricing";
import { atomsToUsd } from "@/lib/format";
import { postJson } from "@/lib/client-api";
import { remember, signAndSend, type UnsignedTx } from "@/lib/send";
import { Signature } from "./sig";
import { useSession, useSigner } from "./session";

interface PositionView {
  pubkey: string;
  symbol: string;
  status: number;
  side: number;
  floorBps: number;
  stopBps: number;
  baseLots: string;
  notional: string;
  pOpen: string;
  cumFundingOpen: string;
  premium: string;
  fundingReserve: string;
  openTs: string;
  expiryTs: string;
  nonce: string;
  markQpl: string;
  cumFunding: string;
}

interface LocalSig { signature: string; kind: string; ts: number; symbol?: string; nonce?: string }

const STATUS = ["", "open", "settled", "tailed"];

function forkTime(unix: bigint): string {
  const n = Number(unix);
  if (!Number.isFinite(n) || n <= 0) return "n/a";
  return new Date(n * 1000).toISOString().replace(".000Z", "Z").replace("T", " ");
}

function until(now: bigint, expiry: bigint): string {
  const delta = expiry - now;
  if (delta <= 0n) return "expired";
  const s = Number(delta);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h left`;
  if (h > 0) return `${h}h ${m}m left`;
  return `${m}m left`;
}

function PnlBar({ net, notional, floorBps, stopBps }: { net: bigint; notional: bigint; floorBps: number; stopBps: number }) {
  const left = -Math.max(stopBps, floorBps, 1);
  const right = Math.max(stopBps, 1);
  const span = right - left;
  const place = (bps: number) => `${((Math.max(left, Math.min(right, bps)) - left) / span) * 100}%`;
  const pnlBps = notional > 0n ? Number((net * 10_000n) / notional) : 0;
  return (
    <div className="pnl" aria-label="PnL versus the floor and the stop">
      <div className="pnl-track">
        <span className="pnl-mark stop" style={{ left: place(-stopBps) }} />
        <span className="pnl-mark floor" style={{ left: place(-floorBps) }} />
        <span className="pnl-now" style={{ left: place(pnlBps) }} />
      </div>
      <div className="pnl-legend">
        <span>stop −{(stopBps / 100).toFixed(0)}%</span>
        <span>floor −{(floorBps / 100).toFixed(floorBps % 100 === 0 ? 0 : 1)}%</span>
        <span>now {(pnlBps / 100).toFixed(1)}%</span>
      </div>
    </div>
  );
}

export function Positions() {
  const session = useSession();
  const signer = useSigner();
  const [rows, setRows] = useState<PositionView[]>([]);
  const [unix, setUnix] = useState(0n);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [sigs, setSigs] = useState<LocalSig[]>([]);
  const [loading, setLoading] = useState(true);

  async function load() {
    if (session.network !== "fork" || !signer.pubkey) {
      setRows([]);
      setLoading(false);
      return;
    }
    const [accountRes, stateRes] = await Promise.all([
      fetch(`/api/fork/account?user=${signer.pubkey}`),
      fetch("/api/fork/state"),
    ]);
    try {
      const account = await accountRes.json() as { positions?: PositionView[]; error?: string };
      const state = await stateRes.json() as { clock?: { unix: string } | null };
      if (account.error) throw new Error(account.error);
      setRows(account.positions ?? []);
      setUnix(state.clock ? BigInt(state.clock.unix) : 0n);
      setSigs(JSON.parse(localStorage.getItem("kevlar.sigs") ?? "[]") as LocalSig[]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load().catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    const t = setInterval(() => { load().catch(() => undefined); }, 8000);
    return () => clearInterval(t);
  }, [session.network, signer.pubkey]);

  async function act(row: PositionView, kind: "close" | "settle" | "tail") {
    if (!signer.secret) {
      setError("Close from the fork dev wallet. A browser wallet can sign the same transaction if it holds this key.");
      return;
    }
    setBusy(kind);
    setError("");
    try {
      const built = await postJson<UnsignedTx>("/api/fork/build", {
        action: "close",
        kind,
        user: signer.pubkey,
        symbol: row.symbol,
        nonce: row.nonce,
      });
      const signature = await signAndSend(built, signer.secret);
      remember({ signature, kind, symbol: row.symbol, nonce: row.nonce });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  }

  if (session.network === "mainnet") {
    return <section className="card"><h2>Positions</h2><p>Mainnet is read-only and the program is not deployed there, so there are no Kevlar positions to show.</p></section>;
  }

  return (
    <section className="card stack">
      <h2>Positions</h2>
      <p className="muted">PnL is marked against the fork&apos;s Phoenix mark. Take profit is close-early, and only while the loss is still above the floor. Settle waits for the fork clock. The tail stop is live once the mark is 35% through the open fill.</p>
      {loading && rows.length === 0 && <p className="muted">Loading positions…</p>}
      {!loading && rows.length === 0 && <p>No positions for this wallet yet. Open one from Trade.</p>}
      {busy && <p className="muted">{busy}</p>}
      {rows.map((row) => {
        const side = row.side === 0 ? "long" as const : "short" as const;
        const pnl = realizedPnl(side, BigInt(row.baseLots), BigInt(row.pOpen), BigInt(row.markQpl));
        const funding = fundingPaid(side, BigInt(row.baseLots), BigInt(row.cumFundingOpen), BigInt(row.cumFunding));
        const net = pnl - funding;
        const floor = (BigInt(row.notional) * BigInt(row.floorBps)) / 10_000n;
        const above = net > -floor;
        const expired = unix >= BigInt(row.expiryTs);
        const openPx = BigInt(row.pOpen);
        const mark = BigInt(row.markQpl);
        const breached = row.side === 0
          ? mark * 10_000n < openPx * BigInt(10_000 - row.stopBps)
          : mark * 10_000n > openPx * BigInt(10_000 + row.stopBps);
        const timeline = sigs.filter((sig) => sig.symbol === row.symbol || sig.nonce === row.nonce);
        return (
          <article key={row.pubkey} className="card" data-testid="position-row">
            <div className="row"><strong>{row.symbol} {side}</strong><span data-testid="position-status">{STATUS[row.status] ?? row.status}</span></div>
            <div className="row"><span>Notional</span><span className="num">${atomsToUsd(BigInt(row.notional))}</span></div>
            <div className="row"><span>Live PnL − funding</span><span className={net >= 0n ? "good num" : "bad num"}>${atomsToUsd(net, 4)}</span></div>
            {row.status === 1 && <PnlBar net={net} notional={BigInt(row.notional)} floorBps={row.floorBps} stopBps={row.stopBps} />}
            <div className="row"><span>Premium / reserve</span><span className="num">${atomsToUsd(BigInt(row.premium), 4)} / ${atomsToUsd(BigInt(row.fundingReserve), 4)}</span></div>
            <div className="row"><span>Opened</span><span className="num">{forkTime(BigInt(row.openTs))}</span></div>
            <div className="row"><span>Expiry</span><span className="num">{forkTime(BigInt(row.expiryTs))} · {until(unix, BigInt(row.expiryTs))}</span></div>
            {row.status === 1 && (
              <div className="actions">
                <button type="button" className="btn primary" data-testid="close" disabled={Boolean(busy) || !above} onClick={() => act(row, "close")}>Take profit</button>
                <button type="button" className="btn" data-testid="settle" disabled={Boolean(busy) || !expired} onClick={() => act(row, "settle")}>Settle</button>
                <button type="button" className="btn" data-testid="tail" disabled={Boolean(busy) || !breached} onClick={() => act(row, "tail")}>Tail stop</button>
              </div>
            )}
            {timeline.length > 0 && (
              <ul>
                {timeline.map((sig) => (
                  <li key={sig.signature}><span className="muted">{sig.kind}</span> <Signature signature={sig.signature} /></li>
                ))}
              </ul>
            )}
          </article>
        );
      })}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
