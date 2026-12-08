pub mod error;
pub mod ix;
pub mod market_view;
pub mod params;
pub mod pda;
pub mod phoenix;
pub mod state;
pub mod token;

use pinocchio::account_info::AccountInfo;
use pinocchio::entrypoint;
use pinocchio::pubkey::Pubkey;
use pinocchio::ProgramResult;

pinocchio_pubkey::declare_id!("y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu");

entrypoint!(process_instruction);

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    if program_id != &ID {
        return Err(error::fail(error::KevlarError::InvalidAccount));
    }
    ix::process(accounts, data)
}
