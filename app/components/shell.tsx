"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useSession, useSigner } from "./session";
import { shortKey } from "@/lib/format";

const LINKS = [
  ["/", "Trade"],
  ["/positions", "Positions"],
  ["/vault", "Vault"],
  ["/wick", "Wick replay"],
  ["/proof", "Proof"],
  ["/how", "How it works"],
];

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const session = useSession();
  const signer = useSigner();
  const wallet = useWallet();
  if (path === "/blocked") {
    return (
      <div className="shell">
        <header className="top">
          <div className="brand">
            <strong>Kevlar</strong>
            <span>the stop-loss that can&apos;t be wicked out</span>
          </div>
        </header>
        {children}
      </div>
    );
  }
  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <strong>Kevlar</strong>
          <span>the stop-loss that can&apos;t be wicked out</span>
        </div>
        <nav className="nav">
          {LINKS.map(([href, label]) => (
            <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>{label}</Link>
          ))}
        </nav>
        <div className="wallet">
          <div className="seg">
            <button type="button" data-testid="network-fork" aria-pressed={session.network === "fork"} onClick={() => session.setNetwork("fork")}>Local fork</button>
            <button type="button" data-testid="network-mainnet" aria-pressed={session.network === "mainnet"} onClick={() => session.setNetwork("mainnet")}>Mainnet read-only</button>
          </div>
          {session.network === "fork" && (
            <div className="seg">
              <button type="button" data-testid="fork-dev-wallet" aria-pressed={session.signer === "dev"} onClick={() => session.setSigner("dev")}>Fork dev wallet</button>
              <button type="button" aria-pressed={session.signer === "wallet"} onClick={() => session.setSigner("wallet")}>Browser wallet</button>
            </div>
          )}
          {session.network === "fork" && session.signer === "dev" && (
            <div className="muted" data-testid="dev-pubkey">Fork dev wallet {signer.pubkey ? shortKey(signer.pubkey) : "…"} · key stays in this browser</div>
          )}
          {session.signer === "wallet" || session.network === "mainnet" ? (
            <div className="seg">
              {wallet.connected ? (
                <button type="button" onClick={() => wallet.disconnect()}>{shortKey(wallet.publicKey?.toBase58() ?? "")} disconnect</button>
              ) : (
                <>
                  <button type="button" onClick={() => wallet.select("Phantom" as never)}>Phantom</button>
                  <button type="button" onClick={() => wallet.select("Solflare" as never)}>Solflare</button>
                </>
              )}
            </div>
          ) : null}
        </div>
      </header>
      <p className="banner">
        Kevlar does not offer this product to people in the United States, the United Kingdom, or Canada.
        The geofence uses request country headers when a host adds them (Vercel or Cloudflare). A local browser has no country header, so this check is best effort.
      </p>
      {session.network === "mainnet" && (
        <p className="banner">
          Mainnet is read-only. No transaction is sent. The Kevlar master trader is not onboarded; Phoenix support ticket #1892 is still open.
        </p>
      )}
      {session.forkUp === false && session.network === "fork" && (
        <p className="error">The local fork is not running. Start it with <span className="mono">bash scripts/fork-up.sh start</span>.</p>
      )}
      {children}
    </div>
  );
}
