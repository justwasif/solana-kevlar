export default function Page() {
  return (
    <div className="stack">
      <section className="card">
        <h2>How it works</h2>
        <p>
          A Kevlar position is a Phoenix perp plus a put spread (a call spread for shorts) between a floor F and a 35% stop.
          You pay F + premium P + a refundable funding reserve and get 1:1 linear exposure.
          While the loss is still above −F you can take profit. A wick inside 35% does not close you.
          At expiry, or if the mark trades through −35% from your own fill, the position settles and the loss stays capped at F + P.
        </p>
      </section>
      <section className="card">
        <h2>The math</h2>
        <pre className="formula">{`σ_eff  = σ_RV · (1 + α_tail) · (1 + β_util · U_liab²)
        α_tail = 0.10    β_util = 0.25
U_liab = Σ G_i / (0.75 · V)
G_i    = max(gross long OI, gross short OI)

P_fair    = BS_spread(S, K1, K2, T, σ_RV) + J_fair(T)
P_charged = max( BS_spread(S, K1, K2, T, σ_eff) + 1.20 · J_fair(T), P_min )
P_min     = $0.75 / $1k (24h),  $2.00 / $1k (7d)
K1 = S·(1−F)   K2 = S·(1−0.35)     shorts mirror this as a call spread

J_fair = λ·T · E[ min(max(K1 − S_jump, 0), K1 − K2) ]
         jump size is a shifted exponential past −10%, truncated at −35%
         equities add the weekend gap when the tenor crosses a closed session

Funding reserve = 15% APR · T · notional, unused portion refunded
RealizedPnL     = dir · Q · (P_close − P_open)
User at settle  = max(0, F + RealizedPnL − Funding) + unused reserve
Max loss        = F + P

Vault caps on gross one-sided OI
  one market ≤ 0.35 V     equity bucket ≤ 0.40 V
  crypto ≤ 0.50 V         fx ≤ 0.50 V         all markets ≤ 0.75 V
Worst case per $1 of losing-side OI = 0.30 (0.25 to the stop, 0.05 of gap-through)

LP APY [modeled] = (1 + WeeklyEdge / V) ^ 52 − 1`}</pre>
      </section>
      <section className="card">
        <h2>What is real / what is simulated</h2>
        <div className="row"><span>Real</span><span>Mainnet marks, funding, and hourly candles are read from Phoenix. σ_RV is computed from those candles. The pricer is the same fixed-point code as the program.</span></div>
        <div className="row"><span>Real, on the fork</span><span>Initialize, vault deposit and withdraw, open, close, settle, and the tail stop are the Kevlar program and the Phoenix BPF programs. Fills and premiums are on-chain.</span></div>
        <div className="row"><span>Not on mainnet</span><span>This app never sends a mainnet transaction. The master trader waits on Phoenix onboarding, support ticket #1892.</span></div>
        <div className="row"><span>Fork USDC</span><span>The fork mint is the LiteSVM collateral mint. Ember converts fixture USDC into it. It is not Circle USDC.</span></div>
        <div className="row"><span>Onboarding on the fork</span><span>Register trader and set capability flags with the fixture payer, the same instructions the local exchange used. The validator has no Phoenix root keys.</span></div>
        <div className="row"><span>Modeled APY</span><span>A formula on live open interest, not interest that has been paid.</span></div>
        <div className="row"><span>Wick replay</span><span>A calculation on historical Phoenix marks. It is not an order.</span></div>
        <div className="row"><span>Fork premium vs the card</span><span>Until the vol buffer has 24 hourly marks, the program charges the launch-floor σ. The card also shows the mainnet realized σ.</span></div>
      </section>
      <section className="card">
        <h2>Phoenix onboarding</h2>
        <p>
          Ticket #1892 is pending. Until Phoenix flags the Kevlar master trader, mainnet trading stays off.
          The local fork already has those flags in the dumped accounts, which is why the fork can trade.
        </p>
      </section>
    </div>
  );
}
