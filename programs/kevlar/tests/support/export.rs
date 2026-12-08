//! Dump the LiteSVM exchange as solana-test-validator account files.
//!
//! The master trader is registered with `add_pda_trader`, which signs as the
//! fixture payer using the local exchange root. That is the same onboarding
//! the LiteSVM suite uses. The dumped bytes are loaded with `--account`.
//! Phoenix authority keys are not required at validator runtime.

use std::fs;
use std::path::PathBuf;

use base64::Engine;
use phoenix_rise::ix::HAWKEYE_PROGRAM_ID;
use phoenix_rise::ix::flight::FLIGHT_PROGRAM_ID;
use phoenix_rise::ix::twap::FLICKER_PROGRAM_ID;
use phoenix_rise_litesvm_test::{SerializedInstruction, sdk_localnet_seed_bytes};
use serde_json::{json, Value};
use solana_account::ReadableAccount;
use solana_clock::Clock;
use solana_keypair::Keypair;
use solana_signer::Signer;

use super::boot;

const LOADERS: &[&str] = &[
    "BPFLoaderUpgradeab1e11111111111111111111111",
    "BPFLoader2111111111111111111111111111111111",
    "BPFLoader1111111111111111111111111111111111",
    "NativeLoader1111111111111111111111111111111",
];

pub fn export_fork() {
    let mut w = boot();
    // $500k of Phoenix collateral so the e2e user can fund the vault and trade.
    w.mint_collateral(w.user_usdc, 500_000_000_000);

    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let dir = root.join("fixtures/cache/fork");
    let accounts = dir.join("accounts");
    let keys = dir.join("keys");
    fs::create_dir_all(&accounts).unwrap();
    fs::create_dir_all(&keys).unwrap();
    for entry in fs::read_dir(&accounts).unwrap() {
        let entry = entry.unwrap();
        if entry.path().extension().and_then(|e| e.to_str()) == Some("json") {
            fs::remove_file(entry.path()).unwrap();
        }
    }

    let clock: Clock = w.ctx.svm.get_sysvar();
    let mut n = 0usize;
    let mut bytes = 0usize;
    for (key, account) in &w.ctx.svm.accounts_db().inner {
        if skip(key, account) {
            continue;
        }
        let pubkey = key.to_string();
        let owner = account.owner().to_string();
        let data = account.data();
        bytes += data.len();
        let body = json!({
            "pubkey": pubkey,
            "account": {
                "lamports": account.lamports(),
                "data": [base64::engine::general_purpose::STANDARD.encode(data), "base64"],
                "owner": owner,
                "executable": false,
                "rentEpoch": account.rent_epoch(),
                "space": data.len(),
            }
        });
        fs::write(
            accounts.join(format!("{pubkey}.json")),
            serde_json::to_vec(&body).unwrap(),
        )
        .unwrap();
        n += 1;
    }

    let base = w.ctx.fixture.keypair_base_seed.clone();
    let mut key_entries = Vec::new();
    let mut seeds: Vec<String> = w.ctx.fixture.signers.iter().map(|s| s.seed.clone()).collect();
    if !seeds.iter().any(|s| s == "pda-trader-funder") {
        seeds.push("pda-trader-funder".into());
    }
    for seed in seeds {
        let kp = Keypair::new_from_array(sdk_localnet_seed_bytes(&base, &seed));
        let file = format!("keys/{seed}.json");
        let raw: Vec<u8> = kp.to_bytes().into();
        fs::write(keys.join(format!("{seed}.json")), serde_json::to_vec(&raw).unwrap()).unwrap();
        key_entries.push(json!({
            "seed": seed,
            "pubkey": kp.pubkey().to_string(),
            "file": file,
        }));
    }

    let mut markets = serde_json::Map::new();
    for (symbol, m) in &w.markets {
        markets.insert(
            symbol.clone(),
            json!({
                "assetId": m.asset_id,
                "orderbook": m.orderbook.to_string(),
                "spline": m.spline.to_string(),
                "tickSize": m.tick.to_string(),
                "baseLotDecimals": w.listed(symbol).base_lot_decimals,
            }),
        );
    }

    let oracle = template(&w, "oracleSetPrices", "updateOraclePrices", false);
    let mut splines = serde_json::Map::new();
    let mut cancels = serde_json::Map::new();
    for symbol in ["SOL", "NVDA", "BTC", "ETH", "TSLA", "EURUSD", "GBPUSD"] {
        if let Some(ix) = find_named(&w, &format!("update{symbol}SplinePrice")) {
            splines.insert(symbol.to_string(), ix_json(&w, ix, false));
        }
        if let Some(ix) = find_named(&w, &format!("cancel{symbol}MakerLevels")) {
            cancels.insert(symbol.to_string(), ix_json(&w, ix, true));
        }
    }

    let manifest = json!({
        "unixTimestamp": clock.unix_timestamp,
        "slot": clock.slot,
        "accountCount": n,
        "accountBytes": bytes,
        "notes": [
            "Accounts are the LiteSVM exchange after add_pda_trader and an Ember mint into the test user. Kevlar itself is not initialized.",
            "Phoenix programs are the cached mainnet BPF files, loaded with --bpf-program. Cloning the upgradeable mainnet program accounts would replace those ids and drop the fixture.",
            "The mainnet PerpAssetMap 2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC is a different address and is cloned read-only beside this fixture.",
            "Global config and log authority reuse the mainnet addresses, but the bytes are the local exchange. They are not cloned from mainnet.",
            "Capability flags on the Kevlar master trader and the test user were written by the fixture authority during export. The validator does not have Phoenix root keys.",
        ],
        "programs": {
            "kevlar": { "id": w.program.to_string(), "file": "kevlar.so" },
            "eternal": { "id": w.phoenix.to_string(), "file": "phoenix_eternal-mainnet.so" },
            "ember": { "id": w.ctx.fixture.programs.ember.clone(), "file": "phoenix_ember_program-mainnet.so" },
            "hawkeye": { "id": HAWKEYE_PROGRAM_ID.to_string(), "file": "phoenix_hawkeye-mainnet.so" },
            "flight": { "id": FLIGHT_PROGRAM_ID.to_string(), "file": "phoenix_flight-mainnet.so" },
            "flicker": { "id": FLICKER_PROGRAM_ID.to_string(), "file": "phoenix_flicker-mainnet.so" },
        },
        "wiring": {
            "usdcMint": w.usdc.to_string(),
            "phoenix": w.phoenix.to_string(),
            "hawkeye": w.hawkeye.to_string(),
            "log": w.log.to_string(),
            "global": w.global.to_string(),
            "map": w.map.to_string(),
            "globalVault": w.global_vault.to_string(),
            "withdrawQueue": w.withdraw_queue.to_string(),
            "flight": w.flight.to_string(),
            "builderAuthority": w.builder_authority.to_string(),
            "builderTrader": w.builder_trader.to_string(),
            "flightGlobal": w.flight_global.to_string(),
            "flightBuilder": w.flight_builder.to_string(),
            "gti": w.gti.iter().map(|k| k.to_string()).collect::<Vec<_>>(),
            "atb": w.atb.iter().map(|k| k.to_string()).collect::<Vec<_>>(),
            "payer": w.ctx.signer_pubkey("payer").to_string(),
            "user": w.user.to_string(),
            "userTrader": w.user_trader.to_string(),
            "userUsdc": w.user_usdc.to_string(),
            "cranker": w.cranker.to_string(),
            "bounty": w.bounty.to_string(),
            "trader": w.trader.to_string(),
            "parent": w.parent.to_string(),
        },
        "keys": key_entries,
        "markets": markets,
        "oracle": oracle,
        "splines": splines,
        "cancels": cancels,
        "mainnetPerpAssetMap": "2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC",
    });
    fs::write(dir.join("manifest.json"), serde_json::to_vec_pretty(&manifest).unwrap()).unwrap();
    eprintln!("exported {n} accounts ({bytes} bytes) to {}", dir.display());
}

fn skip(key: &impl std::fmt::Display, account: &impl ReadableAccount) -> bool {
    if account.executable() || account.lamports() == 0 {
        return true;
    }
    let pubkey = key.to_string();
    if pubkey.starts_with("Sysvar") || pubkey.starts_with("Feature") {
        return true;
    }
    let owner = account.owner().to_string();
    owner.starts_with("Sysvar") || owner.starts_with("Feature") || LOADERS.contains(&owner.as_str())
}

fn template(w: &super::World, tx: &str, name: &str, keep_data: bool) -> Value {
    let ix = find_in(w, tx, name).unwrap_or_else(|| panic!("missing {tx}:{name}"));
    ix_json(w, ix, keep_data)
}

fn find_named<'a>(w: &'a super::World, name: &str) -> Option<&'a SerializedInstruction> {
    w.ctx
        .fixture
        .setup_transactions
        .iter()
        .chain(w.ctx.fixture.action_templates.iter())
        .flat_map(|tx| tx.instructions.iter())
        .find(|ix| ix.name == name)
}

fn find_in<'a>(w: &'a super::World, tx: &str, name: &str) -> Option<&'a SerializedInstruction> {
    w.ctx
        .fixture
        .setup_transactions
        .iter()
        .chain(w.ctx.fixture.action_templates.iter())
        .find(|t| t.name == tx)
        .and_then(|t| t.instructions.iter().find(|ix| ix.name == name))
}

fn ix_json(w: &super::World, ix: &SerializedInstruction, keep_data: bool) -> Value {
    let parent_seeds = w
        .ctx
        .fixture
        .setup_transactions
        .iter()
        .chain(w.ctx.fixture.action_templates.iter())
        .find(|tx| tx.instructions.iter().any(|i| i.name == ix.name))
        .map(|tx| tx.signer_seeds.clone())
        .unwrap_or_default();
    let accounts: Vec<Value> = ix
        .accounts
        .iter()
        .map(|a| {
            json!({
                "pubkey": a.pubkey,
                "isSigner": a.is_signer,
                "isWritable": a.is_writable,
            })
        })
        .collect();
    let mut v = json!({
        "name": ix.name,
        "programId": ix.program_id,
        "accounts": accounts,
        "signerSeeds": parent_seeds,
    });
    if keep_data {
        v["dataBase64"] = json!(ix.data_base64);
    }
    v
}
