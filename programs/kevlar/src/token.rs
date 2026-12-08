use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Seed, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::rent::Rent;
use pinocchio::sysvars::Sysvar;
use pinocchio::{ProgramResult, msg};

use crate::error::{KevlarError, fail};

fn system_id() -> Pubkey {
    phoenix_bytes(&phoenix_rise::ix::constants::SYSTEM_PROGRAM_ID)
}

fn token_id() -> Pubkey {
    phoenix_bytes(&phoenix_rise::ix::constants::SPL_TOKEN_PROGRAM_ID)
}

fn phoenix_bytes(key: &solana_pubkey::Pubkey) -> [u8; 32] {
    key.to_bytes()
}

pub fn key_bytes(key: &Pubkey) -> [u8; 32] {
    let bytes: &[u8] = key.as_ref();
    bytes.try_into().unwrap()
}

pub fn create_pda<'a>(
    payer: &AccountInfo,
    account: &AccountInfo,
    space: usize,
    owner: &Pubkey,
    seeds: &[Seed<'a>],
) -> ProgramResult {
    if account.lamports() > 0 {
        return Err(fail(KevlarError::AlreadyInitialized));
    }
    let rent = Rent::get().map_err(|_| fail(KevlarError::InvalidAccount))?;
    let lamports = rent.minimum_balance(space);
    let mut data = [0u8; 52];
    data[4..12].copy_from_slice(&lamports.to_le_bytes());
    data[12..20].copy_from_slice(&(space as u64).to_le_bytes());
    data[20..52].copy_from_slice(owner.as_ref());
    let payer_key = payer.key();
    let account_key = account.key();
    let system = system_id();
    let metas = [
        AccountMeta::writable_signer(payer_key),
        AccountMeta::writable_signer(account_key),
    ];
    let ix = Instruction {
        program_id: &system,
        accounts: &metas,
        data: &data,
    };
    let signer = Signer::from(seeds);
    invoke_signed(&ix, &[payer, account], &[signer]).map_err(|err| {
        msg!("kevlar: create account failed");
        err
    })
}

pub fn init_mint(mint: &AccountInfo, decimals: u8, authority: &Pubkey) -> ProgramResult {
    let mut data = [0u8; 35];
    data[0] = 20;
    data[1] = decimals;
    data[2..34].copy_from_slice(authority.as_ref());
    data[34] = 0;
    let mint_key = mint.key();
    let program = token_id();
    let metas = [AccountMeta::writable(mint_key)];
    let ix = Instruction {
        program_id: &program,
        accounts: &metas,
        data: &data,
    };
    pinocchio::cpi::invoke(&ix, &[mint]).map_err(|_| fail(KevlarError::InvalidMint))
}

pub fn init_token_account(
    account: &AccountInfo,
    mint: &AccountInfo,
    owner: &Pubkey,
) -> ProgramResult {
    let mut data = [0u8; 33];
    data[0] = 18;
    data[1..33].copy_from_slice(owner.as_ref());
    let account_key = account.key();
    let mint_key = mint.key();
    let program = token_id();
    let metas = [
        AccountMeta::writable(account_key),
        AccountMeta::readonly(mint_key),
    ];
    let ix = Instruction {
        program_id: &program,
        accounts: &metas,
        data: &data,
    };
    pinocchio::cpi::invoke(&ix, &[account, mint]).map_err(|_| fail(KevlarError::InvalidAccount))
}

pub fn transfer(
    from: &AccountInfo,
    mint: &AccountInfo,
    to: &AccountInfo,
    authority: &AccountInfo,
    amount: u64,
    decimals: u8,
    seeds: Option<&[Seed<'_>]>,
) -> ProgramResult {
    let mut data = [0u8; 10];
    data[0] = 12;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    data[9] = decimals;
    let from_key = from.key();
    let mint_key = mint.key();
    let to_key = to.key();
    let auth_key = authority.key();
    let program = token_id();
    let metas = [
        AccountMeta::writable(from_key),
        AccountMeta::readonly(mint_key),
        AccountMeta::writable(to_key),
        AccountMeta::readonly_signer(auth_key),
    ];
    let ix = Instruction {
        program_id: &program,
        accounts: &metas,
        data: &data,
    };
    let infos = [from, mint, to, authority];
    if let Some(seeds) = seeds {
        let signer = Signer::from(seeds);
        invoke_signed(&ix, &infos, &[signer])
    } else {
        pinocchio::cpi::invoke(&ix, &infos)
    }
    .map_err(|_| fail(KevlarError::InsufficientLiquidity))
}

pub fn mint_to(
    mint: &AccountInfo,
    to: &AccountInfo,
    authority: &AccountInfo,
    amount: u64,
    seeds: &[Seed<'_>],
) -> ProgramResult {
    let mut data = [0u8; 9];
    data[0] = 7;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    let mint_key = mint.key();
    let to_key = to.key();
    let auth_key = authority.key();
    let program = token_id();
    let metas = [
        AccountMeta::writable(mint_key),
        AccountMeta::writable(to_key),
        AccountMeta::readonly_signer(auth_key),
    ];
    let ix = Instruction {
        program_id: &program,
        accounts: &metas,
        data: &data,
    };
    let signer = Signer::from(seeds);
    invoke_signed(&ix, &[mint, to, authority], &[signer]).map_err(|_| fail(KevlarError::InvalidMint))
}

pub fn burn(
    account: &AccountInfo,
    mint: &AccountInfo,
    owner: &AccountInfo,
    amount: u64,
) -> ProgramResult {
    let mut data = [0u8; 9];
    data[0] = 8;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    let account_key = account.key();
    let mint_key = mint.key();
    let owner_key = owner.key();
    let program = token_id();
    let metas = [
        AccountMeta::writable(account_key),
        AccountMeta::writable(mint_key),
        AccountMeta::readonly_signer(owner_key),
    ];
    let ix = Instruction {
        program_id: &program,
        accounts: &metas,
        data: &data,
    };
    pinocchio::cpi::invoke(&ix, &[account, mint, owner]).map_err(|_| fail(KevlarError::InvalidAccount))
}

pub fn token_mint(account: &AccountInfo) -> Result<[u8; 32], ProgramError> {
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    if data.len() < 64 {
        return Err(fail(KevlarError::InvalidAccount));
    }
    Ok(data[0..32].try_into().unwrap())
}

pub fn token_owner(account: &AccountInfo) -> Result<[u8; 32], ProgramError> {
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    if data.len() < 64 {
        return Err(fail(KevlarError::InvalidAccount));
    }
    Ok(data[32..64].try_into().unwrap())
}

pub fn token_amount(account: &AccountInfo) -> Result<u64, ProgramError> {
    let data = account
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidAccount))?;
    if data.len() < 72 {
        return Err(fail(KevlarError::InvalidAccount));
    }
    Ok(u64::from_le_bytes(data[64..72].try_into().unwrap()))
}

pub fn mint_decimals(mint: &AccountInfo) -> Result<u8, ProgramError> {
    let data = mint
        .try_borrow_data()
        .map_err(|_| fail(KevlarError::InvalidMint))?;
    if data.len() < 45 {
        return Err(fail(KevlarError::InvalidMint));
    }
    Ok(data[44])
}

pub fn system_program_matches(account: &AccountInfo) -> bool {
    key_bytes(account.key()) == phoenix_bytes(&phoenix_rise::ix::constants::SYSTEM_PROGRAM_ID)
}

pub fn token_program_matches(account: &AccountInfo) -> bool {
    key_bytes(account.key()) == phoenix_bytes(&phoenix_rise::ix::constants::SPL_TOKEN_PROGRAM_ID)
}
