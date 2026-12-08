"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { Keypair } from "@solana/web3.js";
// useWallet is only called from useSigner, which renders under WalletProvider.

export type Net = "fork" | "mainnet";

interface SessionValue {
  network: Net;
  setNetwork: (network: Net) => void;
  forkUp: boolean | null;
  devPubkey: string;
  devSecret: Uint8Array | null;
  signer: "dev" | "wallet";
  setSigner: (signer: "dev" | "wallet") => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("session missing");
  return value;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [network, setNetwork] = useState<Net>("mainnet");
  const [forkUp, setForkUp] = useState<boolean | null>(null);
  const [devPubkey, setDevPubkey] = useState("");
  const [devSecret, setDevSecret] = useState<Uint8Array | null>(null);
  const [signer, setSigner] = useState<"dev" | "wallet">("dev");

  useEffect(() => {
    const saved = localStorage.getItem("kevlar.forkDev");
    const kp = saved ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved) as number[])) : Keypair.generate();
    if (!saved) localStorage.setItem("kevlar.forkDev", JSON.stringify(Array.from(kp.secretKey)));
    setDevSecret(kp.secretKey);
    setDevPubkey(kp.publicKey.toBase58());
  }, []);

  useEffect(() => {
    let cancel = false;
    fetch("/api/fork/status")
      .then((res) => res.json())
      .then((body: { running?: boolean }) => {
        if (cancel) return;
        const up = Boolean(body.running);
        setForkUp(up);
        setNetwork(up ? "fork" : "mainnet");
      })
      .catch(() => {
        if (!cancel) {
          setForkUp(false);
          setNetwork("mainnet");
        }
      });
    return () => {
      cancel = true;
    };
  }, []);

  const value = useMemo<SessionValue>(() => ({
    network,
    setNetwork,
    forkUp,
    devPubkey,
    devSecret,
    signer,
    setSigner,
  }), [network, forkUp, devPubkey, devSecret, signer]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Wallet hooks only work under WalletProvider. Call this from pages, not from SessionProvider. */
export function useSigner(): { pubkey: string; secret: Uint8Array | null } {
  const session = useSession();
  const wallet = useWallet();
  if (session.signer === "wallet") {
    return { pubkey: wallet.publicKey?.toBase58() ?? "", secret: null };
  }
  return { pubkey: session.devPubkey, secret: session.devSecret };
}
