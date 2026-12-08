use pinocchio::pubkey::Pubkey;
use pinocchio::pubkey::find_program_address;

use crate::ID;

pub fn config_pda() -> (Pubkey, u8) {
    find_program_address(&[b"config"], &ID)
}

pub fn trader_pda() -> (Pubkey, u8) {
    find_program_address(&[b"kevlar-trader"], &ID)
}

pub fn vault_pda() -> (Pubkey, u8) {
    find_program_address(&[b"tail-vault"], &ID)
}

pub fn vault_token_pda() -> (Pubkey, u8) {
    find_program_address(&[b"vault-token"], &ID)
}

pub fn lp_mint_pda() -> (Pubkey, u8) {
    find_program_address(&[b"lp-mint"], &ID)
}

pub fn market_pda(asset_id: u32) -> (Pubkey, u8) {
    find_program_address(&[b"market", &asset_id.to_le_bytes()], &ID)
}

pub fn vol_pda(asset_id: u32) -> (Pubkey, u8) {
    find_program_address(&[b"vol", &asset_id.to_le_bytes()], &ID)
}

pub fn gap_pda(asset_id: u32) -> (Pubkey, u8) {
    find_program_address(&[b"gap", &asset_id.to_le_bytes()], &ID)
}

pub fn position_pda(user: &Pubkey, market: &Pubkey, nonce: u64) -> (Pubkey, u8) {
    find_program_address(
        &[b"pos", user.as_ref(), market.as_ref(), &nonce.to_le_bytes()],
        &ID,
    )
}

pub fn pending_pda(user: &Pubkey, nonce: u64) -> (Pubkey, u8) {
    find_program_address(&[b"pending", user.as_ref(), &nonce.to_le_bytes()], &ID)
}

pub fn same(a: &Pubkey, b: &[u8; 32]) -> bool {
    a.as_ref() == b.as_ref()
}
