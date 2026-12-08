//! Print a price grid as JSON lines for the TypeScript pricer to cross-check.
//! Inputs and outputs are decimal strings so nothing passes through f64.

use kevlar_math::{quote, QuoteInput, Side, Tenor};

struct Row {
    label: &'static str,
    notional: u64,
    floor_bps: u32,
    stop_bps: u32,
    sigma_rv: i128,
    tenor: Tenor,
    u_liab: i128,
    j: Option<i128>,
    lambda: i128,
    mu: i128,
    weekend: i128,
    spans: bool,
    side: Side,
}

fn main() {
    let s = kevlar_math::SCALE;
    let micro = kevlar_math::MICRO;
    let rows = [
        Row { label: "SOL-24h", notional: 1_000 * micro as u64, floor_bps: 1_000, stop_bps: 3_500, sigma_rv: 800_000_000_000, tenor: Tenor::Hours24, u_liab: s / 2, j: Some(990_000), lambda: 0, mu: 0, weekend: 0, spans: false, side: Side::Long },
        Row { label: "SOL-7d", notional: 1_000 * micro as u64, floor_bps: 1_000, stop_bps: 3_500, sigma_rv: 800_000_000_000, tenor: Tenor::Days7, u_liab: s / 2, j: Some(6_900_000), lambda: 0, mu: 0, weekend: 0, spans: false, side: Side::Long },
        Row { label: "NVDA-24h", notional: 1_000 * micro as u64, floor_bps: 1_000, stop_bps: 3_500, sigma_rv: 500_000_000_000, tenor: Tenor::Hours24, u_liab: s / 2, j: Some(290_000), lambda: 0, mu: 0, weekend: 0, spans: false, side: Side::Long },
        Row { label: "NVDA-7d", notional: 1_000 * micro as u64, floor_bps: 1_000, stop_bps: 3_500, sigma_rv: 500_000_000_000, tenor: Tenor::Days7, u_liab: s / 2, j: Some(3_210_000), lambda: 0, mu: 0, weekend: 0, spans: false, side: Side::Long },
        Row { label: "SOL-24h-jump", notional: 1_000 * micro as u64, floor_bps: 1_000, stop_bps: 3_500, sigma_rv: 800_000_000_000, tenor: Tenor::Hours24, u_liab: s / 2, j: None, lambda: 8 * s, mu: 45 * micro, weekend: 0, spans: false, side: Side::Long },
        Row { label: "NVDA-7d-gap", notional: 1_000 * micro as u64, floor_bps: 1_000, stop_bps: 3_500, sigma_rv: 500_000_000_000, tenor: Tenor::Days7, u_liab: s / 2, j: None, lambda: 3 * s, mu: 35 * micro, weekend: 1_200_000, spans: true, side: Side::Long },
        Row { label: "SOL-short-7d", notional: 2_500 * micro as u64, floor_bps: 1_000, stop_bps: 3_500, sigma_rv: 800_000_000_000, tenor: Tenor::Days7, u_liab: s / 5, j: None, lambda: 8 * s, mu: 45 * micro, weekend: 0, spans: false, side: Side::Short },
        Row { label: "SOL-util", notional: 5_000 * micro as u64, floor_bps: 800, stop_bps: 3_500, sigma_rv: 1_200_000_000_000, tenor: Tenor::Hours24, u_liab: (s * 3) / 4, j: None, lambda: 8 * s, mu: 45 * micro, weekend: 0, spans: false, side: Side::Long },
        Row { label: "FX-24h", notional: 1_000 * micro as u64, floor_bps: 1_000, stop_bps: 3_500, sigma_rv: 400_000_000_000, tenor: Tenor::Hours24, u_liab: 0, j: None, lambda: 2 * s, mu: 20 * micro, weekend: 0, spans: false, side: Side::Long },
    ];
    for row in rows {
        let q = quote(QuoteInput {
            notional_micro: row.notional,
            floor_bps: row.floor_bps,
            stop_bps: row.stop_bps,
            sigma_rv: row.sigma_rv,
            tenor: row.tenor,
            u_liab: row.u_liab,
            j_fair_override_micro: row.j,
            lambda_per_year: row.lambda,
            mu_excess_per_1k_micro: row.mu,
            weekend_gap_per_1k_micro: row.weekend,
            spans_closed_session: row.spans,
            side: row.side,
        })
        .expect(row.label);
        let tenor = row.tenor.seconds();
        let side = match row.side {
            Side::Long => "long",
            Side::Short => "short",
        };
        let j = match row.j {
            Some(v) => format!("\"{v}\""),
            None => "null".to_string(),
        };
        println!(
            "{{\"label\":\"{}\",\"notional\":\"{}\",\"floorBps\":{},\"stopBps\":{},\"sigmaRv\":\"{}\",\"tenorSecs\":{},\"uLiab\":\"{}\",\"jOverride\":{},\"lambda\":\"{}\",\"mu\":\"{}\",\"weekend\":\"{}\",\"spans\":{},\"side\":\"{}\",\"sigmaEff\":\"{}\",\"bsRv\":\"{}\",\"bsEff\":\"{}\",\"jFair\":\"{}\",\"fair\":\"{}\",\"charged\":\"{}\",\"edge\":\"{}\",\"premium\":\"{}\",\"floor\":\"{}\",\"reserve\":\"{}\",\"pMin\":\"{}\"}}",
            row.label,
            row.notional,
            row.floor_bps,
            row.stop_bps,
            row.sigma_rv,
            tenor,
            row.u_liab,
            j,
            row.lambda,
            row.mu,
            row.weekend,
            row.spans,
            side,
            q.sigma_eff,
            q.bs_rv_micro,
            q.bs_eff_micro,
            q.j_fair_micro,
            q.fair_micro,
            q.charged_micro,
            q.edge_micro,
            q.premium_micro,
            q.floor_micro,
            q.funding_reserve_micro,
            q.p_min_micro,
        );
    }
}
