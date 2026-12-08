//! Fixed-point pricing for Kevlar protected perps.
//!
//! Rates, vols and probabilities use a 1e12 scale. Cash amounts use USDC
//! atoms (1e6). The normal CDF is Abramowitz-Stegun 26.2.17. Year length is
//! 365 days, which is the convention that reproduces the spec vectors.

#![cfg_attr(not(feature = "std"), no_std)]

/// 1.0 in the rate/vol scale.
pub const SCALE: i128 = 1_000_000_000_000;
/// USDC atoms in one dollar.
pub const MICRO: i128 = 1_000_000;
const CENT: i128 = 10_000;
const SECONDS_PER_YEAR: i128 = 365 * 24 * 60 * 60;
const LN2: i128 = 693_147_180_560;
const SQRT_2PI: i128 = 2_506_628_238_084;
const B0: i128 = 231_641_900_000;
const B1: i128 = 319_381_530_000;
const B2: i128 = -356_563_782_000;
const B3: i128 = 1_781_477_937_000;
const B4: i128 = -1_821_255_978_000;
const B5: i128 = 1_330_274_429_000;

pub const ALPHA_TAIL: i128 = SCALE / 10;
pub const BETA_UTIL: i128 = SCALE / 4;
pub const STOP_BPS: u32 = 3_500;
pub const FUNDING_APR_BPS: u32 = 1_500;
/// 25 points from a 10% floor down to the 35% stop, plus the gap buffer.
pub const TAIL_LIABILITY_BPS: u32 = 3_000;
/// Gap-through past the stop, from −35% to −40%. Spec §6.
pub const GAP_BUFFER_BPS: u32 = 500;
/// Widest mark band `initialize` may store. 200 bps is 2%.
pub const MAX_SLIPPAGE_BPS: u16 = 200;
pub const LOG_RETURN_CLAMP: i128 = 150_000_000_000; // 0.15

pub const SINGLE_MARKET_BPS: u32 = 3_500;
pub const EQUITY_BUCKET_BPS: u32 = 4_000;
pub const CRYPTO_BUCKET_BPS: u32 = 5_000;
pub const FX_BUCKET_BPS: u32 = 5_000;
pub const GLOBAL_BPS: u32 = 7_500;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bucket {
    Crypto = 0,
    Equity = 1,
    Fx     = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Long  = 0,
    Short = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tenor {
    Hours24,
    Days7,
}

impl Tenor {
    pub const fn seconds(self) -> u64 {
        match self {
            Self::Hours24 => 24 * 60 * 60,
            Self::Days7 => 7 * 24 * 60 * 60,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MathError {
    Domain,
    Overflow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quote {
    pub sigma_eff: i128,
    pub bs_rv_micro: i128,
    pub bs_eff_micro: i128,
    pub j_fair_micro: i128,
    pub fair_micro: i128,
    pub charged_micro: i128,
    pub edge_micro: i128,
    pub premium_micro: i128,
    pub floor_micro: i128,
    pub funding_reserve_micro: i128,
    pub p_min_micro: i128,
}

#[derive(Clone, Copy, Debug)]
pub struct QuoteInput {
    pub notional_micro: u64,
    pub floor_bps: u32,
    pub stop_bps: u32,
    /// Annualized realized vol, 1e12 scale. 0.80 = 800_000_000_000.
    pub sigma_rv: i128,
    pub tenor: Tenor,
    /// Liability utilization, 1e12 scale.
    pub u_liab: i128,
    /// When set, this jump premium (USDC atoms) replaces the computed jump.
    pub j_fair_override_micro: Option<i128>,
    pub lambda_per_year: i128,
    /// Mean excess jump beyond the floor, in USDC atoms per $1k notional.
    pub mu_excess_per_1k_micro: i128,
    /// Weekend/earnings gap add-on in USDC atoms per $1k notional.
    pub weekend_gap_per_1k_micro: i128,
    pub spans_closed_session: bool,
    pub side: Side,
}

pub fn sigma_eff(sigma_rv: i128, u_liab: i128) -> Result<i128, MathError> {
    let u2 = mul(u_liab, u_liab)?;
    let util = SCALE + mul(BETA_UTIL, u2)?;
    let tail = SCALE + ALPHA_TAIL;
    mul(mul(sigma_rv, tail)?, util)
}

pub fn funding_reserve_micro(notional_micro: u64, seconds: u64) -> Result<u64, MathError> {
    let v = (notional_micro as u128)
        .checked_mul(FUNDING_APR_BPS as u128)
        .and_then(|v| v.checked_mul(seconds as u128))
        .and_then(|v| v.checked_div(10_000u128 * SECONDS_PER_YEAR as u128))
        .ok_or(MathError::Overflow)?;
    u64::try_from(v).map_err(|_| MathError::Overflow)
}

pub fn floor_micro(notional_micro: u64, floor_bps: u32) -> Result<u64, MathError> {
    let v = (notional_micro as u128)
        .checked_mul(floor_bps as u128)
        .and_then(|v| v.checked_div(10_000))
        .ok_or(MathError::Overflow)?;
    u64::try_from(v).map_err(|_| MathError::Overflow)
}

/// Dollar tail the vault can pay: `(stop − floor) + gap buffer`, in bps of notional.
/// A 10% floor is 3,000 bps. A 1 bp floor is just under 4,000 bps.
pub fn liability_bps(floor_bps: u32, stop_bps: u32) -> Result<u32, MathError> {
    if stop_bps <= floor_bps {
        return Err(MathError::Domain);
    }
    let bps = (stop_bps as u64)
        .checked_sub(floor_bps as u64)
        .and_then(|v| v.checked_add(GAP_BUFFER_BPS as u64))
        .ok_or(MathError::Overflow)?;
    u32::try_from(bps).map_err(|_| MathError::Overflow)
}

pub fn tail_liability_micro(notional_micro: u64, floor_bps: u32, stop_bps: u32) -> Result<u64, MathError> {
    let bps = liability_bps(floor_bps, stop_bps)?;
    let v = (notional_micro as u128)
        .checked_mul(bps as u128)
        .and_then(|v| v.checked_div(10_000))
        .ok_or(MathError::Overflow)?;
    u64::try_from(v).map_err(|_| MathError::Overflow)
}

/// Notional counted in the §6 caps. `0.30 × risk` equals the dollar tail, so a
/// 10% floor counts 1:1 and a tiny floor counts more than its raw notional.
pub fn risk_notional(notional_micro: u64, floor_bps: u32, stop_bps: u32) -> Result<u64, MathError> {
    let bps = liability_bps(floor_bps, stop_bps)? as u128;
    let v = (notional_micro as u128)
        .checked_mul(bps)
        .and_then(|v| v.checked_div(TAIL_LIABILITY_BPS as u128))
        .ok_or(MathError::Overflow)?;
    u64::try_from(v).map_err(|_| MathError::Overflow)
}

/// True when `price` sits within `bps` of `mark`, both sides, and is non-zero.
pub fn price_within_bps(price: u64, mark: u64, bps: u16) -> bool {
    if price == 0 || mark == 0 || bps > 10_000 {
        return false;
    }
    let price = price as u128;
    let mark = mark as u128;
    let bps = bps as u128;
    let lo = mark * (10_000 - bps) / 10_000;
    let hi = mark * (10_000 + bps) / 10_000;
    price >= lo && price <= hi
}

pub fn p_min_micro(notional_micro: u64, tenor: Tenor) -> Result<i128, MathError> {
    // $0.75 / $1k for 24h, $2.00 / $1k for 7d.
    let per_1k_micro: u128 = match tenor {
        Tenor::Hours24 => 750_000,
        Tenor::Days7 => 2_000_000,
    };
    let v = (notional_micro as u128)
        .checked_mul(per_1k_micro)
        .and_then(|v| v.checked_div(1_000 * MICRO as u128))
        .ok_or(MathError::Overflow)?;
    i128::try_from(v).map_err(|_| MathError::Overflow)
}

pub fn utilization(global_g: u64, vault_assets: u64) -> Result<i128, MathError> {
    if vault_assets == 0 {
        return Err(MathError::Domain);
    }
    let denom = (vault_assets as u128)
        .checked_mul(GLOBAL_BPS as u128)
        .and_then(|v| v.checked_div(10_000))
        .ok_or(MathError::Overflow)?;
    if denom == 0 {
        return Err(MathError::Domain);
    }
    let u = (global_g as u128)
        .checked_mul(SCALE as u128)
        .and_then(|v| v.checked_div(denom))
        .ok_or(MathError::Overflow)?;
    i128::try_from(u).map_err(|_| MathError::Overflow)
}

/// Compound-Poisson jump premium in USDC atoms for `notional_micro`.
///
/// The excess loss beyond the floor is exponential with mean `mu_micro`,
/// truncated at the put-spread width. Result is at most `lambda * T * width`.
pub fn jump_fair_micro(
    notional_micro: u64,
    floor_bps: u32,
    stop_bps: u32,
    seconds: u64,
    lambda_per_year: i128,
    mu_excess_per_1k_micro: i128,
    weekend_gap_per_1k_micro: i128,
    spans_closed_session: bool,
) -> Result<i128, MathError> {
    if stop_bps <= floor_bps || lambda_per_year < 0 || mu_excess_per_1k_micro < 0 {
        return Err(MathError::Domain);
    }
    let notional = notional_micro as i128;
    let width = notional * (stop_bps - floor_bps) as i128 / 10_000;
    let mu = notional * mu_excess_per_1k_micro / (1_000 * MICRO);
    let expected = if mu == 0 {
        0
    } else {
        let ratio = -div(width, mu)?;
        let e = exp_scaled(ratio)?;
        mul(mu, SCALE - e)?
    };
    let t = div(seconds as i128, SECONDS_PER_YEAR)?;
    let mut j = mul(mul(lambda_per_year, t)?, expected)?;
    if spans_closed_session && weekend_gap_per_1k_micro > 0 {
        j += notional * weekend_gap_per_1k_micro / (1_000 * MICRO);
    }
    let bound = mul(mul(lambda_per_year, t)?, width)?;
    if j < 0 || (weekend_gap_per_1k_micro == 0 && j > bound + 1) {
        return Err(MathError::Domain);
    }
    Ok(j)
}

pub fn quote(input: QuoteInput) -> Result<Quote, MathError> {
    if input.notional_micro == 0 || input.stop_bps <= input.floor_bps {
        return Err(MathError::Domain);
    }
    let sigma = sigma_eff(input.sigma_rv, input.u_liab)?;
    let seconds = input.tenor.seconds();
    let j = match input.j_fair_override_micro {
        Some(j) => j,
        None => jump_fair_micro(
            input.notional_micro,
            input.floor_bps,
            input.stop_bps,
            seconds,
            input.lambda_per_year,
            input.mu_excess_per_1k_micro,
            input.weekend_gap_per_1k_micro,
            input.spans_closed_session,
        )?,
    };
    let bs_rv = spread_micro(
        input.notional_micro,
        input.floor_bps,
        input.stop_bps,
        seconds,
        input.sigma_rv,
        input.side,
    )?;
    let bs_eff = spread_micro(
        input.notional_micro,
        input.floor_bps,
        input.stop_bps,
        seconds,
        sigma,
        input.side,
    )?;
    let fair = bs_rv + j;
    let loaded = bs_eff + mul_micro_by_ratio(j, 120, 100)?;
    let p_min = p_min_micro(input.notional_micro, input.tenor)?;
    let charged = if loaded > p_min { loaded } else { p_min };
    let floor = floor_micro(input.notional_micro, input.floor_bps)? as i128;
    let reserve = funding_reserve_micro(input.notional_micro, seconds)? as i128;
    Ok(Quote {
        sigma_eff: sigma,
        bs_rv_micro: bs_rv,
        bs_eff_micro: bs_eff,
        j_fair_micro: j,
        fair_micro: fair,
        charged_micro: charged,
        edge_micro: charged - fair,
        premium_micro: charged,
        floor_micro: floor,
        funding_reserve_micro: reserve,
        p_min_micro: p_min,
    })
}

pub fn spread_micro(
    notional_micro: u64,
    floor_bps: u32,
    stop_bps: u32,
    seconds: u64,
    sigma: i128,
    side: Side,
) -> Result<i128, MathError> {
    let s = notional_micro as i128;
    let (k1_bps, k2_bps) = match side {
        Side::Long => (10_000 - floor_bps, 10_000 - stop_bps),
        Side::Short => (10_000 + floor_bps, 10_000 + stop_bps),
    };
    let k1 = s * k1_bps as i128 / 10_000;
    let k2 = s * k2_bps as i128 / 10_000;
    let t = div(seconds as i128, SECONDS_PER_YEAR)?;
    let price = match side {
        Side::Long => {
            let p1 = bs_put(s, k1, t, sigma)?;
            let p2 = bs_put(s, k2, t, sigma)?;
            p1 - p2
        }
        Side::Short => {
            let c1 = bs_call(s, k1, t, sigma)?;
            let c2 = bs_call(s, k2, t, sigma)?;
            c1 - c2
        }
    };
    if price < 0 {
        Ok(0)
    } else {
        Ok(price)
    }
}

pub fn bs_put(s: i128, k: i128, t: i128, sigma: i128) -> Result<i128, MathError> {
    if s <= 0 || k <= 0 {
        return Err(MathError::Domain);
    }
    if t <= 0 || sigma <= 0 {
        return Ok((k - s).max(0));
    }
    let (d1, d2) = d1_d2(s, k, t, sigma)?;
    let nd1 = ncdf(-d1)?;
    let nd2 = ncdf(-d2)?;
    Ok(mul(k, nd2)? - mul(s, nd1)?)
}

pub fn bs_call(s: i128, k: i128, t: i128, sigma: i128) -> Result<i128, MathError> {
    if s <= 0 || k <= 0 {
        return Err(MathError::Domain);
    }
    if t <= 0 || sigma <= 0 {
        return Ok((s - k).max(0));
    }
    let (d1, d2) = d1_d2(s, k, t, sigma)?;
    Ok(mul(s, ncdf(d1)?)? - mul(k, ncdf(d2)?)?)
}

fn d1_d2(s: i128, k: i128, t: i128, sigma: i128) -> Result<(i128, i128), MathError> {
    let vol = mul(sigma, sqrt_scaled(t)?)?;
    if vol == 0 {
        return Err(MathError::Domain);
    }
    let var = mul(mul(sigma, sigma)?, t)?;
    let num = ln_ratio(s, k)? + var / 2;
    let d1 = div(num, vol)?;
    Ok((d1, d1 - vol))
}

/// Abramowitz-Stegun 26.2.17. Argument and result are 1e12-scaled.
pub fn ncdf(x: i128) -> Result<i128, MathError> {
    if x < 0 {
        return Ok(SCALE - ncdf(-x)?);
    }
    if x > 8 * SCALE {
        return Ok(SCALE);
    }
    let t = div(SCALE, SCALE + mul(B0, x)?)?;
    let inner = mul(t, B5)?;
    let inner = mul(t, B4 + inner)?;
    let inner = mul(t, B3 + inner)?;
    let inner = mul(t, B2 + inner)?;
    let poly = mul(t, B1 + inner)?;
    let x2 = mul(x, x)?;
    let phi = div(exp_scaled(-x2 / 2)?, SQRT_2PI)?;
    Ok(SCALE - mul(phi, poly)?)
}

#[derive(Clone, Copy, Debug, Default)]
pub struct VolAcc {
    prev: u64,
    n: u32,
    sum_sq: i128,
}

impl VolAcc {
    pub fn push(&mut self, price: u64) -> Result<(), MathError> {
        if price == 0 {
            return Ok(());
        }
        if self.prev != 0 {
            let r = log_return(self.prev, price)?;
            self.sum_sq = self.sum_sq.checked_add(mul(r, r)?).ok_or(MathError::Overflow)?;
            self.n += 1;
        }
        self.prev = price;
        Ok(())
    }

    pub fn finish(self) -> Result<Option<i128>, MathError> {
        if self.n < 24 {
            return Ok(None);
        }
        let mean_sq = self.sum_sq / self.n as i128;
        let hourly = sqrt_scaled(mean_sq)?;
        let periods = SCALE * 24 * 365;
        Ok(Some(mul(hourly, sqrt_scaled(periods)?)?))
    }
}

pub fn realized_vol(log_returns: &[i128]) -> Result<Option<i128>, MathError> {
    if log_returns.len() < 24 {
        return Ok(None);
    }
    let mut sum_sq: i128 = 0;
    for r in log_returns {
        sum_sq = sum_sq.checked_add(mul(*r, *r)?).ok_or(MathError::Overflow)?;
    }
    let mean_sq = sum_sq / log_returns.len() as i128;
    let hourly = sqrt_scaled(mean_sq)?;
    let periods = SCALE * 24 * 365;
    Ok(Some(mul(hourly, sqrt_scaled(periods)?)?))
}

pub fn clamp_vol(sigma: i128, bucket: Bucket) -> i128 {
    let (lo, hi) = match bucket {
        Bucket::Crypto => (250_000_000_000, 2_000_000_000_000),
        Bucket::Equity => (200_000_000_000, 1_500_000_000_000),
        Bucket::Fx => (150_000_000_000, 1_000_000_000_000),
    };
    sigma.clamp(lo, hi)
}

/// Store `next` so the log-return from `prev` is inside ±15%.
pub fn clamp_price(prev: u64, next: u64) -> Result<u64, MathError> {
    if prev == 0 || next == 0 {
        return Ok(next);
    }
    let r = ln_ratio(next as i128, prev as i128)?;
    let clamped = r.clamp(-LOG_RETURN_CLAMP, LOG_RETURN_CLAMP);
    if clamped == r {
        return Ok(next);
    }
    let scaled = mul(prev as i128, exp_scaled(clamped)?)?;
    if scaled <= 0 {
        return Err(MathError::Domain);
    }
    u64::try_from(scaled).map_err(|_| MathError::Overflow)
}

pub fn log_return(prev: u64, next: u64) -> Result<i128, MathError> {
    if prev == 0 || next == 0 {
        return Err(MathError::Domain);
    }
    ln_ratio(next as i128, prev as i128)
}

/// Signed trader PnL in quote lots / USDC atoms.
/// `quantity` is base lots, prices are quote lots per base lot.
pub fn realized_pnl(side: Side, base_lots: u64, p_open: u64, p_close: u64) -> i128 {
    let dir: i128 = match side {
        Side::Long => 1,
        Side::Short => -1,
    };
    dir * base_lots as i128 * (p_close as i128 - p_open as i128)
}

/// Funding cost paid by the trader, in quote lots.
/// Positive when the trader pays. `cum` is quote lots per base lot.
pub fn funding_paid(side: Side, base_lots: u64, cum_open: i64, cum_close: i64) -> i128 {
    let dir: i128 = match side {
        Side::Long => 1,
        Side::Short => -1,
    };
    dir * base_lots as i128 * (cum_close as i128 - cum_open as i128)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Payout {
    pub user_micro: u64,
    pub vault_pnl_micro: i128,
    pub bounty_micro: u64,
    pub unused_reserve_micro: u64,
}

/// One funding charge. Positive funding is taken from the reserve first and
/// only the excess reduces the floor. Negative funding (the trader receives)
/// is added once. The result errors instead of truncating above `u64::MAX`.
pub fn settle_payout(
    floor_micro: u64,
    reserve_micro: u64,
    pnl: i128,
    funding: i128,
    bounty_cap: u64,
) -> Result<Payout, MathError> {
    let floor = i128::from(floor_micro);
    let reserve = i128::from(reserve_micro);
    let bounty = i128::from(bounty_cap).min(reserve).max(0);
    let after_bounty = reserve - bounty;
    let funding_pos = funding.max(0);
    let from_reserve = funding_pos.min(after_bounty);
    let from_floor = funding_pos - from_reserve;
    let received = (-funding).max(0);
    let user_i = floor
        .checked_add(pnl)
        .and_then(|v| v.checked_sub(from_floor))
        .and_then(|v| v.checked_add(received))
        .ok_or(MathError::Overflow)?;
    let user_from_floor = user_i.max(0);
    if user_from_floor > i128::from(u64::MAX) {
        return Err(MathError::Overflow);
    }
    let unused = after_bounty - from_reserve;
    if unused < 0 || unused > i128::from(u64::MAX) {
        return Err(MathError::Overflow);
    }
    let user_micro = u64::try_from(user_from_floor)
        .map_err(|_| MathError::Overflow)?
        .checked_add(unused as u64)
        .ok_or(MathError::Overflow)?;
    Ok(Payout {
        user_micro,
        vault_pnl_micro: user_i.min(0),
        bounty_micro: bounty as u64,
        unused_reserve_micro: unused as u64,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LevTier {
    pub upper_bound: u64,
    pub max_leverage: u64,
}

/// Phoenix `LeverageTiers::get_leverage_constant`, in integers.
/// Size past the last tier is 1×. The first tier is used as-is; later tiers
/// interpolate from the previous bound.
pub fn leverage_for_size(tiers: &[LevTier; 4], size: u64) -> u64 {
    for (i, tier) in tiers.iter().enumerate() {
        if tier.upper_bound == 0 {
            continue;
        }
        if size <= tier.upper_bound {
            let here = tier.max_leverage.max(1);
            if i == 0 {
                return here;
            }
            let prev = tiers[i - 1];
            if prev.upper_bound == 0 {
                return here;
            }
            return interpolate_leverage(prev.upper_bound, prev.max_leverage.max(1), tier.upper_bound, here, size).max(1);
        }
    }
    1
}

fn interpolate_leverage(x1: u64, y1: u64, x2: u64, y2: u64, x: u64) -> u64 {
    if x1 >= x2 || y1 == y2 || x <= x1 {
        return y1;
    }
    if x >= x2 {
        return y2;
    }
    let dx = i128::from(x2 - x1);
    let dy = i128::from(y2) - i128::from(y1);
    let y = i128::from(y1) + dy * i128::from(x - x1) / dx;
    if y <= 0 { 1 } else { y as u64 }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CapReject {
    MaxPosition,
    SingleMarket,
    Bucket,
    Global,
    EmptyVault,
}

pub fn check_caps(
    vault_assets: u64,
    max_position: u64,
    notional: u64,
    new_market_g: u64,
    bucket: Bucket,
    bucket_g_after: u64,
    global_g_after: u64,
) -> Result<(), CapReject> {
    if vault_assets == 0 {
        return Err(CapReject::EmptyVault);
    }
    if notional > max_position {
        return Err(CapReject::MaxPosition);
    }
    if exceeds(new_market_g, vault_assets, SINGLE_MARKET_BPS) {
        return Err(CapReject::SingleMarket);
    }
    let bucket_bps = match bucket {
        Bucket::Crypto => CRYPTO_BUCKET_BPS,
        Bucket::Equity => EQUITY_BUCKET_BPS,
        Bucket::Fx => FX_BUCKET_BPS,
    };
    if exceeds(bucket_g_after, vault_assets, bucket_bps) {
        return Err(CapReject::Bucket);
    }
    if exceeds(global_g_after, vault_assets, GLOBAL_BPS) {
        return Err(CapReject::Global);
    }
    Ok(())
}

pub fn new_gross(long_oi: u64, short_oi: u64, side: Side, notional: u64) -> (u64, u64, u64) {
    let (long, short) = match side {
        Side::Long => (long_oi.saturating_add(notional), short_oi),
        Side::Short => (long_oi, short_oi.saturating_add(notional)),
    };
    (long, short, long.max(short))
}

pub fn bucket_of_symbol(symbol: &str) -> Option<Bucket> {
    const CRYPTO: &[&str] = &[
        "SOL", "BTC", "ETH", "WETH", "WBTC", "BONK", "WIF", "JUP", "PYTH", "JTO", "RNDR", "LINK",
        "DOGE", "AVAX", "SUI", "APT", "ARB", "OP",
    ];
    const EQUITY: &[&str] = &[
        "NVDA", "TSLA", "AAPL", "AMZN", "MSFT", "GOOGL", "GOOG", "META", "AMD", "COIN", "ANT",
        "NFLX", "AVGO", "PLTR", "MSTR", "HOOD",
    ];
    const FX: &[&str] = &[
        "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "EURUSD", "GBPUSD", "USDJPY", "AUDUSD",
        "USDCAD", "USDCHF",
    ];
    let sym = symbol.trim_end_matches('\0').trim();
    if CRYPTO.iter().any(|s| *s == sym) {
        Some(Bucket::Crypto)
    } else if EQUITY.iter().any(|s| *s == sym) {
        Some(Bucket::Equity)
    } else if FX.iter().any(|s| *s == sym) {
        Some(Bucket::Fx)
    } else {
        None
    }
}

/// True when an equity tenor covers any hour the cash session is shut.
pub fn spans_closed_session(start_unix: i64, end_unix: i64, bucket: Bucket) -> bool {
    if bucket != Bucket::Equity || end_unix <= start_unix {
        return false;
    }
    let mut t = start_unix;
    let step = 60 * 60;
    while t < end_unix {
        if !equity_session_open(t) {
            return true;
        }
        t += step;
    }
    !equity_session_open(end_unix.saturating_sub(1))
}

/// US cash session approximated as 14:30–21:00 UTC, Monday–Friday.
pub fn equity_session_open(unix: i64) -> bool {
    if unix < 0 {
        return false;
    }
    let day = unix.div_euclid(86_400);
    let weekday = (day + 4).rem_euclid(7); // 1970-01-01 Thursday
    if weekday == 0 || weekday == 6 {
        return false;
    }
    let sec = unix.rem_euclid(86_400);
    sec >= 14 * 3600 + 30 * 60 && sec < 21 * 3600
}

#[cfg(test)]
fn round_milli(scaled: i128) -> i128 {
    (scaled * 1000 + SCALE / 2) / SCALE
}

pub fn cents(micro: i128) -> i128 {
    if micro >= 0 {
        (micro + CENT / 2) / CENT
    } else {
        (micro - CENT / 2) / CENT
    }
}

fn exceeds(g: u64, vault: u64, bps: u32) -> bool {
    (g as u128).saturating_mul(10_000) > (vault as u128).saturating_mul(bps as u128)
}

fn mul(a: i128, b: i128) -> Result<i128, MathError> {
    a.checked_mul(b)
        .and_then(|v| v.checked_div(SCALE))
        .ok_or(MathError::Overflow)
}

fn div(a: i128, b: i128) -> Result<i128, MathError> {
    if b == 0 {
        return Err(MathError::Domain);
    }
    a.checked_mul(SCALE)
        .and_then(|v| v.checked_div(b))
        .ok_or(MathError::Overflow)
}

fn mul_micro_by_ratio(amount: i128, num: i128, den: i128) -> Result<i128, MathError> {
    amount
        .checked_mul(num)
        .and_then(|v| v.checked_div(den))
        .ok_or(MathError::Overflow)
}

fn sqrt_scaled(a: i128) -> Result<i128, MathError> {
    if a < 0 {
        return Err(MathError::Domain);
    }
    if a == 0 {
        return Ok(0);
    }
    let rad = a.checked_mul(SCALE).ok_or(MathError::Overflow)?;
    Ok(isqrt(rad))
}

fn isqrt(n: i128) -> i128 {
    if n <= 0 {
        return 0;
    }
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    x
}

pub fn exp_scaled(x: i128) -> Result<i128, MathError> {
    if x > 40 * SCALE {
        return Ok(40 * SCALE);
    }
    if x < -40 * SCALE {
        return Ok(0);
    }
    let mut n = x / LN2;
    let mut r = x - n * LN2;
    let half = LN2 / 2;
    if r > half {
        r -= LN2;
        n += 1;
    } else if r < -half {
        r += LN2;
        n -= 1;
    }
    let mut term = SCALE;
    let mut sum = SCALE;
    let mut k = 1i128;
    while k < 40 {
        term = term
            .checked_mul(r)
            .and_then(|v| v.checked_div(SCALE))
            .and_then(|v| v.checked_div(k))
            .ok_or(MathError::Overflow)?;
        if term == 0 {
            break;
        }
        sum = sum.checked_add(term).ok_or(MathError::Overflow)?;
        k += 1;
    }
    if n >= 0 {
        sum.checked_shl(n as u32).ok_or(MathError::Overflow)
    } else {
        Ok(sum >> ((-n) as u32))
    }
}

pub fn ln_scaled(x: i128) -> Result<i128, MathError> {
    if x <= 0 {
        return Err(MathError::Domain);
    }
    let mut v = x;
    let mut exp2: i128 = 0;
    while v >= 2 * SCALE {
        v /= 2;
        exp2 += 1;
    }
    while v < SCALE {
        v = v.saturating_mul(2);
        exp2 -= 1;
    }
    let z = div(v - SCALE, v + SCALE)?;
    let z2 = mul(z, z)?;
    let mut term = z;
    let mut sum = z;
    let mut k = 1i128;
    while k < 30 {
        term = mul(term, z2)?;
        if term == 0 {
            break;
        }
        sum += term / (2 * k + 1);
        k += 1;
    }
    Ok(sum * 2 + exp2 * LN2)
}

fn ln_ratio(a: i128, b: i128) -> Result<i128, MathError> {
    if a <= 0 || b <= 0 {
        return Err(MathError::Domain);
    }
    Ok(ln_scaled(a)? - ln_scaled(b)?)
}

/// Margin required so notional / equity <= 2, given Phoenix initial margin
/// and the market's max leverage (integer, e.g. 10).
pub fn margin_top_up(effective_collateral: i64, initial_margin: u64, max_leverage: u64) -> u64 {
    if max_leverage <= 2 || initial_margin == 0 {
        return 0;
    }
    let required = (initial_margin as i128) * (max_leverage as i128) / 2;
    let equity = effective_collateral as i128;
    if equity >= required {
        0
    } else {
        let gap = required - equity;
        if gap >= i128::from(u64::MAX) {
            u64::MAX
        } else {
            gap as u64
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_cents(actual_micro: i128, dollars: &str) {
        let expect: i128 = dollars
            .parse::<f64>()
            .map(|v| (v * 100.0).round() as i128)
            .unwrap();
        assert_eq!(
            cents(actual_micro),
            expect,
            "got {:.4} want {dollars}",
            actual_micro as f64 / MICRO as f64
        );
    }

    fn vector(sigma_rv: f64, tenor: Tenor, j: f64) -> Quote {
        quote(QuoteInput {
            notional_micro: 1_000 * MICRO as u64,
            floor_bps: 1_000,
            stop_bps: 3_500,
            sigma_rv: (sigma_rv * SCALE as f64).round() as i128,
            tenor,
            u_liab: SCALE / 2,
            j_fair_override_micro: Some((j * MICRO as f64).round() as i128),
            lambda_per_year: 0,
            mu_excess_per_1k_micro: 0,
            weekend_gap_per_1k_micro: 0,
            spans_closed_session: false,
            side: Side::Long,
        })
        .unwrap()
    }

    #[test]
    fn spec_pricing_vectors_match_to_the_cent() {
        let sol24 = vector(0.80, Tenor::Hours24, 0.99);
        assert_eq!(round_milli(sol24.sigma_eff), 935);
        assert_cents(sol24.bs_rv_micro, "0.08");
        assert_cents(sol24.fair_micro, "1.07");
        assert_cents(sol24.charged_micro, "1.45");
        assert_cents(sol24.edge_micro, "0.38");

        let sol7 = vector(0.80, Tenor::Days7, 6.90);
        assert_eq!(round_milli(sol7.sigma_eff), 935);
        assert_cents(sol7.bs_rv_micro, "9.59");
        assert_cents(sol7.fair_micro, "16.49");
        assert_cents(sol7.charged_micro, "22.66");
        assert_cents(sol7.edge_micro, "6.17");

        let nvda24 = vector(0.50, Tenor::Hours24, 0.29);
        assert_eq!(round_milli(nvda24.sigma_eff), 584);
        assert_cents(nvda24.bs_rv_micro, "0.00");
        assert_cents(nvda24.fair_micro, "0.29");
        assert_cents(nvda24.charged_micro, "0.75");
        assert_cents(nvda24.edge_micro, "0.46");

        let nvda7 = vector(0.50, Tenor::Days7, 3.21);
        assert_eq!(round_milli(nvda7.sigma_eff), 584);
        assert_cents(nvda7.bs_rv_micro, "1.83");
        assert_cents(nvda7.fair_micro, "5.04");
        assert_cents(nvda7.charged_micro, "7.33");
        assert_cents(nvda7.edge_micro, "2.29");
    }

    #[test]
    fn jump_is_monotonic_and_bounded() {
        let base = |lambda: i128, seconds: u64| {
            jump_fair_micro(
                1_000 * MICRO as u64,
                1_000,
                3_500,
                seconds,
                lambda * SCALE,
                45 * MICRO,
                0,
                false,
            )
            .unwrap()
        };
        let day = 24 * 60 * 60;
        let j1 = base(8, day);
        let j2 = base(16, day);
        let j3 = base(8, 7 * day);
        assert!(j2 > j1);
        assert!(j3 > j1);
        let width = 1_000 * MICRO * 25 / 100;
        let t = (day as i128) * SCALE / SECONDS_PER_YEAR;
        let bound = 8 * SCALE * t / SCALE * width / SCALE;
        assert!(j1 <= bound + 1);
        assert!(j1 > 0);
    }

    #[test]
    fn payout_splits_floor_and_tail() {
        let floor = 100u64;
        let reserve = 10u64;
        let flat = settle_payout(floor, reserve, 0, 0, 0).unwrap();
        assert_eq!(flat.user_micro, 110);
        assert_eq!(flat.vault_pnl_micro, 0);

        let loss_inside = settle_payout(floor, reserve, -40, 0, 0).unwrap();
        assert_eq!(loss_inside.user_micro, 70);
        assert_eq!(loss_inside.vault_pnl_micro, 0);

        let tail = settle_payout(floor, reserve, -150, 0, 5).unwrap();
        assert_eq!(tail.bounty_micro, 5);
        assert_eq!(tail.unused_reserve_micro, 5);
        assert_eq!(tail.user_micro, 5);
        assert_eq!(tail.vault_pnl_micro, -50);
    }

    #[test]
    fn funding_is_charged_once_from_the_reserve() {
        // F = 100, reserve = 10, flat price, funding = 8. One charge leaves
        // the user 102. Subtracting funding from the floor and the reserve
        // would leave 94.
        let once = settle_payout(100, 10, 0, 8, 0).unwrap();
        assert_eq!(once.user_micro, 102);
        assert_eq!(once.vault_pnl_micro, 0);
        assert_eq!(once.unused_reserve_micro, 2);

        let excess = settle_payout(100, 10, 0, 100, 0).unwrap();
        assert_eq!(excess.user_micro, 10);
        assert_eq!(excess.unused_reserve_micro, 0);

        let received = settle_payout(100, 10, 0, -4, 0).unwrap();
        assert_eq!(received.user_micro, 114);
        assert_eq!(received.vault_pnl_micro, 0);
    }

    #[test]
    fn settle_payout_rejects_u64_overflow() {
        let err = settle_payout(u64::MAX, 0, i128::from(u64::MAX), 0, 0);
        assert_eq!(err, Err(MathError::Overflow));
    }

    #[test]
    fn tiny_floor_locks_the_wider_tail() {
        let notional = 1_000_000u64;
        let standard = tail_liability_micro(notional, 1_000, 3_500).unwrap();
        assert_eq!(standard, notional * 3_000 / 10_000);
        let tiny = tail_liability_micro(notional, 1, 3_500).unwrap();
        assert_eq!(tiny, notional * (3_500 - 1 + 500) / 10_000);
        assert!(tiny > standard);
        assert_eq!(risk_notional(notional, 1_000, 3_500).unwrap(), notional);
        assert!(risk_notional(notional, 1, 3_500).unwrap() > notional);
    }

    #[test]
    fn leverage_steps_down_with_size() {
        let tiers = [
            LevTier { upper_bound: 1_000, max_leverage: 20 },
            LevTier { upper_bound: 10_000, max_leverage: 10 },
            LevTier { upper_bound: 100_000, max_leverage: 5 },
            LevTier { upper_bound: u32::MAX as u64, max_leverage: 1 },
        ];
        assert_eq!(leverage_for_size(&tiers, 100), 20);
        assert_eq!(leverage_for_size(&tiers, 1_000), 20);
        let mid = leverage_for_size(&tiers, 5_500);
        assert!(mid < 20 && mid > 10, "interpolated {mid}");
        assert_eq!(leverage_for_size(&tiers, 10_000), 10);
        assert_eq!(leverage_for_size(&tiers, u64::MAX), 1);
    }

    #[test]
    fn price_band_rejects_a_dislocated_fill() {
        assert!(price_within_bps(100, 100, 200));
        assert!(price_within_bps(102, 100, 200));
        assert!(!price_within_bps(160, 100, 200));
        assert!(!price_within_bps(1, 100, 200));
        assert!(!price_within_bps(0, 100, 200));
    }

    #[test]
    fn caps_reject_each_limit() {
        assert_eq!(
            check_caps(1_000, 100, 101, 0, Bucket::Crypto, 0, 0),
            Err(CapReject::MaxPosition)
        );
        assert_eq!(
            check_caps(1_000, 10_000, 360, 360, Bucket::Crypto, 360, 360),
            Err(CapReject::SingleMarket)
        );
        assert_eq!(
            check_caps(1_000, 10_000, 200, 300, Bucket::Equity, 410, 410),
            Err(CapReject::Bucket)
        );
        assert_eq!(
            check_caps(1_000, 10_000, 100, 200, Bucket::Crypto, 400, 760),
            Err(CapReject::Global)
        );
        assert!(check_caps(1_000, 10_000, 100, 200, Bucket::Crypto, 400, 700).is_ok());
    }

    #[test]
    fn vol_floor_and_clamp() {
        assert!(realized_vol(&[SCALE / 100; 23]).unwrap().is_none());
        let samples = vec![50_000_000_000i128; 24];
        let vol = realized_vol(&samples).unwrap().unwrap();
        let annual = clamp_vol(vol, Bucket::Crypto);
        assert!(annual >= 250_000_000_000 && annual <= 2_000_000_000_000);
        let clamped = clamp_price(1000, 2000).unwrap();
        let r = log_return(1000, clamped).unwrap();
        assert!(r <= LOG_RETURN_CLAMP + SCALE / 1000);
        assert!(r > LOG_RETURN_CLAMP - SCALE / 50);
    }

    #[test]
    fn short_spread_is_finite() {
        let q = quote(QuoteInput {
            notional_micro: 1_000 * MICRO as u64,
            floor_bps: 1_000,
            stop_bps: 3_500,
            sigma_rv: 800_000_000_000,
            tenor: Tenor::Days7,
            u_liab: SCALE / 2,
            j_fair_override_micro: Some(0),
            lambda_per_year: 0,
            mu_excess_per_1k_micro: 0,
            weekend_gap_per_1k_micro: 0,
            spans_closed_session: false,
            side: Side::Short,
        })
        .unwrap();
        assert!(q.charged_micro > 0);
    }
}
