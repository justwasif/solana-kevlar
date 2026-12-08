"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { VersionedTransaction } from "@solana/web3.js";
import { SPEC_PRIORS } from "@kevlar/sdk/ids";
import {
  checkCaps,
  newGross,
  quote,
  spansClosedSession,
  tenorSeconds,
  type Bucket,
  type Side,
  type Tenor,
} from "@kevlar/sdk/pricing";
import { atomsToUsd, pctFromScaled, usdNumber } from "@/lib/format";
import { postJson } from "@/lib/client-api";
import { remember, signAndSend, type UnsignedTx } from "@/lib/send";
import { Signature } from "./sig";
import { useSession, useSigner } from "./session";

interface MarketRow {
  symbol: string;
  markUsd: number;
  bucket: string | null;
  assetClass: string | null;
  change24h: number | null;
  fundingApr: number | null;
}
function marketKind(market: MarketRow): string {
  if (market.bucket) return market.bucket;
  if (market.assetClass === "equities") return "equity";
  if (market.assetClass === "commodities") return "commodity";
  if (market.assetClass) return market.assetClass;
  return "listed";
}

interface Stats {
  symbol: string;
  change24h: number | null;
  fundingApr: number | null;
  sigma: string;
  samples: number;
  source: string;
  bucket: string | null;
  error?: string;
}
interface ForkMarket {
  symbol: string;
  grossLong: string;
  grossShort: string;
  bucket: number;
  markUsd: number;
}
interface ForkState {
  running: boolean;
  initialized: boolean;
  clock: { unix: string } | null;
  vault: {
    totalAssets: string;
    cryptoG: string;
    equityG: string;
    fxG: string;
  } | null;
  markets: ForkMarket[];
  symbols: string[];
}
interface Compliance {
  pass: boolean;
  exists: boolean;
  ownerIsPhoenix: boolean;
  pdaMatches: boolean;
  authorityMatches: boolean;
  capabilitiesOk: boolean;
  flags: number;
}

const LAUNCH: Record<Bucket, bigint> = {
  crypto: SPEC_PRIORS.launchSigmaCrypto,
  equity: SPEC_PRIORS.launchSigmaEquity,
  fx: SPEC_PRIORS.launchSigmaFx,
};

function jump(bucket: Bucket) {
  if (bucket === "equity") {
    return { lambda: SPEC_PRIORS.lambdaEquity, mu: SPEC_PRIORS.muEquity, weekend: SPEC_PRIORS.weekendGapPer1k };
  }
  if (bucket === "fx") return { lambda: SPEC_PRIORS.lambdaFx, mu: SPEC_PRIORS.muFx, weekend: 0n };
  return { lambda: SPEC_PRIORS.lambdaCrypto, mu: SPEC_PRIORS.muCrypto, weekend: 0n };
}

export function Trade() {
  const session = useSession();
  const signer = useSigner();
  const wallet = useWallet();
  const [markets, setMarkets] = useState<MarketRow[]>([]);
  const [stats, setStats] = useState<Record<string, Stats>>({});
  const [fork, setFork] = useState<ForkState | null>(null);
  const [symbol, setSymbol] = useState("SOL");
  const [side, setSide] = useState<Side>("long");
  const [tenor, setTenor] = useState<Tenor>("24h");
  const [floor, setFloor] = useState("10");
  const [notional, setNotional] = useState("50");
  const [ready, setReady] = useState(false);
  const [compliance, setCompliance] = useState<Compliance | null>(null);
  const [usdc, setUsdc] = useState("0");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [lastSig, setLastSig] = useState("");
  const [marketsReady, setMarketsReady] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancel = false;
    fetch("/api/markets")
      .then((res) => res.json())
      .then((body: { markets?: MarketRow[]; error?: string }) => {
        if (cancel) return;
        if (body.error) setError(body.error);
        setMarkets(body.markets ?? []);
      })
      .catch((err: unknown) => { if (!cancel) setError(String(err)); })
      .finally(() => { if (!cancel) setMarketsReady(true); });
    return () => { cancel = true; };
  }, []);

  useEffect(() => {
    if (!symbol) return;
    let cancel = false;
    fetch(`/api/stats?symbols=${encodeURIComponent(symbol)}`)
      .then((res) => res.json())
      .then((body: { stats?: Stats[] }) => {
        if (cancel) return;
        const next: Record<string, Stats> = {};
        for (const row of body.stats ?? []) next[row.symbol] = row;
        setStats((prev) => ({ ...prev, ...next }));
      })
      .catch(() => undefined);
    return () => { cancel = true; };
  }, [symbol]);

  useEffect(() => {
    const root = listRef.current;
    if (!root) return;
    const el = root.querySelector<HTMLElement>(`[data-symbol="${symbol}"]`);
    if (!el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < root.scrollTop) root.scrollTop = top;
    else if (bottom > root.scrollTop + root.clientHeight) root.scrollTop = bottom - root.clientHeight;
  }, [symbol, markets.length]);

  useEffect(() => {
    if (session.network !== "fork") {
      setReady(false);
      setBusy("");
      return;
    }
    let cancel = false;
    setBusy("Preparing the local fork");
    postJson<{ markets: string[] }>("/api/fork/bootstrap", {})
      .then(() => { if (!cancel) { setReady(true); setError(""); } })
      .catch((err: unknown) => { if (!cancel) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancel) setBusy(""); });
    return () => { cancel = true; };
  }, [session.network]);

  async function refreshAccount() {
    if (!signer.pubkey || session.network !== "fork") return;
    const [stateRes, accountRes, compRes] = await Promise.all([
      fetch("/api/fork/state"),
      fetch(`/api/fork/account?user=${signer.pubkey}`),
      fetch(`/api/fork/onboard?user=${signer.pubkey}`),
    ]);
    setFork(await stateRes.json());
    const account = await accountRes.json() as { balances?: { usdc: string } };
    setUsdc(account.balances?.usdc ?? "0");
    const comp = await compRes.json() as { compliance?: Compliance };
    setCompliance(comp.compliance ?? null);
  }

  useEffect(() => {
    if (!ready || !signer.pubkey) return;
    refreshAccount().catch(() => undefined);
    const t = setInterval(() => { refreshAccount().catch(() => undefined); }, 8000);
    return () => clearInterval(t);
  }, [ready, signer.pubkey]);

  useEffect(() => {
    if (session.network !== "fork" || session.signer !== "dev" || !ready || !signer.pubkey || !signer.secret) return;
    const mark = `kevlar.funded.${signer.pubkey}`;
    if (sessionStorage.getItem(mark)) return;
    let cancel = false;
    setBusy("Funding fork dev wallet");
    (async () => {
      try {
        await postJson("/api/fork/airdrop", { user: signer.pubkey });
        const built = await postJson<UnsignedTx>("/api/fork/build", { action: "fund", user: signer.pubkey });
        const signature = await signAndSend(built, signer.secret as Uint8Array);
        if (cancel) return;
        sessionStorage.setItem(mark, signature);
        remember({ signature, kind: "fund" });
        setLastSig(signature);
        await refreshAccount();
      } catch (err) {
        if (!cancel) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancel) setBusy("");
      }
    })();
    return () => { cancel = true; };
  }, [session.network, session.signer, ready, signer.pubkey]);

  const listed = markets.find((m) => m.symbol === symbol) ?? markets.find((m) => m.symbol === "SOL");
  const stat = listed ? stats[listed.symbol] : undefined;
  const bucket = (listed?.bucket ?? stat?.bucket ?? "crypto") as Bucket;
  const floorBps = Math.round(Number(floor) * 100);
  const notionalMicro = BigInt(Math.round(Number(notional) * 1_000_000));
  const forkMarket = fork?.markets.find((m) => m.symbol === listed?.symbol);
  const onFork = Boolean(forkMarket);
  const vaultAssets = fork?.vault ? BigInt(fork.vault.totalAssets) : 0n;
  const globalG = fork?.vault ? BigInt(fork.vault.cryptoG) + BigInt(fork.vault.equityG) + BigInt(fork.vault.fxG) : 0n;
  const uLiab = vaultAssets > 0n ? (globalG * 1_000_000_000_000n) / ((vaultAssets * 7500n) / 10_000n) : 0n;
  const sigma = stat?.sigma ? BigInt(stat.sigma) : LAUNCH[bucket] ?? LAUNCH.crypto;
  const now = fork?.clock ? BigInt(fork.clock.unix) : BigInt(Math.floor(Date.now() / 1000));
  const params = jump(bucket);

  const card = useMemo(() => {
    if (!(notionalMicro > 0n) || floorBps <= 0 || floorBps >= 3500) return null;
    try {
      return quote({
        notionalMicro,
        floorBps,
        stopBps: 3500,
        sigmaRv: sigma,
        tenor,
        uLiab,
        lambdaPerYear: params.lambda,
        muExcessPer1kMicro: params.mu,
        weekendGapPer1kMicro: params.weekend,
        spansClosedSession: spansClosedSession(now, now + tenorSeconds(tenor), bucket),
        side,
      });
    } catch {
      return null;
    }
  }, [notionalMicro, floorBps, sigma, tenor, uLiab, now, bucket, side, params.lambda, params.mu, params.weekend]);

  const forkCard = useMemo(() => {
    if (!card) return null;
    try {
      return quote({
        notionalMicro,
        floorBps,
        stopBps: 3500,
        sigmaRv: LAUNCH[bucket],
        tenor,
        uLiab,
        lambdaPerYear: params.lambda,
        muExcessPer1kMicro: params.mu,
        weekendGapPer1kMicro: params.weekend,
        spansClosedSession: spansClosedSession(now, now + tenorSeconds(tenor), bucket),
        side,
      });
    } catch {
      return null;
    }
  }, [card, notionalMicro, floorBps, tenor, uLiab, now, bucket, side, params.lambda, params.mu, params.weekend]);

  const capNote = useMemo(() => {
    if (!forkMarket || vaultAssets === 0n || !(notionalMicro > 0n)) return "Vault caps show up after a deposit on the fork.";
    const next = newGross(BigInt(forkMarket.grossLong), BigInt(forkMarket.grossShort), side, notionalMicro);
    const bucketG = bucket === "equity" ? BigInt(fork?.vault?.equityG ?? "0") : bucket === "fx" ? BigInt(fork?.vault?.fxG ?? "0") : BigInt(fork?.vault?.cryptoG ?? "0");
    const currentG = BigInt(forkMarket.grossLong) > BigInt(forkMarket.grossShort) ? BigInt(forkMarket.grossLong) : BigInt(forkMarket.grossShort);
    const delta = next.gross - currentG;
    const reject = checkCaps(vaultAssets, 1_000_000_000_000n, notionalMicro, next.gross, bucket, bucketG + (delta > 0n ? delta : 0n), globalG + (delta > 0n ? delta : 0n));
    const room = (vaultAssets * 3500n) / 10_000n - currentG;
    return reject ? `This order hits the ${reject} cap.` : `Single-market headroom ${atomsToUsd(room)} USDC. Wick-proof inside 35%.`;
  }, [forkMarket, vaultAssets, notionalMicro, side, bucket, fork?.vault, globalG]);

  async function send(action: string, extra: Record<string, unknown>, kind: string) {
    if (session.network !== "fork") return;
    setError("");
    setBusy(kind);
    try {
      const built = await postJson<UnsignedTx>("/api/fork/build", { action, user: signer.pubkey, ...extra });
      let signature: string;
      if (signer.secret) signature = await signAndSend(built, signer.secret);
      else if (wallet.signTransaction) {
        const tx = VersionedTransaction.deserialize(Buffer.from(built.tx, "base64"));
        const signed = await wallet.signTransaction(tx);
        const { Connection } = await import("@solana/web3.js");
        const connection = new Connection("http://127.0.0.1:8899", "confirmed");
        signature = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: false });
        await connection.confirmTransaction({ signature, blockhash: built.blockhash, lastValidBlockHeight: built.lastValidBlockHeight }, "confirmed");
      } else {
        throw new Error("Connect Phantom or Solflare, or use the fork dev wallet.");
      }
      remember({ signature, kind, symbol: listed?.symbol });
      setLastSig(signature);
      await refreshAccount();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  }

  const mainnet = session.network === "mainnet";
  const [depositAmt, setDepositAmt] = useState("1000");
  const canOpen = !mainnet && ready && compliance?.pass && onFork && !busy && card && vaultAssets > 0n;

  return (
    <div className="grid">
      <section className="card">
        <h2>Markets</h2>
        <p className="muted">Marks, 24h change, and funding APR come from Phoenix for every listed market. σ_RV is the selected market.</p>
        <div className="markets" ref={listRef}>
          {!marketsReady && <p className="muted">Loading markets…</p>}
          {marketsReady && markets.length === 0 && <p className="muted">No markets returned.</p>}
          {markets.map((market) => {
            const change = market.change24h;
            const apr = market.fundingApr;
            return (
              <button
                key={market.symbol}
                type="button"
                className="market"
                data-testid="market-row"
                data-symbol={market.symbol}
                aria-pressed={listed?.symbol === market.symbol}
                onClick={() => setSymbol(market.symbol)}
              >
                <strong>{market.symbol}</strong>
                <span className="num">${usdNumber(market.markUsd)}</span>
                <span className={change != null && change < 0 ? "bad" : "good"}>
                  {change == null ? "n/a" : `${(change * 100).toFixed(2)}%`}
                </span>
                <span className="muted market-meta">{marketKind(market)} · {apr == null ? "funding n/a" : `${(apr * 100).toFixed(1)}% APR`}</span>
              </button>
            );
          })}
        </div>
      </section>
      <section className="card stack">
        <h2>Order · {listed?.symbol ?? "…"}</h2>
        <div className="steps">
          <span className={usdc !== "0" ? "on" : ""}>1 fund</span>
          <span className={compliance?.pass ? "on" : ""}>2 onboard</span>
          <span>3 deposit on the vault page</span>
          <span>4 open</span>
        </div>
        <div className="ticket">
          <label>Direction
            <select value={side} onChange={(e) => setSide(e.target.value as Side)}>
              <option value="long">Long</option>
              <option value="short">Short</option>
            </select>
          </label>
          <label>Notional (USDC)
            <input data-testid="notional" value={notional} onChange={(e) => setNotional(e.target.value)} />
          </label>
          <label>Tenor
            <select value={tenor} onChange={(e) => setTenor(e.target.value as Tenor)}>
              <option value="24h">24h</option>
              <option value="7d">7d</option>
            </select>
          </label>
          <label>Floor F (% of notional)
            <input data-testid="floor" value={floor} onChange={(e) => setFloor(e.target.value)} />
          </label>
        </div>
        <div data-testid="usdc-balance">Fork USDC {atomsToUsd(BigInt(usdc || "0"))}</div>
        <div data-testid="compliance">
          {compliance?.pass
            ? `Compliance pass · flags ${compliance.flags}`
            : `Compliance ${compliance ? "not yet" : "…"} · owner ${compliance?.ownerIsPhoenix ? "ok" : "no"} · authority ${compliance?.authorityMatches ? "ok" : "no"} · capabilities ${compliance?.capabilitiesOk ? "ok" : "no"}`}
        </div>
        {card && (
          <div data-testid="quote-card">
            <div className="row"><span>σ_RV {stat?.source === "realized" ? `(${stat.samples} hours)` : "(launch floor)"}</span><span className="num">{pctFromScaled(sigma)}</span></div>
            <div className="row"><span>BS spread</span><span className="num">${atomsToUsd(card.bsRvMicro, 4)}</span></div>
            <div className="row"><span>Jump</span><span className="num">${atomsToUsd(card.jFairMicro, 4)}</span></div>
            <div className="row"><span>Charged premium</span><span className="num">${atomsToUsd(card.chargedMicro, 4)}</span></div>
            <div className="row"><span>Funding reserve</span><span className="num">${atomsToUsd(card.fundingReserveMicro, 4)}</span></div>
            <div className="row"><span>Max loss F+P</span><span className="num">${atomsToUsd(card.floorMicro + card.chargedMicro, 2)}</span></div>
            <div className="row"><span>Wick-proof inside 35%</span><span>floor holds through that move</span></div>
            <p className="muted">{capNote}</p>
            {forkCard && session.network === "fork" && (
              <p className="muted">Fork program quote at the launch-floor σ, which is what an open charges until 24 hourly marks land: ${atomsToUsd(forkCard.chargedMicro, 4)} premium. Mark on the fork is ${forkMarket ? usdNumber(forkMarket.markUsd) : "—"}.</p>
            )}
          </div>
        )}
        <div className="actions">
          {session.network === "fork" && (
            <>
              <button type="button" className="btn" data-testid="fund" disabled={Boolean(busy)} onClick={() => send("fund", {}, "fund")}>Fund test USDC</button>
              <label>Deposit USDC
                <input data-testid="deposit-amount" value={depositAmt} onChange={(e) => setDepositAmt(e.target.value)} />
              </label>
              <button type="button" className="btn" data-testid="deposit" disabled={Boolean(busy) || usdc === "0"} onClick={() => send("deposit", { amount: depositAmt }, "deposit")}>Deposit to vault</button>
              <button type="button" className="btn" data-testid="onboard" disabled={Boolean(busy) || !signer.pubkey} onClick={async () => {
                setBusy("onboard");
                setError("");
                try {
                  const body = await postJson<{ compliance: Compliance; signatures: string[] }>("/api/fork/onboard", { user: signer.pubkey });
                  for (const signature of body.signatures) remember({ signature, kind: "onboard" });
                  setCompliance(body.compliance);
                  if (body.signatures[0]) setLastSig(body.signatures[0]);
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusy("");
                }
              }}>Onboard on fork</button>
            </>
          )}
          <button
            type="button"
            className="btn primary"
            data-testid="open"
            disabled={!canOpen}
            onClick={() => send("open", {
              symbol: listed?.symbol,
              notional,
              side,
              tenor,
              floorBps,
              nonce: (BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000))).toString(),
            }, "open")}
          >Open protected perp</button>
        </div>
        {mainnet && (
          <p data-testid="trade-disabled">
            Trading is off on mainnet. The Kevlar master trader awaits Phoenix onboarding (ticket #1892). This page is showing live marks only.
          </p>
        )}
        {!mainnet && listed && !onFork && ready && (
          <p>{listed.symbol} is on mainnet and not in the local fork dump, so it cannot be traded here. SOL, BTC, NVDA, TSLA, EURUSD, and GBPUSD can.</p>
        )}
        {busy && <p className="muted">{busy}</p>}
        {error && <p className="error">{error}</p>}
        {lastSig && <Signature signature={lastSig} testId="last-sig" />}
      </section>
    </div>
  );
}
