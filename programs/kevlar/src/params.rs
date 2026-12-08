use borsh::{BorshDeserialize, BorshSerialize};

#[derive(BorshDeserialize, BorshSerialize, Clone, Copy)]
pub struct InitializeArgs {
    pub launch_sigma_crypto: i64,
    pub launch_sigma_equity: i64,
    pub launch_sigma_fx: i64,
    pub lambda_crypto: i64,
    pub lambda_equity: i64,
    pub lambda_fx: i64,
    pub mu_crypto: i64,
    pub mu_equity: i64,
    pub mu_fx: i64,
    pub weekend_gap_per_1k: i64,
    pub max_position_notional: u64,
    pub staleness_secs: u32,
    pub crank_bounty: u64,
    pub max_slippage_bps: u16,
    pub max_builder_fee_bps: u16,
}

#[derive(BorshDeserialize, BorshSerialize, Clone, Copy)]
pub struct InitMarketArgs {
    pub symbol: [u8; 16],
    pub gti_count: u8,
    pub atb_count: u8,
}

#[derive(BorshDeserialize, BorshSerialize, Clone, Copy)]
pub struct AmountArgs {
    pub amount: u64,
}

#[derive(BorshDeserialize, BorshSerialize, Clone, Copy)]
pub struct OpenArgs {
    pub base_lots: u64,
    pub floor_bps: u32,
    pub tenor: u8,
    pub side: u8,
    pub slippage_bps: u16,
    pub nonce: u64,
    pub client_order_id_hi: u64,
    pub client_order_id_lo: u64,
    pub gti_count: u8,
    pub atb_count: u8,
}

impl OpenArgs {
    pub fn client_order_id(&self) -> u128 {
        ((self.client_order_id_hi as u128) << 64) | self.client_order_id_lo as u128
    }
}

#[derive(BorshDeserialize, BorshSerialize, Clone, Copy)]
pub struct CloseArgs {
    pub slippage_bps: u16,
    pub client_order_id_hi: u64,
    pub client_order_id_lo: u64,
    pub gti_count: u8,
    pub atb_count: u8,
}

impl CloseArgs {
    pub fn client_order_id(&self) -> u128 {
        ((self.client_order_id_hi as u128) << 64) | self.client_order_id_lo as u128
    }
}

#[derive(BorshDeserialize, BorshSerialize, Clone, Copy)]
pub struct PendingArgs {
    pub nonce: u64,
    pub gti_count: u8,
    pub atb_count: u8,
}

pub fn parse<T: BorshDeserialize>(data: &[u8]) -> Result<T, super::error::KevlarError> {
    T::try_from_slice(data).map_err(|_| super::error::KevlarError::InvalidInstruction)
}
