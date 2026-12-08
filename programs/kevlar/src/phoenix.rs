use phoenix_rise::accounts::trader::{REQUIRED_TRADER_CAPABILITIES, TraderHeader};
use phoenix_rise::ix::constants::{
    get_spline_collection_address, get_trader_address, PHOENIX_PROGRAM_ID,
};
use phoenix_rise::ix::HAWKEYE_PROGRAM_ID;
use phoenix_rise::ix::cpi::phoenix::{
    PhoenixDeposit, PhoenixDepositArgs, PhoenixWithdraw, PhoenixWithdrawArgs, PlaceMarketOrderArgs,
    RegisterTrader, RegisterTraderArgs, SyncParentToChild, SyncParentToChildArgs,
};
use phoenix_rise::ix::cpi::CpiScratch;
use phoenix_rise::ix::flight::{
    FLIGHT_PROGRAM_ID, create_proxy_instruction_ix, get_flight_builder_state_address,
    get_flight_global_state_address,
};
use phoenix_rise::ix::market_order::{MarketOrderParams, create_place_market_order_ix};
use phoenix_rise::ix::return_data::decode_matching_engine_cpi_response;
use phoenix_rise::ix::types::{OrderFlags, SelfTradeBehavior, Side};
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::get_return_data;
use pinocchio::instruction::{Seed, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, msg};
use solana_pubkey::Pubkey as SolPubkey;

use crate::error::{KevlarError, fail};
use crate::token::key_bytes;

pub const MAX_CPI_ACCOUNTS: usize = 16;

pub fn sol(key: &Pubkey) -> SolPubkey {
    SolPubkey::new_from_array(key_bytes(key))
}

pub fn pin(key: &SolPubkey) -> Pubkey {
    key.to_bytes()
}

pub fn child_trader(authority: &Pubkey, subaccount: u8) -> [u8; 32] {
    get_trader_address(&sol(authority), 0, subaccount).to_bytes()
}

pub fn parent_trader(authority: &Pubkey) -> [u8; 32] {
    child_trader(authority, 0)
}

pub fn spline_of(orderbook: &[u8; 32]) -> Result<[u8; 32], ProgramError> {
    get_spline_collection_address(&SolPubkey::new_from_array(*orderbook))
        .map(|key| key.to_bytes())
        .map_err(|_| fail(KevlarError::Phoenix))
}

pub struct TraderSeeds {
    bump: [u8; 1],
}

impl TraderSeeds {
    pub fn new(bump: u8) -> Self {
        Self { bump: [bump] }
    }

    pub fn with<R>(&self, f: impl FnOnce(&[Signer<'_, '_>]) -> R) -> R {
        let seeds = [
            Seed::from(b"kevlar-trader".as_ref()),
            Seed::from(self.bump.as_ref()),
        ];
        let signer = Signer::from(&seeds);
        f(&[signer])
    }
}

pub fn check_compliance(
    signer: &AccountInfo,
    trader: &AccountInfo,
) -> Result<(), ProgramError> {
    let expected = get_trader_address(&sol(signer.key()), 0, 0);
    if trader.key().as_ref() != expected.as_ref() {
        return Err(fail(KevlarError::ComplianceTrader));
    }
    if trader.owner().as_ref() != PHOENIX_PROGRAM_ID.as_ref() {
        return Err(fail(KevlarError::ComplianceOwner));
    }
    let data = trader
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    let header = TraderHeader::try_read_from_account_bytes(&data)
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    if header.authority() != &key_bytes(signer.key()) {
        return Err(fail(KevlarError::ComplianceAuthority));
    }
    if header.capability_flags().bits() & REQUIRED_TRADER_CAPABILITIES
        != REQUIRED_TRADER_CAPABILITIES
    {
        return Err(fail(KevlarError::ComplianceCapability));
    }
    Ok(())
}

pub fn register_child(
    phoenix: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    payer: &AccountInfo,
    trader_pda: &AccountInfo,
    child: &AccountInfo,
    system: &AccountInfo,
    subaccount: u8,
    bump: u8,
) -> ProgramResult {
    let register = RegisterTrader {
        phoenix_program: phoenix,
        log_authority,
        global_config,
        payer,
        trader: trader_pda,
        trader_account: child,
        system_program: system,
    };
    let mut scratch = CpiScratch::<7, { RegisterTrader::DATA_LEN }>::new(phoenix);
    TraderSeeds::new(bump).with(|signers| {
        register.invoke_signed(
            RegisterTraderArgs::new(1, 0, subaccount),
            signers,
            &mut scratch,
        )
    })
}

pub fn sync_child(
    phoenix: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    trader_pda: &AccountInfo,
    parent: &AccountInfo,
    child: &AccountInfo,
    gti: &[AccountInfo],
    bump: u8,
) -> ProgramResult {
    let sync = SyncParentToChild {
        phoenix_program: phoenix,
        log_authority,
        global_config,
        trader_wallet: trader_pda,
        parent_trader_account: parent,
        child_trader_account: child,
        global_trader_index: gti,
    };
    let mut scratch = CpiScratch::<{ MAX_CPI_ACCOUNTS }, { SyncParentToChild::DATA_LEN }>::new(phoenix);
    TraderSeeds::new(bump).with(|signers| sync.invoke_signed(SyncParentToChildArgs, signers, &mut scratch))
}

pub fn deposit(
    phoenix: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    trader_pda: &AccountInfo,
    token_account: &AccountInfo,
    child: &AccountInfo,
    global_vault: &AccountInfo,
    token_program: &AccountInfo,
    gti: &[AccountInfo],
    atb: &[AccountInfo],
    amount: u64,
    bump: u8,
) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    let ix = PhoenixDeposit {
        phoenix_program: phoenix,
        log_authority,
        global_config,
        trader: trader_pda,
        trader_token_account: token_account,
        trader_account: child,
        global_vault,
        token_program,
        global_trader_index: gti,
        active_trader_buffer: atb,
        permission_account: None,
    };
    let mut scratch =
        CpiScratch::<{ MAX_CPI_ACCOUNTS }, { PhoenixDeposit::DATA_LEN }>::new(phoenix);
    TraderSeeds::new(bump)
        .with(|signers| ix.invoke_signed(PhoenixDepositArgs { amount }, signers, &mut scratch))
        .map_err(|err| {
            msg!("kevlar: phoenix deposit failed");
            err
        })
}

pub fn withdraw(
    phoenix: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    trader_pda: &AccountInfo,
    child: &AccountInfo,
    perp_asset_map: &AccountInfo,
    global_vault: &AccountInfo,
    token_account: &AccountInfo,
    token_program: &AccountInfo,
    gti: &[AccountInfo],
    atb: &[AccountInfo],
    withdraw_queue: &AccountInfo,
    amount: u64,
    bump: u8,
) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    let ix = PhoenixWithdraw {
        phoenix_program: phoenix,
        log_authority,
        global_config,
        trader: trader_pda,
        trader_account: child,
        perp_asset_map,
        global_vault,
        trader_token_account: token_account,
        token_program,
        global_trader_index: gti,
        active_trader_buffer: atb,
        withdraw_queue,
    };
    let mut scratch =
        CpiScratch::<{ MAX_CPI_ACCOUNTS }, { PhoenixWithdraw::DATA_LEN }>::new(phoenix);
    TraderSeeds::new(bump)
        .with(|signers| ix.invoke_signed(PhoenixWithdrawArgs { amount }, signers, &mut scratch))
        .map_err(|err| {
            msg!("kevlar: phoenix withdraw failed");
            err
        })
}

pub fn view_margin(
    hawkeye: &AccountInfo,
    phoenix: &AccountInfo,
    global_config: &AccountInfo,
    gti: &[AccountInfo],
    atb: &[AccountInfo],
    perp_asset_map: &AccountInfo,
    child: &AccountInfo,
) -> Result<phoenix_rise::ix::hawkeye::ViewMarginReturn, ProgramError> {
    if hawkeye.key().as_ref() != HAWKEYE_PROGRAM_ID.as_ref() {
        msg!("kevlar: hawkeye program");
        return Err(fail(KevlarError::Phoenix));
    }
    let view = phoenix_rise::ix::cpi::hawkeye::ViewMargin {
        hawkeye_program: hawkeye,
        phoenix_program: phoenix,
        global_config,
        global_trader_index: gti,
        active_trader_buffer: atb,
        perp_asset_map,
        trader: child,
    };
    let mut scratch = CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { phoenix_rise::ix::cpi::hawkeye::ViewMargin::DATA_LEN },
    >::new(hawkeye);
    view.invoke_and_decode(&mut scratch).map_err(|err| {
        msg!("kevlar: hawkeye margin failed");
        err
    })
}

pub struct Fill {
    pub base_lots: u64,
    pub quote_lots: u64,
    pub qpl: u64,
}

pub fn flight_ioc(
    available: &[&AccountInfo],
    phoenix: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    trader_pda: &AccountInfo,
    child: &AccountInfo,
    perp_asset_map: &AccountInfo,
    orderbook: &AccountInfo,
    spline: &AccountInfo,
    gti: &[AccountInfo],
    atb: &[AccountInfo],
    flight_program: &AccountInfo,
    builder_authority: &AccountInfo,
    builder_trader: &AccountInfo,
    flight_global: &AccountInfo,
    flight_builder: &AccountInfo,
    side: Side,
    base_lots: u64,
    limit_ticks: u64,
    client_order_id: u128,
    bump: u8,
    expected_builder: &[u8; 32],
    fee_bps: u16,
) -> Result<Fill, ProgramError> {
    if flight_program.key().as_ref() != FLIGHT_PROGRAM_ID.as_ref() {
        return Err(fail(KevlarError::Phoenix));
    }
    if builder_authority.key().as_ref() != expected_builder.as_ref() {
        msg!("kevlar: builder");
        return Err(fail(KevlarError::InvalidAccount));
    }
    let global = get_flight_global_state_address().map_err(|_| fail(KevlarError::Phoenix))?;
    let builder_state = get_flight_builder_state_address(&sol(builder_authority.key()))
        .map_err(|_| fail(KevlarError::Phoenix))?;
    if flight_global.key().as_ref() != global.as_ref()
        || flight_builder.key().as_ref() != builder_state.as_ref()
    {
        return Err(fail(KevlarError::InvalidAccount));
    }
    // Flight's fee override is a later collateral transfer that clears the
    // matching-engine return data. Cap the registered fee instead.
    if builder_fee_bps(flight_builder)? > u64::from(fee_bps) {
        msg!("kevlar: builder fee");
        return Err(fail(KevlarError::InvalidAccount));
    }

    let builder = MarketOrderParams::builder()
        .trader(sol(trader_pda.key()))
        .trader_account(sol(child.key()))
        .perp_asset_map(sol(perp_asset_map.key()))
        .orderbook(sol(orderbook.key()))
        .spline_collection(sol(spline.key()))
        .global_trader_index(gti.iter().map(|a| sol(a.key())).collect())
        .active_trader_buffer(atb.iter().map(|a| sol(a.key())).collect())
        .side(side)
        .price_in_ticks(limit_ticks)
        .num_base_lots(base_lots)
        .min_base_lots_to_fill(base_lots)
        .min_quote_lots_to_fill(0)
        .self_trade_behavior(SelfTradeBehavior::CancelProvide)
        .client_order_id(client_order_id)
        .order_flags(OrderFlags::None)
        .cancel_existing(false);
    let _ = log_authority;
    let _ = global_config;
    let _ = phoenix;
    let params = builder.build().map_err(|_| fail(KevlarError::Phoenix))?;
    let inner = create_place_market_order_ix(params).map_err(|_| fail(KevlarError::Phoenix))?;
    let flight_ix = phoenix_rise::ix::flight::ProxyInstructionParams::builder()
        .builder_authority(sol(builder_authority.key()))
        .builder_trader_account(sol(builder_trader.key()))
        .trader_wallet(sol(trader_pda.key()))
        .inner_instruction(inner)
        .build()
        .and_then(create_proxy_instruction_ix)
        .map_err(|_| fail(KevlarError::Phoenix))?;

    TraderSeeds::new(bump)
        .with(|signers| invoke_flight(&flight_ix, flight_program, available, signers))?;
    decode_fill()
}

fn invoke_flight(
    ix: &phoenix_rise::ix::types::Instruction,
    program: &AccountInfo,
    available: &[&AccountInfo],
    signers: &[Signer],
) -> ProgramResult {
    let mut infos: std::vec::Vec<&AccountInfo> = std::vec::Vec::with_capacity(ix.accounts.len());
    for meta in &ix.accounts {
        let Some(account) = available
            .iter()
            .copied()
            .find(|account| account.key().as_ref() == meta.pubkey.as_ref())
        else {
            msg!("kevlar: flight account missing");
            return Err(fail(KevlarError::InvalidAccount));
        };
        infos.push(account);
    }
    let metas: std::vec::Vec<_> = ix
        .accounts
        .iter()
        .zip(infos.iter())
        .map(|(meta, account)| {
            let key = account.key();
            if meta.is_writable && meta.is_signer {
                pinocchio::instruction::AccountMeta::writable_signer(key)
            } else if meta.is_writable {
                pinocchio::instruction::AccountMeta::writable(key)
            } else if meta.is_signer {
                pinocchio::instruction::AccountMeta::readonly_signer(key)
            } else {
                pinocchio::instruction::AccountMeta::readonly(key)
            }
        })
        .collect();
    let instruction = pinocchio::instruction::Instruction {
        program_id: program.key(),
        accounts: &metas,
        data: &ix.data,
    };
    pinocchio::cpi::slice_invoke_signed(&instruction, &infos, signers).map_err(|err| {
        msg!("kevlar: flight order failed");
        err
    })
}

/// Flight builder state: 8-byte discriminant, then fee_bps at byte 80.
fn builder_fee_bps(account: &AccountInfo) -> Result<u64, ProgramError> {
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    if data.len() < 88 {
        msg!("kevlar: builder fee");
        return Err(fail(KevlarError::InvalidAccount));
    }
    let mut buf = [0u8; 8];
    buf.copy_from_slice(&data[80..88]);
    Ok(u64::from_le_bytes(buf))
}

fn decode_fill() -> Result<Fill, ProgramError> {
    let Some(ret) = get_return_data() else {
        return Err(fail(KevlarError::MissingReturnData));
    };
    let phoenix_id = PHOENIX_PROGRAM_ID.to_bytes();
    let flight_id = FLIGHT_PROGRAM_ID.to_bytes();
    if ret.program_id() != &phoenix_id && ret.program_id() != &flight_id {
        msg!("kevlar: fill return program");
        return Err(fail(KevlarError::MissingReturnData));
    }
    let response = decode_matching_engine_cpi_response(ret.as_slice())
        .map_err(|_| fail(KevlarError::MissingReturnData))?;
    let base = response
        .num_base_lots_in
        .max(response.num_base_lots_out);
    let quote = response
        .num_quote_lots_in
        .max(response.num_quote_lots_out);
    if base == 0 {
        return Err(fail(KevlarError::PartialFill));
    }
    Ok(Fill {
        base_lots: base,
        quote_lots: quote,
        qpl: quote / base,
    })
}

pub fn side_of(side: u8) -> Result<Side, ProgramError> {
    match side {
        0 => Ok(Side::Bid),
        1 => Ok(Side::Ask),
        _ => Err(fail(KevlarError::BadSide)),
    }
}

pub fn close_side(side: u8) -> Result<Side, ProgramError> {
    match side {
        0 => Ok(Side::Ask),
        1 => Ok(Side::Bid),
        _ => Err(fail(KevlarError::BadSide)),
    }
}

pub fn limit_ticks(mark_ticks: u64, slippage_bps: u16, bid: bool) -> Result<u64, ProgramError> {
    if slippage_bps == 0 || slippage_bps > 10_000 {
        return Err(fail(KevlarError::Slippage));
    }
    let slip = slippage_bps as u128;
    let mark = mark_ticks as u128;
    let ticks = if bid {
        mark * (10_000 + slip) / 10_000
    } else {
        mark * (10_000 - slip.min(9_999)) / 10_000
    };
    u64::try_from(ticks).map_err(|_| fail(KevlarError::Overflow))
}

// Silence unused import if invoke_signed's meta slice is rebuilt above.
#[allow(dead_code)]
fn _use_place_args(args: PlaceMarketOrderArgs) -> PlaceMarketOrderArgs {
    args
}
