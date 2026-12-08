"use client";

import { useEffect, useMemo, useState } from "react";
import { SPEC_PRIORS } from "@kevlar/sdk/ids";
import { quote, type Bucket } from "@kevlar/sdk/pricing";
import { atomsToUsd, usdNumber } from "@/lib/format";
import { modeledApy, worstCaseFraction } from "@/lib/pnl";
import { postJson } from "@/lib/client-api";
import { remember, signAndSend, type UnsignedTx } from "@/lib/send";
import { useSession, useSigner } from "./session";

interface ForkState {
  initialized: boolean;
  vault: {
    totalAssets: string;
    lockedLiability: string;
    lpSupply: string;
    marginPosted: string;
    cryptoG: string;
    equityG: string;
    fxG: string;
  } | null;
  markets: { symbol: string; grossLong: string; grossShort: string; bucket: number }[];
}

const CAPS = [
  { name: "One market", bps: 3500, worst: "10.5% of V" },
  { name: "Equity bucket", bps: 4000, worst: "12.0% of V" },
  { name: "Crypto bucket", bps: 5000, worst: "15.0% of V" },
  { name: "FX bucket", bps: 5000, worst: "15.0% of V" },
  { name: "All markets", bps: 7500, worst: "22.5% of V" },
];

export function Vault() {
  const session = useSession();
  const signer = useSigner();
  const [state, setState] = useState<ForkState | null>(null);
  const [lp, setLp] = useState("0");
  const [depositAmt, setDepositAmt] = useState("1000");
  const [shares, setShares] = useState("100");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  async function load() {
    if (session.network !== "fork") return;
    const [stateRes, accountRes] = await Promise.all([
      fetch("/api/fork/state"),
      signer.pubkey ? fetch(`/api/fork/account?user=${signer.pubkey}`) : Promise.resolve(null),
    ]);
    setState(await stateRes.json());
    if (accountRes) {
      const account = await accountRes.json() as { balances?: { lp: string } };
      setLp(account.balances?.lp ?? "0");
    }
  }

  useEffect(() => {
    load().catch((err: unknown) => setError(String(err)));
    const t = setInterval(() => { load().catch(() => undefined); }, 8000);
    return () => clearInterval(t);
  }, [session.network, signer.pubkey]);

  const vault = state?.vault ? {
    assets: BigInt(state.vault.totalAssets),
    locked: BigInt(state.vault.lockedLiability),
    supply: BigInt(state.vault.lpSupply),
    crypto: BigInt(state.vault.cryptoG),
    equity: BigInt(state.vault.equityG),
    fx: BigInt(state.vault.fxG),
  } : null;

  const apy = useMemo(() => {
    if (!vault || vault.assets === 0n) return null;
    const global = vault.crypto + vault.equity + vault.fx;
    const u = (global * 1_000_000_000_000n) / ((vault.assets * 7500n) / 10_000n);
    let edge = 0n;
    for (const market of state?.markets ?? []) {
      const g = BigInt(market.grossLong) > BigInt(market.grossShort) ? BigInt(market.grossLong) : BigInt(market.grossShort);
      if (g === 0n) continue;
      const bucket: Bucket = market.bucket === 1 ? "equity" : market.bucket === 2 ? "fx" : "crypto";
      const priced = quote({
        notionalMicro: g,
        floorBps: 1000,
        stopBps: 3500,
        sigmaRv: bucket === "equity" ? SPEC_PRIORS.launchSigmaEquity : bucket === "fx" ? SPEC_PRIORS.launchSigmaFx : SPEC_PRIORS.launchSigmaCrypto,
        tenor: "24h",
        uLiab: u,
        lambdaPerYear: bucket === "equity" ? SPEC_PRIORS.lambdaEquity : bucket === "fx" ? SPEC_PRIORS.lambdaFx : SPEC_PRIORS.lambdaCrypto,
        muExcessPer1kMicro: bucket === "equity" ? SPEC_PRIORS.muEquity : bucket === "fx" ? SPEC_PRIORS.muFx : SPEC_PRIORS.muCrypto,
        weekendGapPer1kMicro: bucket === "equity" ? SPEC_PRIORS.weekendGapPer1k : 0n,
        spansClosedSession: false,
        side: "long",
      });
      edge += priced.edgeMicro * 7n;
    }
    return modeledApy(Number(edge) / 1e6, Number(vault.assets) / 1e6);
  }, [vault, state?.markets]);

  async function send(action: "deposit" | "withdraw", amount: string) {
    if (!signer.secret || session.network !== "fork") {
      setError(session.network === "mainnet" ? "Deposits are disabled on mainnet." : "Use the fork dev wallet to sign.");
      return;
    }
    setBusy(action);
    setError("");
    try {
      const built = await postJson<UnsignedTx>("/api/fork/build", {
        action,
        user: signer.pubkey,
        amount,
        shares: amount,
      });
      const signature = await signAndSend(built, signer.secret);
      remember({ signature, kind: action });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  }

  if (session.network === "mainnet") {
    return (
      <section className="card">
        <h2>Tail vault</h2>
        <p>The vault is not deployed on mainnet. Caps below are the program limits. APY is not shown because there is no live open interest on mainnet.</p>
        <table>
          <thead><tr><th>Limit</th><th>Cap</th><th>Worst case</th></tr></thead>
          <tbody>
            {CAPS.map((cap) => (
              <tr key={cap.name}><td>{cap.name}</td><td>{(cap.bps / 100).toFixed(0)}% of V</td><td>{cap.worst}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  const nav = vault && vault.supply > 0n ? Number(vault.assets) / Number(vault.supply) : null;
  return (
    <div className="stack">
      <section className="card">
        <h2>Tail vault</h2>
        <div className="row"><span>NAV / share</span><span className="num" data-testid="vault-nav">{nav === null ? "—" : nav.toFixed(4)}</span></div>
        <div className="row"><span>Assets</span><span className="num" data-testid="vault-assets">${vault ? atomsToUsd(vault.assets) : "0.00"}</span></div>
        <div className="row"><span>Locked liability</span><span className="num">${vault ? atomsToUsd(vault.locked) : "0.00"}</span></div>
        <div className="row"><span>Your LP shares</span><span className="num">{atomsToUsd(BigInt(lp || "0"))}</span></div>
        <div className="row"><span>APY [modeled]</span><span className="num">{apy === null ? "—" : `${(apy * 100).toFixed(2)}%`}</span></div>
        <p className="muted">[modeled] APY = (1 + WeeklyEdge / V)^52 − 1. WeeklyEdge assumes today&apos;s one-sided open interest rolls every day at the launch-floor premium. It is not paid yield.</p>
        <div className="actions">
          <input data-testid="vault-deposit-amount" value={depositAmt} onChange={(e) => setDepositAmt(e.target.value)} />
          <button type="button" className="btn primary" data-testid="vault-deposit" disabled={Boolean(busy)} onClick={() => send("deposit", depositAmt)}>Deposit</button>
          <input value={shares} onChange={(e) => setShares(e.target.value)} />
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => send("withdraw", shares)}>Withdraw shares</button>
        </div>
        {error && <p className="error">{error}</p>}
      </section>
      <section className="card">
        <h2>Open interest vs caps</h2>
        <table>
          <thead><tr><th></th><th>Gross</th><th>Cap</th><th>Worst case now</th></tr></thead>
          <tbody>
            {(state?.markets ?? []).map((market) => {
              const g = BigInt(market.grossLong) > BigInt(market.grossShort) ? BigInt(market.grossLong) : BigInt(market.grossShort);
              const assets = vault?.assets ?? 0n;
              const frac = worstCaseFraction(Number(g) / 1e6, Number(assets) / 1e6);
              return (
                <tr key={market.symbol}>
                  <td>{market.symbol}</td>
                  <td className="num">${atomsToUsd(g)}</td>
                  <td className="num">${assets ? atomsToUsd((assets * 3500n) / 10_000n) : "—"}</td>
                  <td>{frac === null ? "—" : `${(frac * 100).toFixed(2)}% of V`}</td>
                </tr>
              );
            })}
            {vault && (
              <>
                <tr><td>Crypto</td><td className="num">${atomsToUsd(vault.crypto)}</td><td>50% of V</td><td>{usdNumber((worstCaseFraction(Number(vault.crypto) / 1e6, Number(vault.assets) / 1e6) ?? 0) * 100)}%</td></tr>
                <tr><td>Equity</td><td className="num">${atomsToUsd(vault.equity)}</td><td>40% of V</td><td>{usdNumber((worstCaseFraction(Number(vault.equity) / 1e6, Number(vault.assets) / 1e6) ?? 0) * 100)}%</td></tr>
                <tr><td>FX</td><td className="num">${atomsToUsd(vault.fx)}</td><td>50% of V</td><td>{usdNumber((worstCaseFraction(Number(vault.fx) / 1e6, Number(vault.assets) / 1e6) ?? 0) * 100)}%</td></tr>
              </>
            )}
          </tbody>
        </table>
      </section>
      <section className="card">
        <h2>Worst case if the losing side runs to −40%</h2>
        <table>
          <thead><tr><th>Limit</th><th>Cap</th><th>Worst case at the cap</th></tr></thead>
          <tbody>
            {CAPS.map((cap) => (
              <tr key={cap.name}><td>{cap.name}</td><td>{(cap.bps / 100).toFixed(0)}% of V</td><td>{cap.worst}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
