"use client";

import { useEffect, useState } from "react";
import { atomsToUsd, usdNumber } from "@/lib/format";
import { kevlarFloorPnl, stopLossAtWick } from "@/lib/pnl";

interface Bar { t: number; o: number; h: number; l: number; c: number }
interface Wick {
  entryTs: number;
  expiryTs: number;
  entry: number;
  low: number;
  lowTs: number;
  settle: number;
  settleTs: number;
  drawdown: number;
  path: Bar[];
}
interface Payload {
  symbol: string;
  bars: number;
  wicks: Wick[];
  premiumMicro: string;
  sigmaSource: string;
  samples: number;
  error?: string;
}

const SYMBOLS = ["SOL", "BTC", "ETH", "NVDA", "TSLA"];

function Chart({ wick }: { wick: Wick }) {
  const pad = 16;
  const w = 760;
  const h = 280;
  const lows = wick.path.map((b) => b.l);
  const highs = wick.path.map((b) => b.h);
  const min = Math.min(...lows, wick.entry * 0.9);
  const max = Math.max(...highs, wick.entry);
  const x = (i: number) => pad + (i * (w - pad * 2)) / Math.max(1, wick.path.length - 1);
  const y = (p: number) => pad + ((max - p) * (h - pad * 2)) / Math.max(1e-9, max - min);
  const line = wick.path.map((bar, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(bar.c).toFixed(1)}`).join(" ");
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Price path through the wick">
      <line x1={pad} x2={w - pad} y1={y(wick.entry * 0.9)} y2={y(wick.entry * 0.9)} stroke="#e07a62" strokeDasharray="4 4" />
      <line x1={pad} x2={w - pad} y1={y(wick.entry)} y2={y(wick.entry)} stroke="#d7a441" strokeDasharray="2 6" />
      <path d={line} fill="none" stroke="#f3efe4" strokeWidth="2" />
      <circle cx={x(wick.path.findIndex((b) => b.t === wick.lowTs))} cy={y(wick.low)} r="4" fill="#e07a62" />
    </svg>
  );
}

export function WickReplay() {
  const [symbol, setSymbol] = useState("SOL");
  const [drawdown, setDrawdown] = useState("10");
  const [tenor, setTenor] = useState<"24h" | "7d">("24h");
  const [data, setData] = useState<Payload | null>(null);
  const [pick, setPick] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancel = false;
    setError("");
    const x = Number(drawdown) / 100;
    fetch(`/api/wicks?symbol=${symbol}&drawdown=${x}&tenor=${tenor}`)
      .then((res) => res.json())
      .then((body: Payload) => {
        if (cancel) return;
        if (body.error) setError(body.error);
        setData(body);
        setPick(0);
      })
      .catch((err: unknown) => { if (!cancel) setError(String(err)); });
    return () => { cancel = true; };
  }, [symbol, drawdown, tenor]);

  const wick = data?.wicks[pick];
  const premium = data ? Number(data.premiumMicro) / 1e6 : 0;
  const stop = wick ? stopLossAtWick(wick.entry, wick.low, 0.1, 1000, 10) : null;
  const kevlar = wick ? kevlarFloorPnl(wick.entry, wick.settle, 10_000, 1000, premium) : null;

  return (
    <div className="stack">
      <section className="card">
        <h2>Wick replay</h2>
        <p className="muted">
          Hourly Phoenix marks. A wick is a drop of more than X% from the entry open that trades back to that open before the tenor ends.
          The 10× stop fills at the wick low. Kevlar stays open and settles at the expiry close. Premium is the SDK pricer on this history&apos;s σ ({data?.sigmaSource ?? "…"}, {data?.samples ?? 0} samples), $10,000 notional, 10% floor, utilization 0.
        </p>
        <div className="ticket">
          <label>Market
            <select value={symbol} onChange={(e) => setSymbol(e.target.value)}>
              {SYMBOLS.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label>Drawdown X (%)
            <input value={drawdown} onChange={(e) => setDrawdown(e.target.value)} />
          </label>
          <label>Tenor
            <select value={tenor} onChange={(e) => setTenor(e.target.value as "24h" | "7d")}>
              <option value="24h">24h</option>
              <option value="7d">7d</option>
            </select>
          </label>
        </div>
        {error && <p className="error">{error}</p>}
        {data && data.wicks.length === 0 && <p>No recovered wick above {drawdown}% in the last 100 days of hourly marks. Lower X or switch tenor.</p>}
        {data && data.wicks.length > 0 && (
          <div className="actions">
            {data.wicks.map((item, i) => (
              <button key={item.entryTs} type="button" className="btn" aria-pressed={i === pick} onClick={() => setPick(i)}>
                {new Date(item.entryTs * 1000).toISOString().slice(0, 16)} · {(item.drawdown * 100).toFixed(1)}%
              </button>
            ))}
          </div>
        )}
      </section>
      {wick && stop && kevlar && (
        <section className="card stack">
          <Chart wick={wick} />
          <div className="row"><span>Entry open / wick low / expiry close</span><span className="num">${usdNumber(wick.entry)} / ${usdNumber(wick.low)} / ${usdNumber(wick.settle)}</span></div>
          <div className="row"><span>10× with a −10% stop, $1,000 margin</span><span className="bad num">{stop.stopped ? `stopped at $${usdNumber(stop.fill)} · PnL $${usdNumber(stop.pnl)}` : "wick did not reach −10%"}{stop.liquidated ? " · liquidated" : ""}</span></div>
          <div className="row"><span>Kevlar 10× floor, $10,000 notional</span><span className="good num">survives · realized ${usdNumber(kevlar.realized)} · premium ${usdNumber(premium, 2)} · net ${usdNumber(kevlar.net)}</span></div>
          <p className="muted">Max loss on the Kevlar side is the $1,000 floor plus the ${usdNumber(premium)} premium (${atomsToUsd(BigInt(Math.round((1000 + premium) * 1e6)))} if the expiry close is still through the floor). The stop-loss account is flat at the wick and misses the path back.</p>
        </section>
      )}
    </div>
  );
}
