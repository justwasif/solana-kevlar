"use client";

import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { Shell } from "./shell";
import { SessionProvider, useSession } from "./session";

function WalletBridge({ children }: { children: ReactNode }) {
  const { network } = useSession();
  const endpoint = network === "fork" ? "http://127.0.0.1:8899" : "https://api.mainnet-beta.solana.com";
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect={false}>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <WalletBridge>
        <Shell>{children}</Shell>
      </WalletBridge>
    </SessionProvider>
  );
}
