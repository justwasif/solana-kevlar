//! Shared LiteSVM harness. Phoenix programs are the real mainnet BPF builds.
//! The product program is the cargo-build-sbf artifact; nothing here is mocked.

pub mod export;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use borsh::to_vec;
use kevlar::market_view::ListedMarket;
use kevlar::params::{
    AmountArgs, CloseArgs, InitMarketArgs, InitializeArgs, OpenArgs, PendingArgs,
};
use kevlar::state::{self, Market, Position, Vault};
use phoenix_rise::accounts::perp_asset_map::PerpAssetMap;
use phoenix_rise::ix::admin::{MarketConfig, MarketFees};
use phoenix_rise::ix::constants::{
    self, SPL_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID, get_global_vault_address, get_trader_address,
};
use phoenix_rise::ix::flight::{
    FLIGHT_PROGRAM_ID, get_flight_builder_state_address, get_flight_global_state_address,
};
use phoenix_rise::ix::HAWKEYE_PROGRAM_ID;
use phoenix_rise::ix::create_ata::create_associated_token_account_idempotent_ix;
use phoenix_rise::ix::ember_deposit::{EmberDepositParams, create_ember_deposit_ix};
use phoenix_rise_litesvm_test::{
    MakerLiquidity, SdkLocalnetContext, SdkLocalnetProgram, find_sdk_localnet_program_paths,
    parse_pubkey,
};
use solana_clock::Clock;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

static WORLD_LOCK: Mutex<()> = Mutex::new(());

pub const SESSION_UNIX: i64 = 1_704_726_000;
pub const FRIDAY_CLOSE_UNIX: i64 = 1_705_096_800;
pub const MONDAY_REOPEN_UNIX: i64 = 1_705_330_800;
pub const SATURDAY_UNIX: i64 = 1_705_158_000;

const SYMBOLS: &[&str] = &["SOL", "BTC", "NVDA", "TSLA", "EURUSD", "GBPUSD"];

pub struct Mkt {
    pub symbol: String,
    pub asset_id: u32,
    pub market: Pubkey,
    pub vol: Pubkey,
    pub gap: Pubkey,
    pub child: Pubkey,
    pub orderbook: Pubkey,
    pub spline: Pubkey,
    pub tick: u64,
}

pub struct World {
    _guard: MutexGuard<'static, ()>,
    pub ctx: SdkLocalnetContext,
    pub program: Pubkey,
    pub user: Pubkey,
    pub user_trader: Pubkey,
    pub user_usdc: Pubkey,
    pub user_lp: Pubkey,
    pub cranker: Pubkey,
    pub bounty: Pubkey,
    pub config: Pubkey,
    pub vault: Pubkey,
    pub vault_token: Pubkey,
    pub lp_mint: Pubkey,
    pub trader: Pubkey,
    pub parent: Pubkey,
    pub usdc: Pubkey,
    pub phoenix: Pubkey,
    pub hawkeye: Pubkey,
    pub log: Pubkey,
    pub global: Pubkey,
    pub map: Pubkey,
    pub global_vault: Pubkey,
    pub withdraw_queue: Pubkey,
    pub flight: Pubkey,
    pub builder_authority: Pubkey,
    pub builder_trader: Pubkey,
    pub flight_global: Pubkey,
    pub flight_builder: Pubkey,
    pub system: Pubkey,
    pub token_program: Pubkey,
    pub gti: Vec<Pubkey>,
    pub atb: Vec<Pubkey>,
    pub markets: HashMap<String, Mkt>,
    pub nonce: u64,
    pub slot: u64,
    pub unix: i64,
}

/// Phoenix exchange, master trader, and funded user. No Kevlar instructions.
pub fn boot() -> World {
    let guard = WORLD_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    // set_var / remove_var are unsafe on the host toolchain that compiles these tests.
    // CI=true disables mainnet BPF loading inside phoenix-rise-litesvm-test.
    unsafe {
        std::env::remove_var("CI");
        std::env::set_var("PHOENIX_MAINNET_BPF_PROGRAMS", "1");
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
    let cache = std::env::var("PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR")
        .unwrap_or_else(|_| format!("{home}/src/phoenix-bpf-cache"));
    unsafe {
        std::env::set_var("PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR", &cache);
    }

    let paths = find_sdk_localnet_program_paths().expect("mainnet bpf paths");
    let so = kevlar_so();
    let program = Pubkey::new_from_array(kevlar::ID);
    let mut ctx = SdkLocalnetContext::builder(paths)
        .market(
            MarketConfig::builder()
                .symbol("NVDA")
                .base_lot_decimals(2)
                .tick_size_in_quote_lots_per_base_lot(10)
                .build()
                .unwrap(),
        )
        .market(
            MarketConfig::builder()
                .symbol("TSLA")
                .base_lot_decimals(2)
                .tick_size_in_quote_lots_per_base_lot(10)
                .build()
                .unwrap(),
        )
        .market(
            MarketConfig::builder()
                .symbol("EURUSD")
                .base_lot_decimals(2)
                .tick_size_in_quote_lots_per_base_lot(10)
                .build()
                .unwrap(),
        )
        .market(
            MarketConfig::builder()
                .symbol("GBPUSD")
                .base_lot_decimals(2)
                .tick_size_in_quote_lots_per_base_lot(10)
                .build()
                .unwrap(),
        )
        .extra_program(SdkLocalnetProgram::new(program, &so))
        .build()
        .expect("exchange");

    let zero = MarketFees {
        taker_fee_micro: 0,
        maker_fee_micro: 0,
    };
    for symbol in SYMBOLS {
        ctx.set_market_fees(symbol, zero).expect("zero fees");
        let size = if *symbol == "BTC" { 0.2 } else { 20.0 };
        ctx.maker()
            .place_levels_with(
                symbol,
                MakerLiquidity::default()
                    .base_size(size)
                    .spread_bps(20)
                    .levels(2),
            )
            .unwrap_or_else(|err| panic!("maker {symbol}: {err}"));
    }
    ctx.setup_flight_builder("taker1", 100, 0);

    let slot = 20u64;
    let unix = SESSION_UNIX;
    set_clock(&mut ctx, slot, unix);
    for symbol in SYMBOLS {
        let px = ctx.market(symbol).initial_mark_price_atoms as f64 / 1000.0;
        ctx.set_mark_price(symbol, px).expect("refresh mark");
    }

    let map = parse_pubkey(&ctx.fixture.addresses.perp_asset_map).unwrap();
    assert_layout(&ctx, &map);

    let (trader, _) = Pubkey::find_program_address(&[b"kevlar-trader"], &program);
    ctx.add_pda_trader(trader, 0).expect("parent trader");

    let user = ctx.actor_pubkey("taker0");
    let cranker = ctx.actor_pubkey("taker1");
    let usdc = ctx.phoenix_collateral_mint();
    let user_usdc = parse_pubkey(&ctx.actor("taker0").phoenix_token_account).unwrap();
    let bounty = parse_pubkey(&ctx.actor("taker1").phoenix_token_account).unwrap();
    let (config, _) = Pubkey::find_program_address(&[b"config"], &program);
    let (vault, _) = Pubkey::find_program_address(&[b"tail-vault"], &program);
    let (vault_token, _) = Pubkey::find_program_address(&[b"vault-token"], &program);
    let (lp_mint, _) = Pubkey::find_program_address(&[b"lp-mint"], &program);
    let parent = get_trader_address(&trader, 0, 0);
    let phoenix = *constants::PHOENIX_PROGRAM_ID;
    let log = *constants::PHOENIX_LOG_AUTHORITY;
    let global = *constants::PHOENIX_GLOBAL_CONFIGURATION;
    let global_vault = get_global_vault_address(&usdc).unwrap();
    let withdraw_queue = parse_pubkey(&ctx.fixture.addresses.withdraw_queue).unwrap();
    let gti = ctx
        .fixture
        .addresses
        .global_trader_index
        .iter()
        .map(|s| parse_pubkey(s).unwrap())
        .collect::<Vec<_>>();
    let atb = ctx
        .fixture
        .addresses
        .active_trader_buffer
        .iter()
        .map(|s| parse_pubkey(s).unwrap())
        .collect::<Vec<_>>();
    let builder_authority = cranker;
    let builder_trader = ctx.actor_trader("taker1");
    let flight_global = get_flight_global_state_address().unwrap();
    let flight_builder = get_flight_builder_state_address(&builder_authority).unwrap();
    let user_lp = constants::get_associated_token_address(&user, &lp_mint).unwrap();

    let mut w = World {
        _guard: guard,
        ctx,
        program,
        user,
        user_trader: get_trader_address(&user, 0, 0),
        user_usdc,
        user_lp,
        cranker,
        bounty,
        config,
        vault,
        vault_token,
        lp_mint,
        trader,
        parent,
        usdc,
        phoenix,
        hawkeye: HAWKEYE_PROGRAM_ID,
        log,
        global,
        map,
        global_vault,
        withdraw_queue,
        flight: FLIGHT_PROGRAM_ID,
        builder_authority,
        builder_trader,
        flight_global,
        flight_builder,
        system: SYSTEM_PROGRAM_ID,
        token_program: SPL_TOKEN_PROGRAM_ID,
        gti,
        atb,
        markets: HashMap::new(),
        nonce: 1,
        slot,
        unix,
    };

    for (i, symbol) in SYMBOLS.iter().enumerate() {
        let sub = (i as u8) + 1;
        let listed = w.listed(symbol);
        let asset = listed.asset_id.to_le_bytes();
        let (market, _) = Pubkey::find_program_address(&[b"market", &asset], &program);
        let (vol, _) = Pubkey::find_program_address(&[b"vol", &asset], &program);
        let (gap, _) = Pubkey::find_program_address(&[b"gap", &asset], &program);
        let child = get_trader_address(&trader, 0, sub);
        let orderbook = Pubkey::new_from_array(listed.orderbook);
        let spline = Pubkey::new_from_array(listed_spline(&w, symbol));
        w.markets.insert(
            (*symbol).to_string(),
            Mkt {
                symbol: (*symbol).to_string(),
                asset_id: listed.asset_id,
                market,
                vol,
                gap,
                child,
                orderbook,
                spline,
                tick: listed.tick_size,
            },
        );
    }

    w
}

pub fn world(max_position: u64, vault_deposit: u64) -> World {
    world_with(max_position, vault_deposit, 1_000)
}

pub fn world_with(max_position: u64, vault_deposit: u64, crank_bounty: u64) -> World {
    let mut w = boot();
    let user = w.user;
    let user_usdc = w.user_usdc;
    let lp_mint = w.lp_mint;
    w.grant_upgrade_authority();
    let mut args = w.init_args(max_position);
    args.crank_bounty = crank_bounty;
    w.send(w.ix_initialize_args(args), "payer", "initialize");
    w.send(
        vec![
            create_associated_token_account_idempotent_ix(w.ctx.signer_pubkey("payer"), user, lp_mint)
                .unwrap()
                .into(),
        ],
        "payer",
        "lp-ata",
    );
    w.mint_collateral(user_usdc, vault_deposit + 5_000_000_000);
    let symbols: Vec<String> = SYMBOLS.iter().map(|s| (*s).to_string()).collect();
    for symbol in &symbols {
        let sym = symbol16(symbol);
        let ix = {
            let m = w.markets.get(symbol).unwrap();
            w.ix_init_market(m, &sym)
        };
        w.send(ix, "payer", &format!("init-{symbol}"));
    }
    w.send(w.ix_deposit(vault_deposit), "taker-0", "vault-deposit");
    w
}

fn listed_spline(w: &World, symbol: &str) -> [u8; 32] {
    parse_pubkey(&w.ctx.market(symbol).spline)
        .unwrap()
        .to_bytes()
}

fn assert_layout(ctx: &SdkLocalnetContext, map: &Pubkey) {
    let data = ctx.account_data(map);
    let view = PerpAssetMap::try_from_account_bytes(&data).expect("typed map");
    for symbol in ["SOL", "BTC", "NVDA"] {
        let entry = view
            .find_by_symbol(symbol)
            .unwrap()
            .unwrap_or_else(|| panic!("missing {symbol}"));
        let raw = kevlar::market_view::find_symbol(&data, &symbol16(symbol)).unwrap();
        let meta = entry.metadata;
        let ticks = meta.oracle_price().mark_price.price.ticks.as_inner();
        let slot = meta.oracle_price().mark_price.price.slot;
        let tick = meta.static_market_params().tick_size.as_inner();
        let asset = meta.static_market_params().asset_id();
        let book = meta.static_market_params().market_account;
        let cum = meta.funding_accumulator().cumulative_funding_rate.as_inner();
        let lev = meta.risk_params().leverage_tiers[0].max_leverage.as_inner().max(1);
        assert_eq!(raw.mark_ticks, ticks, "{symbol} mark ticks");
        assert_eq!(raw.mark_slot, slot, "{symbol} mark slot");
        assert_eq!(raw.tick_size, tick, "{symbol} tick");
        assert_eq!(raw.asset_id, asset, "{symbol} asset");
        assert_eq!(raw.orderbook, book, "{symbol} book");
        assert_eq!(raw.cum_funding, cum, "{symbol} funding");
        assert_eq!(raw.max_leverage, lev, "{symbol} leverage");
        assert_eq!(raw.base_lot_decimals, meta.static_market_params().base_lot_decimals);
        assert_ne!(raw.mark_slot, 0, "{symbol} mark slot is live");
    }
}

impl World {
    pub fn mkt(&self, symbol: &str) -> &Mkt {
        self.markets.get(symbol).unwrap_or_else(|| panic!("no {symbol}"))
    }

    pub fn listed(&self, symbol: &str) -> ListedMarket {
        let data = self.ctx.account_data(&self.map);
        kevlar::market_view::find_symbol(&data, &symbol16(symbol)).unwrap()
    }

    pub fn qpl(&self, symbol: &str) -> u64 {
        let listed = self.listed(symbol);
        listed.mark_ticks * listed.tick_size
    }

    pub fn vault_state(&self) -> Vault {
        Vault::unpack(&self.ctx.account_data(&self.vault)).unwrap()
    }

    pub fn market_state(&self, symbol: &str) -> Market {
        Market::unpack(&self.ctx.account_data(&self.mkt(symbol).market)).unwrap()
    }

    pub fn position_state(&self, position: &Pubkey) -> Position {
        Position::unpack(&self.ctx.account_data(position)).unwrap()
    }

    pub fn token(&self, account: &Pubkey) -> u64 {
        self.ctx.token_amount(account)
    }

    pub fn set_unix(&mut self, unix: i64) {
        self.unix = unix;
        set_clock(&mut self.ctx, self.slot, unix);
    }

    pub fn set_slot(&mut self, slot: u64) {
        self.slot = slot;
        set_clock(&mut self.ctx, slot, self.unix);
    }

    pub fn move_price(&mut self, symbol: &str, usd: f64) {
        self.ctx.set_mark_price(symbol, usd).expect("move price");
    }

    pub fn price_usd(&self, symbol: &str) -> f64 {
        self.ctx.market(symbol).initial_mark_price_atoms as f64 / 1000.0
    }

    pub fn send(&mut self, ixs: Vec<Instruction>, payer: &str, label: &str) {
        self.ctx.send_instructions(ixs, payer, label);
    }

    pub fn expect(&mut self, ixs: Vec<Instruction>, payer: &str, needle: &str) {
        let err = self
            .ctx
            .try_send_instructions_with_metadata(ixs, payer)
            .expect_err("transaction should fail");
        let logs = err.meta.logs.join("\n");
        assert!(
            logs.contains(needle),
            "expected `{needle}` in logs:\n{logs}\nerr: {:?}",
            err.err
        );
    }

    /// The Phoenix collateral mint's authority is Ember, not the payer.
    /// Mint fake USDC (payer is that mint's authority) and swap it 1:1 through
    /// Ember into the trader's canonical token account.
    pub fn mint_collateral(&mut self, token_account: Pubkey, amount: u64) {
        let actor = self.ctx.actor("taker0");
        let fake = self.ctx.fake_usdc_mint();
        let fake_ata = parse_pubkey(&actor.fake_usdc_token_account).unwrap();
        let mut data = vec![7u8];
        data.extend_from_slice(&amount.to_le_bytes());
        let mint_ix = Instruction {
            program_id: self.token_program,
            accounts: vec![
                AccountMeta::new(fake, false),
                AccountMeta::new(fake_ata, false),
                AccountMeta::new_readonly(self.ctx.signer_pubkey("payer"), true),
            ],
            data,
        };
        self.send(vec![mint_ix], "payer", "mint-fake-usdc");
        let ember = create_ember_deposit_ix(
            EmberDepositParams::builder()
                .trader(self.user)
                .usdc_mint(fake)
                .canonical_mint(self.usdc)
                .trader_usdc_account(fake_ata)
                .trader_phoenix_account(token_account)
                .amount(amount)
                .build()
                .unwrap(),
        )
        .unwrap();
        self.send(vec![ember.into()], "payer", "ember-deposit");
    }

    fn counts(&self) -> (u8, u8) {
        (self.gti.len() as u8, self.atb.len() as u8)
    }

    fn budget(ix: Instruction) -> Vec<Instruction> {
        vec![
            ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
            ix,
        ]
    }

    pub fn builder_fee(&self) -> u64 {
        let account = self
            .ctx
            .svm
            .get_account(&self.flight_builder)
            .expect("flight builder");
        u64::from_le_bytes(account.data[80..88].try_into().unwrap())
    }

    pub fn set_builder_fee(&mut self, fee_bps: u64) {
        let mut account = self
            .ctx
            .svm
            .get_account(&self.flight_builder)
            .expect("flight builder");
        account.data[80..88].copy_from_slice(&fee_bps.to_le_bytes());
        self.ctx.svm.set_account(self.flight_builder, account).unwrap();
    }

    pub fn grant_upgrade_authority(&mut self) {
        let loader = Pubkey::new_from_array([
            2, 168, 246, 145, 78, 136, 161, 176, 226, 16, 21, 62, 247, 99, 174, 43, 0, 194, 185,
            61, 22, 193, 36, 210, 192, 83, 122, 16, 4, 128, 0, 0,
        ]);
        let (pda, _) = Pubkey::find_program_address(&[self.program.as_ref()], &loader);
        let mut account = self
            .ctx
            .svm
            .get_account(&pda)
            .expect("upgradeable program data");
        if account.data.len() < 45 {
            account.data.resize(45, 0);
        }
        account.data[12] = 1;
        let payer = self.ctx.signer_pubkey("payer");
        account.data[13..45].copy_from_slice(payer.as_ref());
        self.ctx.svm.set_account(pda, account).unwrap();
    }

    fn program_data(&self) -> Pubkey {
        let loader = Pubkey::new_from_array([
            2, 168, 246, 145, 78, 136, 161, 176, 226, 16, 21, 62, 247, 99, 174, 43, 0, 194, 185,
            61, 22, 193, 36, 210, 192, 83, 122, 16, 4, 128, 0, 0,
        ]);
        Pubkey::find_program_address(&[self.program.as_ref()], &loader).0
    }

    pub fn init_args(&self, max_position: u64) -> InitializeArgs {
        InitializeArgs {
            launch_sigma_crypto: 800_000_000_000,
            launch_sigma_equity: 500_000_000_000,
            launch_sigma_fx: 400_000_000_000,
            lambda_crypto: 8_000_000_000_000,
            lambda_equity: 3_000_000_000_000,
            lambda_fx: 2_000_000_000_000,
            mu_crypto: 45_000_000,
            mu_equity: 35_000_000,
            mu_fx: 20_000_000,
            weekend_gap_per_1k: 1_200_000,
            max_position_notional: max_position,
            staleness_secs: 60,
            crank_bounty: 1_000,
            max_slippage_bps: 100,
            max_builder_fee_bps: 100,
        }
    }

    pub fn ix_initialize(&self, max_position: u64) -> Vec<Instruction> {
        self.ix_initialize_args(self.init_args(max_position))
    }

    pub fn ix_initialize_args(&self, args: InitializeArgs) -> Vec<Instruction> {
        let ix = Instruction {
            program_id: self.program,
            accounts: vec![
                rws(self.ctx.signer_pubkey("payer")),
                rw(self.config),
                rw(self.vault),
                rw(self.vault_token),
                rw(self.lp_mint),
                ro(self.usdc),
                ro(self.system),
                ro(self.token_program),
                rw(self.trader),
                ro(self.program),
                ro(self.program_data()),
                ro(self.map),
                ro(self.builder_authority),
            ],
            data: tagged(0, &args),
        };
        Self::budget(ix)
    }

    pub fn ix_init_market(&self, m: &Mkt, symbol: &[u8; 16]) -> Vec<Instruction> {
        let (gti_n, atb_n) = self.counts();
        let args = InitMarketArgs {
            symbol: *symbol,
            gti_count: gti_n,
            atb_count: atb_n,
        };
        let mut accounts = vec![
            rws(self.ctx.signer_pubkey("payer")),
            rw(self.config),
            rw(m.market),
            rw(m.vol),
            rw(m.gap),
            ro(self.system),
            ro(self.phoenix),
            rw(self.log),
            rw(self.global),
            rw(self.trader),
            rw(self.parent),
            rw(m.child),
            rw(self.map),
        ];
        for key in &self.gti {
            accounts.push(rw(*key));
        }
        let ix = Instruction {
            program_id: self.program,
            accounts,
            data: tagged(1, &args),
        };
        Self::budget(ix)
    }

    pub fn ix_deposit(&self, amount: u64) -> Vec<Instruction> {
        self.ix_amount(2, amount)
    }

    pub fn ix_withdraw(&self, amount: u64) -> Vec<Instruction> {
        self.ix_amount(3, amount)
    }

    fn ix_amount(&self, tag: u8, amount: u64) -> Vec<Instruction> {
        let ix = Instruction {
            program_id: self.program,
            accounts: vec![
                rws(self.user),
                ro(self.config),
                rw(self.vault),
                rw(self.vault_token),
                rw(self.user_usdc),
                rw(self.lp_mint),
                rw(self.user_lp),
                ro(self.usdc),
                ro(self.token_program),
                ro(self.trader),
            ],
            data: tagged(tag, &AmountArgs { amount }),
        };
        Self::budget(ix)
    }

    pub fn ix_hourly(&self, symbol: &str) -> Vec<Instruction> {
        let m = self.mkt(symbol);
        let ix = Instruction {
            program_id: self.program,
            accounts: vec![
                rws(self.ctx.signer_pubkey("payer")),
                ro(self.config),
                ro(m.market),
                rw(m.vol),
                ro(self.map),
            ],
            data: vec![4],
        };
        Self::budget(ix)
    }

    pub fn ix_gap(&self, symbol: &str) -> Vec<Instruction> {
        let m = self.mkt(symbol);
        let ix = Instruction {
            program_id: self.program,
            accounts: vec![
                rws(self.ctx.signer_pubkey("payer")),
                ro(self.config),
                ro(m.market),
                rw(m.gap),
                ro(self.map),
            ],
            data: vec![5],
        };
        Self::budget(ix)
    }

    pub fn open_args(&mut self, lots: u64, side: u8) -> OpenArgs {
        let nonce = self.nonce;
        self.nonce += 1;
        let (gti_n, atb_n) = self.counts();
        OpenArgs {
            base_lots: lots,
            floor_bps: 1_000,
            tenor: 0,
            side,
            slippage_bps: 100,
            nonce,
            client_order_id_hi: 0,
            client_order_id_lo: nonce,
            gti_count: gti_n,
            atb_count: atb_n,
        }
    }

    pub fn ix_open(&self, symbol: &str, args: &OpenArgs) -> Vec<Instruction> {
        let m = self.mkt(symbol);
        let position = position_pda(&self.program, &self.user, &m.market, args.nonce);
        let mut accounts = vec![
            rws(self.user),
            ro(self.user_trader),
            ro(self.config),
            rw(m.market),
            ro(m.vol),
            ro(m.gap),
            rw(self.vault),
            rw(self.vault_token),
            rw(self.user_usdc),
            ro(self.usdc),
            rw(position),
            ro(self.system),
            ro(self.token_program),
            ro(self.phoenix),
            ro(self.hawkeye),
            rw(self.log),
            rw(self.global),
            rw(self.trader),
            rw(m.child),
            rw(self.map),
            rw(m.orderbook),
            rw(m.spline),
            rw(self.global_vault),
            ro(self.flight),
            ro(self.builder_authority),
            rw(self.builder_trader),
            ro(self.flight_global),
            ro(self.flight_builder),
        ];
        self.push_tails(&mut accounts);
        Self::budget(Instruction {
            program_id: self.program,
            accounts,
            data: tagged(6, args),
        })
    }

    pub fn open(&mut self, symbol: &str, lots: u64, side: u8) -> (Pubkey, u64) {
        let args = self.open_args(lots, side);
        let position = position_pda(&self.program, &self.user, &self.mkt(symbol).market, args.nonce);
        let nonce = args.nonce;
        let ix = self.ix_open(symbol, &args);
        self.send(ix, "taker-0", "open");
        (position, nonce)
    }

    pub fn ix_stage(&self, symbol: &str, args: &OpenArgs) -> Vec<Instruction> {
        let m = self.mkt(symbol);
        let pending = pending_pda(&self.program, &self.user, args.nonce);
        let ix = Instruction {
            program_id: self.program,
            accounts: vec![
                rws(self.user),
                ro(self.user_trader),
                ro(self.config),
                rw(m.market),
                ro(m.vol),
                ro(m.gap),
                rw(self.vault),
                rw(self.vault_token),
                rw(self.user_usdc),
                ro(self.usdc),
                rw(pending),
                ro(self.system),
                ro(self.token_program),
                ro(self.map),
            ],
            data: tagged(10, args),
        };
        Self::budget(ix)
    }

    pub fn ix_execute(&self, symbol: &str, nonce: u64, payer: Pubkey) -> Vec<Instruction> {
        let m = self.mkt(symbol);
        let (gti_n, atb_n) = self.counts();
        let args = PendingArgs {
            nonce,
            gti_count: gti_n,
            atb_count: atb_n,
        };
        let pending = pending_pda(&self.program, &self.user, nonce);
        let position = position_pda(&self.program, &self.user, &m.market, nonce);
        let mut accounts = vec![
            rws(payer),
            ro(self.config),
            rw(m.market),
            rw(self.vault),
            rw(self.vault_token),
            rw(pending),
            rw(position),
            rw(self.user_usdc),
            ro(self.token_program),
            ro(self.usdc),
            ro(self.phoenix),
            ro(self.hawkeye),
            rw(self.log),
            rw(self.global),
            rw(self.trader),
            rw(m.child),
            rw(self.map),
            rw(m.orderbook),
            rw(m.spline),
            rw(self.global_vault),
            ro(self.flight),
            ro(self.builder_authority),
            rw(self.builder_trader),
            ro(self.flight_global),
            ro(self.flight_builder),
            ro(self.system),
        ];
        self.push_tails(&mut accounts);
        Self::budget(Instruction {
            program_id: self.program,
            accounts,
            data: tagged(11, &args),
        })
    }

    pub fn ix_refund(&self, symbol: &str, nonce: u64) -> Vec<Instruction> {
        let m = self.mkt(symbol);
        let (gti_n, atb_n) = self.counts();
        let args = PendingArgs {
            nonce,
            gti_count: gti_n,
            atb_count: atb_n,
        };
        let pending = pending_pda(&self.program, &self.user, nonce);
        let ix = Instruction {
            program_id: self.program,
            accounts: vec![
                rws(self.cranker),
                rw(pending),
                rw(self.vault),
                rw(self.vault_token),
                rw(self.user_usdc),
                ro(self.usdc),
                ro(self.config),
                rw(m.market),
                ro(self.token_program),
                ro(self.trader),
            ],
            data: tagged(12, &args),
        };
        Self::budget(ix)
    }

    pub fn ix_close(&self, symbol: &str, nonce: u64, tag: u8, signer: Pubkey) -> Vec<Instruction> {
        let m = self.mkt(symbol);
        let (gti_n, atb_n) = self.counts();
        let args = CloseArgs {
            slippage_bps: 100,
            client_order_id_hi: 1,
            client_order_id_lo: nonce,
            gti_count: gti_n,
            atb_count: atb_n,
        };
        let position = position_pda(&self.program, &self.user, &m.market, nonce);
        let mut accounts = vec![
            rws(signer),
            ro(self.config),
            rw(m.market),
            rw(self.vault),
            rw(self.vault_token),
            rw(position),
            rw(self.user_usdc),
            rw(self.bounty),
            ro(self.usdc),
            ro(self.token_program),
            ro(self.phoenix),
            ro(self.hawkeye),
            rw(self.log),
            rw(self.global),
            rw(self.trader),
            rw(m.child),
            rw(self.map),
            rw(m.orderbook),
            rw(m.spline),
            rw(self.global_vault),
            rw(self.withdraw_queue),
            ro(self.flight),
            ro(self.builder_authority),
            rw(self.builder_trader),
            ro(self.flight_global),
            ro(self.flight_builder),
        ];
        self.push_tails(&mut accounts);
        Self::budget(Instruction {
            program_id: self.program,
            accounts,
            data: tagged(tag, &args),
        })
    }

    pub fn close_early(&mut self, symbol: &str, nonce: u64) {
        let ix = self.ix_close(symbol, nonce, 7, self.user);
        self.send(ix, "taker-0", "close-early");
    }

    pub fn settle(&mut self, symbol: &str, nonce: u64) {
        let ix = self.ix_close(symbol, nonce, 8, self.cranker);
        self.send(ix, "taker-1", "settle");
    }

    pub fn tail(&mut self, symbol: &str, nonce: u64) {
        let ix = self.ix_close(symbol, nonce, 9, self.cranker);
        self.send(ix, "taker-1", "tail");
    }

    pub fn position_of(&self, symbol: &str, nonce: u64) -> Pubkey {
        position_pda(&self.program, &self.user, &self.mkt(symbol).market, nonce)
    }

    fn worst_qpl(&self, symbol: &str) -> u64 {
        let qpl = self.qpl(symbol).max(1);
        qpl * 10_100 / 10_000
    }

    pub fn lots_at_most(&self, symbol: &str, limit: u64) -> u64 {
        let qpl = self.worst_qpl(symbol);
        let lots = limit / qpl;
        assert!(lots > 0, "{symbol} qpl {qpl} does not fit under {limit}");
        lots
    }

    pub fn lots_exceeding(&self, symbol: &str, limit: u64) -> u64 {
        let qpl = self.worst_qpl(symbol);
        limit / qpl + 1
    }

    pub fn poke_funding(&mut self, symbol: &str, delta: i64) -> i64 {
        let mut account = self.ctx.svm.get_account(&self.map).unwrap();
        let next = add_funding(&mut account.data, symbol, delta);
        self.ctx.svm.set_account(self.map, account).unwrap();
        next
    }

    pub fn vol_header(&self, symbol: &str) -> (u16, u16, i64, u64) {
        let data = self.ctx.account_data(&self.mkt(symbol).vol);
        state::vol_unpack_header(&data).unwrap()
    }

    fn push_tails(&self, accounts: &mut Vec<AccountMeta>) {
        for key in &self.gti {
            accounts.push(rw(*key));
        }
        for key in &self.atb {
            accounts.push(rw(*key));
        }
    }
}

pub fn symbol16(symbol: &str) -> [u8; 16] {
    let mut out = [0u8; 16];
    out[..symbol.len()].copy_from_slice(symbol.as_bytes());
    out
}

fn position_pda(program: &Pubkey, user: &Pubkey, market: &Pubkey, nonce: u64) -> Pubkey {
    Pubkey::find_program_address(
        &[b"pos", user.as_ref(), market.as_ref(), &nonce.to_le_bytes()],
        program,
    )
    .0
}

fn pending_pda(program: &Pubkey, user: &Pubkey, nonce: u64) -> Pubkey {
    Pubkey::find_program_address(&[b"pending", user.as_ref(), &nonce.to_le_bytes()], program).0
}

fn tagged<T: borsh::BorshSerialize>(tag: u8, args: &T) -> Vec<u8> {
    let mut data = vec![tag];
    data.extend(to_vec(args).unwrap());
    data
}

fn ro(key: Pubkey) -> AccountMeta {
    AccountMeta::new_readonly(key, false)
}
fn rw(key: Pubkey) -> AccountMeta {
    AccountMeta::new(key, false)
}
fn rws(key: Pubkey) -> AccountMeta {
    AccountMeta::new(key, true)
}

fn set_clock(ctx: &mut SdkLocalnetContext, slot: u64, unix: i64) {
    let mut clock = ctx.svm.get_sysvar::<Clock>();
    clock.slot = slot;
    clock.unix_timestamp = unix;
    ctx.svm.set_sysvar(&clock);
}

fn add_funding(data: &mut [u8], symbol: &str, delta: i64) -> i64 {
    const HEADER: usize = 48;
    const ENTRY: usize = 1584;
    const OFF_CUM: usize = 1328;
    let slots = u32::from_le_bytes(data[32..36].try_into().unwrap()) as usize;
    let bytes = symbol.as_bytes();
    for i in 0..slots {
        let at = HEADER + i * ENTRY;
        if data.len() < at + ENTRY {
            break;
        }
        if data[at..at + bytes.len()] == *bytes && data[at + bytes.len()] == 0 {
            let cum_at = at + OFF_CUM;
            let cur = i64::from_le_bytes(data[cum_at..cum_at + 8].try_into().unwrap());
            let next = cur + delta;
            data[cum_at..cum_at + 8].copy_from_slice(&next.to_le_bytes());
            return next;
        }
    }
    panic!("funding slot for {symbol}");
}

fn kevlar_so() -> PathBuf {
    if let Ok(path) = std::env::var("KEVLAR_SO") {
        return PathBuf::from(path);
    }
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    for rel in [
        "target/deploy/kevlar.so",
        "../../target/deploy/kevlar.so",
        "../../target/sbpf-solana-solana/release/kevlar.so",
    ] {
        let path = root.join(rel);
        if path.exists() {
            return path;
        }
    }
    panic!("missing kevlar.so; run cargo-build-sbf for programs/kevlar");
}
