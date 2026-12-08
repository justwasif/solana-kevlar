//! Little-endian account layouts. Every multi-byte field is explicitly
//! encoded so the bytes are identical on the host and on BPF.

use pinocchio::program_error::ProgramError;

use crate::error::{KevlarError, fail};

pub const CONFIG_MAGIC: u64 = 0x4B56_4C5F_4346_4731;
pub const VAULT_MAGIC: u64 = 0x4B56_4C5F_5641_5554;
pub const MARKET_MAGIC: u64 = 0x4B56_4C5F_4D4B_5431;
pub const POSITION_MAGIC: u64 = 0x4B56_4C5F_504F_5331;
pub const PENDING_MAGIC: u64 = 0x4B56_4C5F_5045_4E44;
pub const VOL_MAGIC: u64 = 0x4B56_4C5F_564F_4C31;
pub const GAP_MAGIC: u64 = 0x4B56_4C5F_4741_5031;

pub const CONFIG_SIZE: usize = 340;
pub const VAULT_SIZE: usize = 176;
pub const MARKET_SIZE: usize = 176;
pub const POSITION_SIZE: usize = 168;
pub const PENDING_SIZE: usize = 232;
pub const VOL_SLOTS: usize = 168;
pub const VOL_SIZE: usize = 36 + VOL_SLOTS * 16;
pub const GAP_SLOTS: usize = 12;
pub const GAP_SIZE: usize = 16 + GAP_SLOTS * 24;

pub const STATUS_OPEN: u8 = 1;
pub const STATUS_SETTLED: u8 = 2;
pub const STATUS_TAILED: u8 = 3;

pub const STOP_BPS: u32 = 3_500;

fn need(data: &[u8], len: usize) -> Result<(), ProgramError> {
    if data.len() < len {
        Err(fail(KevlarError::InvalidAccount))
    } else {
        Ok(())
    }
}

fn u64_at(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}
fn i64_at(data: &[u8], at: usize) -> i64 {
    i64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}
fn u32_at(data: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(data[at..at + 4].try_into().unwrap())
}
fn put_u64(data: &mut [u8], at: usize, v: u64) {
    data[at..at + 8].copy_from_slice(&v.to_le_bytes());
}
fn put_i64(data: &mut [u8], at: usize, v: i64) {
    data[at..at + 8].copy_from_slice(&v.to_le_bytes());
}
fn put_u32(data: &mut [u8], at: usize, v: u32) {
    data[at..at + 4].copy_from_slice(&v.to_le_bytes());
}
fn put_u16(data: &mut [u8], at: usize, v: u16) {
    data[at..at + 2].copy_from_slice(&v.to_le_bytes());
}
fn u16_at(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(data[at..at + 2].try_into().unwrap())
}
fn put_key(data: &mut [u8], at: usize, key: &[u8; 32]) {
    data[at..at + 32].copy_from_slice(key);
}
fn key_at(data: &[u8], at: usize) -> [u8; 32] {
    data[at..at + 32].try_into().unwrap()
}

#[derive(Clone, Copy, Debug)]
pub struct Config {
    pub bump: u8,
    pub trader_bump: u8,
    pub next_subaccount: u8,
    pub staleness_secs: u32,
    pub max_position: u64,
    pub crank_bounty: u64,
    pub launch_crypto: i64,
    pub launch_equity: i64,
    pub launch_fx: i64,
    pub lambda_crypto: i64,
    pub lambda_equity: i64,
    pub lambda_fx: i64,
    pub mu_crypto: i64,
    pub mu_equity: i64,
    pub mu_fx: i64,
    pub weekend_gap: i64,
    pub usdc_mint: [u8; 32],
    pub vault: [u8; 32],
    pub lp_mint: [u8; 32],
    pub trader: [u8; 32],
    pub parent_trader: [u8; 32],
    pub perp_asset_map: [u8; 32],
    pub max_slippage_bps: u16,
    pub max_builder_fee_bps: u16,
    pub builder_authority: [u8; 32],
}

impl Config {
    pub fn pack(&self) -> [u8; CONFIG_SIZE] {
        let mut d = [0u8; CONFIG_SIZE];
        put_u64(&mut d, 0, CONFIG_MAGIC);
        d[8] = self.bump;
        d[9] = self.trader_bump;
        d[10] = self.next_subaccount;
        d[11] = 1;
        put_u32(&mut d, 12, self.staleness_secs);
        put_u64(&mut d, 16, self.max_position);
        put_u64(&mut d, 24, self.crank_bounty);
        put_i64(&mut d, 32, self.launch_crypto);
        put_i64(&mut d, 40, self.launch_equity);
        put_i64(&mut d, 48, self.launch_fx);
        put_i64(&mut d, 56, self.lambda_crypto);
        put_i64(&mut d, 64, self.lambda_equity);
        put_i64(&mut d, 72, self.lambda_fx);
        put_i64(&mut d, 80, self.mu_crypto);
        put_i64(&mut d, 88, self.mu_equity);
        put_i64(&mut d, 96, self.mu_fx);
        put_i64(&mut d, 104, self.weekend_gap);
        put_key(&mut d, 112, &self.usdc_mint);
        put_key(&mut d, 144, &self.vault);
        put_key(&mut d, 176, &self.lp_mint);
        put_key(&mut d, 208, &self.trader);
        put_key(&mut d, 240, &self.parent_trader);
        put_key(&mut d, 272, &self.perp_asset_map);
        put_u16(&mut d, 304, self.max_slippage_bps);
        put_u16(&mut d, 306, self.max_builder_fee_bps);
        put_key(&mut d, 308, &self.builder_authority);
        d
    }

    pub fn unpack(data: &[u8]) -> Result<Self, ProgramError> {
        need(data, CONFIG_SIZE)?;
        if u64_at(data, 0) != CONFIG_MAGIC || data[11] != 1 {
            return Err(fail(KevlarError::NotInitialized));
        }
        Ok(Self {
            bump: data[8],
            trader_bump: data[9],
            next_subaccount: data[10],
            staleness_secs: u32_at(data, 12),
            max_position: u64_at(data, 16),
            crank_bounty: u64_at(data, 24),
            launch_crypto: i64_at(data, 32),
            launch_equity: i64_at(data, 40),
            launch_fx: i64_at(data, 48),
            lambda_crypto: i64_at(data, 56),
            lambda_equity: i64_at(data, 64),
            lambda_fx: i64_at(data, 72),
            mu_crypto: i64_at(data, 80),
            mu_equity: i64_at(data, 88),
            mu_fx: i64_at(data, 96),
            weekend_gap: i64_at(data, 104),
            usdc_mint: key_at(data, 112),
            vault: key_at(data, 144),
            lp_mint: key_at(data, 176),
            trader: key_at(data, 208),
            parent_trader: key_at(data, 240),
            perp_asset_map: key_at(data, 272),
            max_slippage_bps: u16_at(data, 304),
            max_builder_fee_bps: u16_at(data, 306),
            builder_authority: key_at(data, 308),
        })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Vault {
    pub bump: u8,
    pub token_bump: u8,
    pub lp_bump: u8,
    pub usdc_mint: [u8; 32],
    pub vault_token: [u8; 32],
    pub lp_mint: [u8; 32],
    pub total_assets: u64,
    pub user_escrow: u64,
    pub locked_liability: u64,
    pub lp_supply: u64,
    pub margin_posted: u64,
    pub crypto_g: u64,
    pub equity_g: u64,
    pub fx_g: u64,
}

impl Vault {
    pub fn global_g(&self) -> u64 {
        self.crypto_g
            .saturating_add(self.equity_g)
            .saturating_add(self.fx_g)
    }

    pub fn pack(&self) -> [u8; VAULT_SIZE] {
        let mut d = [0u8; VAULT_SIZE];
        put_u64(&mut d, 0, VAULT_MAGIC);
        d[8] = self.bump;
        d[9] = self.token_bump;
        d[10] = self.lp_bump;
        put_key(&mut d, 16, &self.usdc_mint);
        put_key(&mut d, 48, &self.vault_token);
        put_key(&mut d, 80, &self.lp_mint);
        put_u64(&mut d, 112, self.total_assets);
        put_u64(&mut d, 120, self.user_escrow);
        put_u64(&mut d, 128, self.locked_liability);
        put_u64(&mut d, 136, self.lp_supply);
        put_u64(&mut d, 144, self.margin_posted);
        put_u64(&mut d, 152, self.crypto_g);
        put_u64(&mut d, 160, self.equity_g);
        put_u64(&mut d, 168, self.fx_g);
        d
    }

    pub fn unpack(data: &[u8]) -> Result<Self, ProgramError> {
        need(data, VAULT_SIZE)?;
        if u64_at(data, 0) != VAULT_MAGIC {
            return Err(fail(KevlarError::InvalidAccount));
        }
        Ok(Self {
            bump: data[8],
            token_bump: data[9],
            lp_bump: data[10],
            usdc_mint: key_at(data, 16),
            vault_token: key_at(data, 48),
            lp_mint: key_at(data, 80),
            total_assets: u64_at(data, 112),
            user_escrow: u64_at(data, 120),
            locked_liability: u64_at(data, 128),
            lp_supply: u64_at(data, 136),
            margin_posted: u64_at(data, 144),
            crypto_g: u64_at(data, 152),
            equity_g: u64_at(data, 160),
            fx_g: u64_at(data, 168),
        })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Market {
    pub bucket: u8,
    pub subaccount_index: u8,
    pub base_lot_decimals: i8,
    pub bump: u8,
    pub asset_id: u32,
    pub symbol: [u8; 16],
    pub orderbook: [u8; 32],
    pub spline: [u8; 32],
    pub child_trader: [u8; 32],
    pub tick_size: u64,
    pub gross_long: u64,
    pub gross_short: u64,
    pub max_leverage: u64,
    /// Cap-weighted open interest. A 10% floor stores the raw notional.
    pub risk_long: u64,
    pub risk_short: u64,
}

impl Market {
    pub fn gross(&self) -> u64 {
        self.gross_long.max(self.gross_short)
    }

    pub fn symbol_str(&self) -> &str {
        let end = self
            .symbol
            .iter()
            .position(|b| *b == 0)
            .unwrap_or(self.symbol.len());
        core::str::from_utf8(&self.symbol[..end]).unwrap_or("")
    }

    pub fn pack(&self) -> [u8; MARKET_SIZE] {
        let mut d = [0u8; MARKET_SIZE];
        put_u64(&mut d, 0, MARKET_MAGIC);
        d[8] = self.bucket;
        d[9] = self.subaccount_index;
        d[10] = self.base_lot_decimals as u8;
        d[11] = self.bump;
        put_u32(&mut d, 12, self.asset_id);
        d[16..32].copy_from_slice(&self.symbol);
        put_key(&mut d, 32, &self.orderbook);
        put_key(&mut d, 64, &self.spline);
        put_key(&mut d, 96, &self.child_trader);
        put_u64(&mut d, 128, self.tick_size);
        put_u64(&mut d, 136, self.gross_long);
        put_u64(&mut d, 144, self.gross_short);
        put_u64(&mut d, 152, self.max_leverage);
        put_u64(&mut d, 160, self.risk_long);
        put_u64(&mut d, 168, self.risk_short);
        d
    }

    pub fn unpack(data: &[u8]) -> Result<Self, ProgramError> {
        need(data, MARKET_SIZE)?;
        if u64_at(data, 0) != MARKET_MAGIC {
            return Err(fail(KevlarError::InvalidAccount));
        }
        Ok(Self {
            bucket: data[8],
            subaccount_index: data[9],
            base_lot_decimals: data[10] as i8,
            bump: data[11],
            asset_id: u32_at(data, 12),
            symbol: data[16..32].try_into().unwrap(),
            orderbook: key_at(data, 32),
            spline: key_at(data, 64),
            child_trader: key_at(data, 96),
            tick_size: u64_at(data, 128),
            gross_long: u64_at(data, 136),
            gross_short: u64_at(data, 144),
            max_leverage: u64_at(data, 152),
            risk_long: u64_at(data, 160),
            risk_short: u64_at(data, 168),
        })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Position {
    pub status: u8,
    pub side: u8,
    pub bucket: u8,
    pub bump: u8,
    pub floor_bps: u32,
    pub stop_bps: u32,
    pub owner: [u8; 32],
    pub market: [u8; 32],
    pub base_lots: u64,
    pub notional: u64,
    pub p_open: u64,
    pub cum_funding_open: i64,
    pub premium: u64,
    pub funding_reserve: u64,
    pub margin_posted: u64,
    pub open_ts: i64,
    pub expiry_ts: i64,
    pub nonce: u64,
}

impl Position {
    pub fn pack(&self) -> [u8; POSITION_SIZE] {
        let mut d = [0u8; POSITION_SIZE];
        put_u64(&mut d, 0, POSITION_MAGIC);
        d[8] = self.status;
        d[9] = self.side;
        d[10] = self.bucket;
        d[11] = self.bump;
        put_u32(&mut d, 12, self.floor_bps);
        put_u32(&mut d, 16, self.stop_bps);
        put_key(&mut d, 24, &self.owner);
        put_key(&mut d, 56, &self.market);
        put_u64(&mut d, 88, self.base_lots);
        put_u64(&mut d, 96, self.notional);
        put_u64(&mut d, 104, self.p_open);
        put_i64(&mut d, 112, self.cum_funding_open);
        put_u64(&mut d, 120, self.premium);
        put_u64(&mut d, 128, self.funding_reserve);
        put_u64(&mut d, 136, self.margin_posted);
        put_i64(&mut d, 144, self.open_ts);
        put_i64(&mut d, 152, self.expiry_ts);
        put_u64(&mut d, 160, self.nonce);
        d
    }

    pub fn unpack(data: &[u8]) -> Result<Self, ProgramError> {
        need(data, POSITION_SIZE)?;
        if u64_at(data, 0) != POSITION_MAGIC {
            return Err(fail(KevlarError::InvalidAccount));
        }
        Ok(Self {
            status: data[8],
            side: data[9],
            bucket: data[10],
            bump: data[11],
            floor_bps: u32_at(data, 12),
            stop_bps: u32_at(data, 16),
            owner: key_at(data, 24),
            market: key_at(data, 56),
            base_lots: u64_at(data, 88),
            notional: u64_at(data, 96),
            p_open: u64_at(data, 104),
            cum_funding_open: i64_at(data, 112),
            premium: u64_at(data, 120),
            funding_reserve: u64_at(data, 128),
            margin_posted: u64_at(data, 136),
            open_ts: i64_at(data, 144),
            expiry_ts: i64_at(data, 152),
            nonce: u64_at(data, 160),
        })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Pending {
    pub bump: u8,
    pub side: u8,
    pub bucket: u8,
    pub tenor: u8,
    pub floor_bps: u32,
    pub owner: [u8; 32],
    pub market: [u8; 32],
    pub base_lots: u64,
    pub notional: u64,
    pub mark_qpl: u64,
    pub limit_ticks: u64,
    pub cum_funding: i64,
    pub premium: u64,
    pub floor_micro: u64,
    pub reserve: u64,
    pub margin: u64,
    pub open_ts: i64,
    pub expiry_ts: i64,
    pub slot_expiry: u64,
    pub nonce: u64,
    pub client_hi: u64,
    pub client_lo: u64,
}

impl Pending {
    pub fn pack(&self) -> [u8; PENDING_SIZE] {
        let mut d = [0u8; PENDING_SIZE];
        put_u64(&mut d, 0, PENDING_MAGIC);
        d[8] = self.bump;
        d[9] = self.side;
        d[10] = self.bucket;
        d[11] = self.tenor;
        put_u32(&mut d, 12, self.floor_bps);
        put_key(&mut d, 16, &self.owner);
        put_key(&mut d, 48, &self.market);
        put_u64(&mut d, 80, self.base_lots);
        put_u64(&mut d, 88, self.notional);
        put_u64(&mut d, 96, self.mark_qpl);
        put_u64(&mut d, 104, self.limit_ticks);
        put_i64(&mut d, 112, self.cum_funding);
        put_u64(&mut d, 120, self.premium);
        put_u64(&mut d, 128, self.floor_micro);
        put_u64(&mut d, 136, self.reserve);
        put_u64(&mut d, 144, self.margin);
        put_i64(&mut d, 152, self.open_ts);
        put_i64(&mut d, 160, self.expiry_ts);
        put_u64(&mut d, 168, self.slot_expiry);
        put_u64(&mut d, 176, self.nonce);
        put_u64(&mut d, 184, self.client_hi);
        put_u64(&mut d, 192, self.client_lo);
        d
    }

    pub fn unpack(data: &[u8]) -> Result<Self, ProgramError> {
        need(data, PENDING_SIZE)?;
        if u64_at(data, 0) != PENDING_MAGIC {
            return Err(fail(KevlarError::InvalidAccount));
        }
        Ok(Self {
            bump: data[8],
            side: data[9],
            bucket: data[10],
            tenor: data[11],
            floor_bps: u32_at(data, 12),
            owner: key_at(data, 16),
            market: key_at(data, 48),
            base_lots: u64_at(data, 80),
            notional: u64_at(data, 88),
            mark_qpl: u64_at(data, 96),
            limit_ticks: u64_at(data, 104),
            cum_funding: i64_at(data, 112),
            premium: u64_at(data, 120),
            floor_micro: u64_at(data, 128),
            reserve: u64_at(data, 136),
            margin: u64_at(data, 144),
            open_ts: i64_at(data, 152),
            expiry_ts: i64_at(data, 160),
            slot_expiry: u64_at(data, 168),
            nonce: u64_at(data, 176),
            client_hi: u64_at(data, 184),
            client_lo: u64_at(data, 192),
        })
    }
}

pub fn vol_init_in(data: &mut [u8], bump: u8) {
    data[..VOL_SIZE].fill(0);
    put_u64(data, 0, VOL_MAGIC);
    data[28] = bump;
}

pub fn vol_unpack_header(data: &[u8]) -> Result<(u16, u16, i64, u64), ProgramError> {
    need(data, VOL_SIZE)?;
    if u64_at(data, 0) != VOL_MAGIC {
        return Err(fail(KevlarError::InvalidAccount));
    }
    let count = u16::from_le_bytes(data[8..10].try_into().unwrap());
    let cursor = u16::from_le_bytes(data[10..12].try_into().unwrap());
    Ok((count, cursor, i64_at(data, 12), u64_at(data, 20)))
}

pub fn vol_write_header(data: &mut [u8], count: u16, cursor: u16, last_ts: i64, last_price: u64) {
    data[8..10].copy_from_slice(&count.to_le_bytes());
    data[10..12].copy_from_slice(&cursor.to_le_bytes());
    put_i64(data, 12, last_ts);
    put_u64(data, 20, last_price);
}

pub fn vol_slot(data: &[u8], index: usize) -> (i64, u64) {
    let at = 36 + index * 16;
    (i64_at(data, at), u64_at(data, at + 8))
}

pub fn vol_set_slot(data: &mut [u8], index: usize, ts: i64, price: u64) {
    let at = 36 + index * 16;
    put_i64(data, at, ts);
    put_u64(data, at + 8, price);
}

/// Chronological prices, oldest first.
pub fn vol_prices(data: &[u8]) -> Result<[u64; VOL_SLOTS], ProgramError> {
    let (count, cursor, _, _) = vol_unpack_header(data)?;
    let mut out = [0u64; VOL_SLOTS];
    let n = count as usize;
    if n == 0 {
        return Ok(out);
    }
    if (count as usize) < VOL_SLOTS {
        for i in 0..n {
            out[i] = vol_slot(data, i).1;
        }
    } else {
        let start = cursor as usize % VOL_SLOTS;
        for i in 0..VOL_SLOTS {
            let idx = (start + i) % VOL_SLOTS;
            out[i] = vol_slot(data, idx).1;
        }
    }
    Ok(out)
}

pub fn gap_init() -> [u8; GAP_SIZE] {
    let mut d = [0u8; GAP_SIZE];
    put_u64(&mut d, 0, GAP_MAGIC);
    d
}

pub fn gap_check(data: &[u8]) -> Result<(), ProgramError> {
    need(data, GAP_SIZE)?;
    if u64_at(data, 0) != GAP_MAGIC {
        Err(fail(KevlarError::InvalidAccount))
    } else {
        Ok(())
    }
}

pub fn gap_slot(data: &[u8], index: usize) -> (u64, u64, u64) {
    let at = 16 + index * 24;
    (u64_at(data, at), u64_at(data, at + 8), u64_at(data, at + 16))
}

pub fn gap_set_slot(data: &mut [u8], index: usize, week: u64, friday: u64, reopen: u64) {
    let at = 16 + index * 24;
    put_u64(data, at, week);
    put_u64(data, at + 8, friday);
    put_u64(data, at + 16, reopen);
}

pub fn write_account<const N: usize>(
    account: &pinocchio::account_info::AccountInfo,
    bytes: &[u8; N],
) -> Result<(), ProgramError> {
    let mut data = account
        .try_borrow_mut_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    if data.len() < N {
        return Err(fail(KevlarError::InvalidAccount));
    }
    data[..N].copy_from_slice(bytes);
    Ok(())
}

pub fn read_account(account: &pinocchio::account_info::AccountInfo) -> Result<VecBuf, ProgramError> {
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    Ok(VecBuf {
        raw: data.to_vec(),
    })
}

/// Owned copy of account bytes, allocated so the BPF stack stays small.
pub struct VecBuf {
    raw: std::vec::Vec<u8>,
}

impl core::ops::Deref for VecBuf {
    type Target = [u8];
    fn deref(&self) -> &Self::Target {
        &self.raw
    }
}
