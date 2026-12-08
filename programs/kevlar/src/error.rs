use pinocchio::program_error::ProgramError;

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KevlarError {
    InvalidInstruction     = 0,
    AlreadyInitialized     = 1,
    NotInitialized         = 2,
    InvalidAccount         = 3,
    InvalidMint            = 4,
    MarketExists           = 5,
    UnknownMarket          = 6,
    BucketNotAllowed       = 7,
    BadSymbol              = 8,
    ComplianceOwner        = 9,
    ComplianceAuthority    = 10,
    ComplianceCapability   = 11,
    ComplianceTrader       = 12,
    StaleMark              = 13,
    SessionClosed          = 14,
    CapMaxPosition         = 15,
    CapSingleMarket        = 16,
    CapBucket              = 17,
    CapGlobal              = 18,
    EmptyVault             = 19,
    InsufficientLiquidity  = 20,
    Math                   = 21,
    Slippage               = 22,
    PartialFill            = 23,
    FloorBreached          = 24,
    NotExpired             = 25,
    TailNotBreached        = 26,
    NotOwner               = 27,
    PositionClosed         = 28,
    RateLimited            = 29,
    LockedLiability        = 30,
    PendingExpired         = 31,
    PendingLive            = 32,
    ZeroAmount             = 33,
    BadTenor               = 34,
    BadSide                = 35,
    Overflow               = 36,
    Phoenix                = 37,
    MissingReturnData      = 38,
    Subaccount             = 39,
    GapNotEquity           = 40,
    BadNonce               = 41,
}

impl KevlarError {
    pub const fn name(self) -> &'static str {
        match self {
            Self::InvalidInstruction => "invalid instruction",
            Self::AlreadyInitialized => "already initialized",
            Self::NotInitialized => "not initialized",
            Self::InvalidAccount => "invalid account",
            Self::InvalidMint => "invalid mint",
            Self::MarketExists => "market exists",
            Self::UnknownMarket => "unknown market",
            Self::BucketNotAllowed => "bucket not allowed",
            Self::BadSymbol => "bad symbol",
            Self::ComplianceOwner => "compliance owner",
            Self::ComplianceAuthority => "compliance authority",
            Self::ComplianceCapability => "compliance capability",
            Self::ComplianceTrader => "compliance trader",
            Self::StaleMark => "stale mark",
            Self::SessionClosed => "session closed",
            Self::CapMaxPosition => "cap max position",
            Self::CapSingleMarket => "cap single market",
            Self::CapBucket => "cap bucket",
            Self::CapGlobal => "cap global",
            Self::EmptyVault => "empty vault",
            Self::InsufficientLiquidity => "insufficient liquidity",
            Self::Math => "math",
            Self::Slippage => "slippage",
            Self::PartialFill => "partial fill",
            Self::FloorBreached => "floor breached",
            Self::NotExpired => "not expired",
            Self::TailNotBreached => "tail not breached",
            Self::NotOwner => "not owner",
            Self::PositionClosed => "position closed",
            Self::RateLimited => "rate limited",
            Self::LockedLiability => "locked liability",
            Self::PendingExpired => "pending expired",
            Self::PendingLive => "pending live",
            Self::ZeroAmount => "zero amount",
            Self::BadTenor => "bad tenor",
            Self::BadSide => "bad side",
            Self::Overflow => "overflow",
            Self::Phoenix => "phoenix cpi",
            Self::MissingReturnData => "missing return data",
            Self::Subaccount => "subaccount",
            Self::GapNotEquity => "gap not equity",
            Self::BadNonce => "bad nonce",
        }
    }
}

impl From<KevlarError> for ProgramError {
    fn from(err: KevlarError) -> Self {
        ProgramError::Custom(err as u32)
    }
}

pub fn fail(err: KevlarError) -> ProgramError {
    pinocchio::msg!(err.name());
    err.into()
}
