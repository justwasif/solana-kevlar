//! Field reads from a Phoenix `PerpAssetMap` slot.
//!
//! Offsets follow the 0.19.0 layout: 48-byte header, 1584-byte entries,
//! cumulative funding at entry+1328 (spec §1). The whole metadata slot is
//! 1568 bytes, so this walks the account in place instead of copying it.

use pinocchio::program_error::ProgramError;

use crate::error::{KevlarError, fail};

const HEADER: usize = 48;
const ENTRY: usize = 1584;
const OFF_MARK_SLOT: usize = 32;
const OFF_MARK_TICKS: usize = 40;
const OFF_MARKET: usize = 920;
const OFF_TICK: usize = 952;
const OFF_ASSET_LO: usize = 960;
const OFF_DECIMALS: usize = 962;
const OFF_ASSET_HI: usize = 964;
const OFF_TIER0: usize = 1032;
const OFF_MAX_LEV: usize = 1040;
const TIER_SIZE: usize = 24;
const OFF_CUM: usize = 1328;
const OFF_TOMB: usize = 1466;
const OFF_VARIANT: usize = 1583;

#[derive(Clone, Copy, Debug)]
pub struct ListedMarket {
    pub asset_id: u32,
    pub mark_ticks: u64,
    pub mark_slot: u64,
    pub tick_size: u64,
    pub base_lot_decimals: i8,
    pub cum_funding: i64,
    pub max_leverage: u64,
    pub orderbook: [u8; 32],
}

fn u64_at(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}
fn u16_at(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(data[at..at + 2].try_into().unwrap())
}

pub fn find_symbol(data: &[u8], symbol: &[u8; 16]) -> Result<ListedMarket, ProgramError> {
    if data.len() < HEADER + ENTRY {
        return Err(fail(KevlarError::UnknownMarket));
    }
    let slots_used = u32::from_le_bytes(data[32..36].try_into().unwrap()) as usize;
    let want = symbol_len(symbol);
    if want == 0 {
        return Err(fail(KevlarError::BadSymbol));
    }
    for i in 0..slots_used.min(1024) {
        let at = HEADER + i * ENTRY;
        if at + ENTRY > data.len() {
            break;
        }
        let entry = &data[at..at + ENTRY];
        if entry[OFF_VARIANT] != 0 || entry[OFF_TOMB] != 0 {
            continue;
        }
        if !symbol_eq(&entry[..16], symbol, want) {
            continue;
        }
        let asset_id =
            u16_at(entry, OFF_ASSET_LO) as u32 | ((u16_at(entry, OFF_ASSET_HI) as u32) << 16);
        return Ok(ListedMarket {
            asset_id,
            mark_ticks: u64_at(entry, OFF_MARK_TICKS),
            mark_slot: u64_at(entry, OFF_MARK_SLOT),
            tick_size: u64_at(entry, OFF_TICK),
            base_lot_decimals: entry[OFF_DECIMALS] as i8,
            cum_funding: i64::from_le_bytes(entry[OFF_CUM..OFF_CUM + 8].try_into().unwrap()),
            max_leverage: u64_at(entry, OFF_MAX_LEV).max(1),
            orderbook: entry[OFF_MARKET..OFF_MARKET + 32].try_into().unwrap(),
        });
    }
    Err(fail(KevlarError::UnknownMarket))
}

pub fn read_mark(data: &[u8], asset_id: u32) -> Result<(u64, u64, i64), ProgramError> {
    if data.len() < HEADER + ENTRY {
        return Err(fail(KevlarError::UnknownMarket));
    }
    let slots_used = u32::from_le_bytes(data[32..36].try_into().unwrap()) as usize;
    for i in 0..slots_used.min(1024) {
        let at = HEADER + i * ENTRY;
        if at + ENTRY > data.len() {
            break;
        }
        let entry = &data[at..at + ENTRY];
        if entry[OFF_VARIANT] != 0 || entry[OFF_TOMB] != 0 {
            continue;
        }
        let id = u16_at(entry, OFF_ASSET_LO) as u32 | ((u16_at(entry, OFF_ASSET_HI) as u32) << 16);
        if id == asset_id {
            return Ok((
                u64_at(entry, OFF_MARK_TICKS),
                u64_at(entry, OFF_MARK_SLOT),
                i64::from_le_bytes(entry[OFF_CUM..OFF_CUM + 8].try_into().unwrap()),
            ));
        }
    }
    Err(fail(KevlarError::UnknownMarket))
}

/// Four leverage tiers for `asset_id`. Tier 0 is the smallest size and the
/// highest leverage. `upper_bound` is base lots.
pub fn leverage_tiers(data: &[u8], asset_id: u32) -> Result<[(u64, u64); 4], ProgramError> {
    let entry = entry_by_id(data, asset_id)?;
    let mut out = [(0u64, 1u64); 4];
    for i in 0..4 {
        let at = OFF_TIER0 + i * TIER_SIZE;
        out[i] = (u64_at(entry, at), u64_at(entry, at + 8).max(1));
    }
    Ok(out)
}

fn entry_by_id(data: &[u8], asset_id: u32) -> Result<&[u8], ProgramError> {
    if data.len() < HEADER + ENTRY {
        return Err(fail(KevlarError::UnknownMarket));
    }
    let slots_used = u32::from_le_bytes(data[32..36].try_into().unwrap()) as usize;
    for i in 0..slots_used.min(1024) {
        let at = HEADER + i * ENTRY;
        if at + ENTRY > data.len() {
            break;
        }
        let entry = &data[at..at + ENTRY];
        if entry[OFF_VARIANT] != 0 || entry[OFF_TOMB] != 0 {
            continue;
        }
        let id = u16_at(entry, OFF_ASSET_LO) as u32 | ((u16_at(entry, OFF_ASSET_HI) as u32) << 16);
        if id == asset_id {
            return Ok(entry);
        }
    }
    Err(fail(KevlarError::UnknownMarket))
}

fn symbol_len(symbol: &[u8; 16]) -> usize {
    symbol.iter().position(|b| *b == 0).unwrap_or(16)
}

fn symbol_eq(entry: &[u8], symbol: &[u8; 16], want: usize) -> bool {
    let end = entry.iter().position(|b| *b == 0).unwrap_or(16);
    end == want && entry[..want] == symbol[..want]
}
