"use client";

import { useEffect, useState } from "react";
import { shortSig } from "@/lib/format";
import { useSession } from "./session";

interface Row {
  signature: string;
  slot: number;
  time: number | null;
  err: string | null;
  instructions: string[];
  fills: string[];
}

export function Proof() {
  const session = useSession();
  const [rows, setRows] = useState<Row[]>([]);
  const [program, setProgram] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancel = false;
    fetch(`/api/proof?network=${session.network}`)
      .then((res) => res.json())
      .then((body: { rows?: Row[]; program?: string; error?: string }) => {
        if (cancel) return;
        setRows(body.rows ?? []);
        setProgram(body.program ?? "");
        if (body.error) setError(body.error);
      })
      .catch((err: unknown) => { if (!cancel) setError(String(err)); });
    return () => { cancel = true; };
  }, [session.network]);

  return (
    <section className="card">
      <h2>Proof</h2>
      <p className="muted">
        Recent transactions that touch the Kevlar program {program || ""} on {session.network === "fork" ? "the local fork" : "mainnet (read-only)"}.
        Instruction names are the first byte of the instruction data. Fill lines are the program logs.
      </p>
      {session.network === "mainnet" && rows.length === 0 && (
        <p>No Kevlar transactions on mainnet. The program is not deployed there, and this app does not send mainnet transactions.</p>
      )}
      {rows.length === 0 && session.network === "fork" && <p>No Kevlar transactions on the fork yet.</p>}
      <table>
        <thead><tr><th>Signature</th><th>Instructions</th><th>Fills / logs</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.signature}>
              <td className="mono">{shortSig(row.signature)}<br />slot {row.slot}{row.err ? ` · ${row.err}` : ""}</td>
              <td>{row.instructions.join(", ") || "—"}</td>
              <td className="mono">{row.fills.slice(0, 4).join("\n") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
