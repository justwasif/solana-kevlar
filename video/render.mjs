// Renders the silent demo cut and the vertical short from the raw recordings.
//
//   node video/record.mjs main && node video/record.mjs short && node video/record.mjs explorer
//   node video/render.mjs            # both videos
//   node video/render.mjs demo|short # one of them
//
// Inputs: video/raw/{main,short,explorer}.mp4 and their .marks.json (gitignored).
// Title cards and caption bars are HTML, screenshotted by headless Chrome into video/build/ (gitignored),
// then composed with ffmpeg (-threads 2, one process at a time). Scene times and captions follow
// docs/SCRIPT.md. Every number in a caption that comes from the app is read from the marks file.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(here, "../app/package.json"));
const { chromium } = require("@playwright/test");
const CHROME = process.env.CHROME_BIN ?? "/etc/profiles/per-user/juswasif/bin/google-chrome-stable";
const RAW = resolve(here, "raw");
const BUILD = resolve(here, "build");
const FPS = 25;
const WHAT = process.argv[2] ?? "all";

const load = (name) => JSON.parse(readFileSync(resolve(RAW, `${name}.marks.json`), "utf8"));
const main = load("main");
const short = load("short");
const explorer = load("explorer");
const at = (rec, name) => {
  const m = rec.marks.find((x) => x.name === name);
  if (!m) throw new Error(`mark ${name} missing`);
  return m;
};
const T = (rec, name) => at(rec, name).t;

// ---- numbers from the recording ----
const W = main.info.wick; // the hook wick, read off the Wick replay page
const [wOpen, wLow, wClose] = W.prices.split("/").map((s) => s.trim());
const wNet = /net \$(-?[\d,.]+)/.exec(W.kevlar)?.[1] ?? "?";
const wPrem = /premium \$([\d,.]+)/.exec(W.kevlar)?.[1] ?? "?";
const wStopPnl = /PnL \$(-?[\d,.]+)/.exec(W.stop)?.[1] ?? "?";
const wDay = W.chip.split("·")[0].trim(); // 2026-12-05T08:00
const wDraw = W.chip.split("·")[1].trim();
const wSym = main.info.wickApi.symbol;
const minus = (s) => s.replace(/^-/, "−");

// ---- shared look ----
const CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; background: transparent; }
  body { font-family: "Adwaita Sans", "Liberation Sans", sans-serif; color: #f3efe4; }
  .mono { font-family: "Adwaita Mono", "DejaVu Sans Mono", monospace; }
  .brass { color: #d7a441; } .good { color: #8fbf7a; } .bad { color: #e07a62; } .muted { color: #b3aa98; }
  .card { position: absolute; inset: 0; background: radial-gradient(1200px 700px at 30% 20%, #221f18 0%, #12110e 70%); }
  .kicker { font-size: 26px; letter-spacing: 0.22em; text-transform: uppercase; color: #d7a441; font-weight: 600; }
`;

function captionHtml({ w, h, kicker, text, label, vertical }) {
  if (vertical) {
    return `<style>${CSS}
      .bar { position: absolute; left: 0; top: 0; width: ${w}px; height: 300px; padding: 46px 60px 0; background: #12110e; border-bottom: 2px solid #3a3428; }
      .k { font-size: 30px; letter-spacing: 0.18em; text-transform: uppercase; color: #d7a441; font-weight: 700; }
      .t { margin-top: 18px; font-size: 52px; line-height: 1.18; font-weight: 700; }
      .lbl { position: absolute; right: 40px; top: 40px; font-size: 26px; padding: 6px 16px; border: 2px solid #d7a441; border-radius: 999px; color: #d7a441; }
    </style><div class="bar"><div class="k">${kicker ?? ""}</div><div class="t">${text}</div>${label ? `<div class="lbl">${label}</div>` : ""}</div>`;
  }
  return `<style>${CSS}
    .bar { position: absolute; left: 0; top: 948px; width: ${w}px; height: 132px; background: #12110e; border-top: 2px solid #3a3428; padding: 18px 144px 0; }
    .k { font-size: 22px; letter-spacing: 0.2em; text-transform: uppercase; color: #d7a441; font-weight: 700; }
    .t { margin-top: 8px; font-size: 40px; line-height: 1.2; font-weight: 600; white-space: nowrap; }
    .lbl { position: absolute; right: 144px; top: 18px; font-size: 22px; padding: 4px 14px; border: 2px solid #d7a441; border-radius: 999px; color: #d7a441; font-weight: 600; }
  </style><div class="bar"><div class="k">${kicker ?? ""}</div><div class="t">${text}</div>${label ? `<div class="lbl">${label}</div>` : ""}</div>`;
}

const CARDS = {
  title: `<div class="card" style="display:flex;flex-direction:column;justify-content:center;padding:0 200px">
    <div class="kicker">Solana · Phoenix perps</div>
    <div style="font-family:Fraunces,serif;font-size:190px;letter-spacing:0.06em;margin-top:20px">KEVLAR</div>
    <div style="font-size:64px;font-weight:600;margin-top:10px">The stop-loss that can't be wicked out.</div>
    <div class="muted" style="font-size:36px;margin-top:34px">Capped-loss perps on Phoenix · TailVault LPs · on-chain pricing</div>
  </div>`,
  how1: `<div class="card" style="padding:110px 200px">
    <div class="kicker">How it works</div>
    <div style="font-size:120px;font-weight:700;margin-top:24px">Max loss = <span class="brass">F + P</span></div>
    <div style="font-size:46px;line-height:1.7;margin-top:46px">
      <div>① A real Phoenix perp, <b>1:1 linear exposure</b></div>
      <div>② Pick a floor <b class="brass">F</b>, pay a premium <b class="brass">P</b></div>
      <div>③ A wick inside a <b>35% move</b> can't close you</div>
    </div>
    <div class="muted" style="font-size:32px;margin-top:40px;line-height:1.5">Plus a refundable funding reserve. Under the hood: perp + put spread<br>from K1 = S·(1−F) to K2 = S·(1−0.35); shorts mirror it with a call spread.</div>
  </div>`,
  how2: `<div class="card" style="padding:100px 200px">
    <div class="kicker">Who takes the tail</div>
    <div style="font-size:84px;font-weight:700;margin-top:20px">The TailVault</div>
    <div style="display:flex;gap:80px;margin-top:60px;align-items:flex-start">
      <div style="width:470px;flex:none;font-size:30px" class="mono">
        <div style="height:130px;background:#3d5a33;border-radius:14px 14px 0 0;padding:20px 24px">entry → −F<div style="font-size:24px;margin-top:8px">trader's loss, at most F</div></div>
        <div style="height:250px;background:#6b4f1d;padding:20px 24px">−F → −35%<div style="font-size:24px;margin-top:8px">the vault pays this band</div></div>
        <div style="height:100px;background:#6a2f24;border-radius:0 0 14px 14px;padding:20px 24px">+5% gap buffer<div style="font-size:24px;margin-top:8px">locked for gap-through</div></div>
      </div>
      <div style="font-size:42px;line-height:1.35">
        <div style="margin-bottom:34px">LPs deposit USDC and <b class="brass">earn the premiums</b></div>
        <div style="margin-bottom:34px">They pay the band from your floor down to the <b>−35% tail stop</b></div>
        <div style="margin-bottom:34px">Through −35%, anyone can trigger the tail stop</div>
        <div class="muted" style="font-size:32px">Locked per position: (stop − floor) + 5%<br>= 30% of notional at a 10% floor</div>
      </div>
    </div>
  </div>`,
  euro: `<div class="card" style="padding:120px 200px">
    <div class="kicker">Two rules</div>
    <div style="display:flex;gap:60px;margin-top:60px">
      <div style="flex:1;border:2px solid #3a3428;border-radius:24px;padding:50px;background:#1b1914">
        <div class="brass" style="font-size:34px;font-weight:700;letter-spacing:0.12em">FLOOR · EUROPEAN</div>
        <div style="font-size:54px;font-weight:700;margin-top:26px;line-height:1.25">Settles at expiry.</div>
        <div style="font-size:38px;margin-top:22px;line-height:1.4" class="muted">The path in between doesn't matter, so a wick can't take your position.</div>
      </div>
      <div style="flex:1;border:2px solid #3a3428;border-radius:24px;padding:50px;background:#1b1914">
        <div class="good" style="font-size:34px;font-weight:700;letter-spacing:0.12em">TAKE-PROFIT · AMERICAN</div>
        <div style="font-size:54px;font-weight:700;margin-top:26px;line-height:1.25">Close any time.</div>
        <div style="font-size:38px;margin-top:22px;line-height:1.4" class="muted">Allowed while PnL − funding is still above −F.</div>
      </div>
    </div>
    <div style="font-size:34px;margin-top:50px" class="muted">Tenors: 24h or 7d. The only early stop is the −35% tail.</div>
  </div>`,
  audit: `<div class="card" style="padding:110px 200px">
    <div class="kicker">Security</div>
    <div style="font-size:84px;font-weight:700;margin-top:20px">Audit: 13 findings, <span class="good">13 fixed</span></div>
    <div style="display:flex;gap:28px;margin-top:44px;font-size:40px;font-weight:700" class="mono">
      <div style="padding:16px 30px;border-radius:14px;background:#5a2219">1 critical</div>
      <div style="padding:16px 30px;border-radius:14px;background:#5a3a19">4 high</div>
      <div style="padding:16px 30px;border-radius:14px;background:#4a4419">5 medium</div>
      <div style="padding:16px 30px;border-radius:14px;background:#2c3a22">3 low</div>
    </div>
    <div style="font-size:40px;line-height:1.65;margin-top:46px">
      <div>Each fix has a LiteSVM regression test named after the attack</div>
      <div>Fills must land inside the mark band (default 1%, hard cap 2%)</div>
      <div>PerpAssetMap must be Phoenix-owned · Hawkeye must be the real program</div>
      <div><span class="mono">initialize</span> only by the program's upgrade authority · no admin key after</div>
    </div>
    <div class="muted" style="font-size:30px;margin-top:34px">docs/AUDIT.md · suite after fixes: 25 passed, 1 ignored (fixture export)</div>
  </div>`,
  real: `<div class="card" style="padding:96px 200px">
    <div class="kicker">What's real</div>
    <div style="font-size:38px;line-height:1.45;margin-top:34px">
      <div style="display:flex;gap:30px;padding:18px 0;border-bottom:2px solid #3a3428"><b class="good" style="width:330px;flex:none">Real</b><span>Phoenix mainnet marks, funding, hourly candles · σ from those candles</span></div>
      <div style="display:flex;gap:30px;padding:18px 0;border-bottom:2px solid #3a3428"><b class="good" style="width:330px;flex:none">Real, on a fork</b><span>Kevlar program + Phoenix's real mainnet programs on a local validator with fixture accounts</span></div>
      <div style="display:flex;gap:30px;padding:18px 0;border-bottom:2px solid #3a3428"><b class="brass" style="width:330px;flex:none">Deployed, devnet</b><span>y2LEyb…qBcu · SBPF v3, byte-identical · not initialized (no Phoenix on devnet)</span></div>
      <div style="display:flex;gap:30px;padding:18px 0;border-bottom:2px solid #3a3428"><b class="muted" style="width:330px;flex:none">Simulated</b><span>Fork USDC (not Circle) · fork clock Jan 2024 · LP APY is modeled</span></div>
      <div style="display:flex;gap:30px;padding:18px 0"><b class="bad" style="width:330px;flex:none">Not yet</b><span>Mainnet trading: read-only today, waits on Phoenix onboarding (ticket #1892). No mainnet transactions, no users.</span></div>
    </div>
  </div>`,
  close: `<div class="card" style="display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center">
    <div style="font-family:Fraunces,serif;font-size:170px;letter-spacing:0.06em">KEVLAR</div>
    <div style="font-size:60px;font-weight:600;margin-top:16px">Stopped at your floor. <span class="brass">Not at the wick.</span></div>
    <div class="muted mono" style="font-size:34px;margin-top:46px">github.com/justwasif/solana-kevlar</div>
  </div>`,
};

const VCARDS = {
  end: `<div class="card" style="display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:0 70px">
    <div style="font-family:Fraunces,serif;font-size:150px;letter-spacing:0.06em">KEVLAR</div>
    <div style="font-size:66px;font-weight:700;margin-top:30px;line-height:1.2">The stop-loss that<br>can't be wicked out.</div>
    <div class="muted" style="font-size:40px;margin-top:50px;line-height:1.4">Capped-loss perps on Phoenix.<br>Max loss = floor + premium.</div>
    <div class="muted" style="font-size:30px;margin-top:70px;line-height:1.4">Wick replay on real Phoenix hourly marks.<br>Trading demo runs on a local mainnet fork.</div>
  </div>`,
};

// ---- timeline: 16:9 ----
// Footage: { src, from, to, speed?, crop? (source px), hold? (freeze s), kicker, text, label? }
// Card:    { card, dur }
const box = (rec, mark, key, pad = 0) => {
  const b = at(rec, mark)[key];
  return { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), w: b.w + 2 * pad, h: b.h + 2 * pad };
};
function demoTimeline() {
  const m = (n) => T(main, n);
  // Crops in source pixels (1920x1080 recording), picked from frames of the recording.
  // Cards are full width, so only the order column gets a real zoom.
  const hookCrop = { x: 100, y: 150, w: 1720, h: 930 };
  const quoteCrop = { x: 920, y: 200, w: 1000, h: 562 };
  const proofCrop = { x: 0, y: 330, w: 1330, h: 748 };
  const mainnetNote = { x: 1000, y: 420, w: 920, h: 518 };
  const actionCrop = { x: 880, y: 495, w: 1040, h: 585 };
  const K = {
    hook: "Real wick · Phoenix hourly marks",
    demo: "Live demo · local mainnet fork",
    replay: "Wick replay · real Phoenix data",
    pricing: "Pricing & risk",
    real: "What's real",
  };
  return [
    // 1. Hook
    { src: "main", from: m("wick"), to: m("wick") + 4.5, crop: hookCrop, kicker: K.hook, text: `${wSym} · ${wDay} UTC · drops ${wDraw} inside 24h, then trades back` },
    { src: "main", from: m("wick") + 0.5, to: m("wick") + 5.5, crop: hookCrop, kicker: K.hook, text: `10× long, −10% stop: filled at the wick low ${wLow} → <span class="bad">${minus(wStopPnl.replace(/^-/, "-$"))} · liquidated</span>` },
    { src: "main", from: m("wick") + 3, to: m("wick-chips"), hold: Math.max(0, 5.5 - (m("wick-chips") - m("wick") - 3)), crop: hookCrop, kicker: K.hook, text: `Kevlar floor: survives, settles at the expiry close ${wClose} → <span class="good">net ${minus("-$" + wNet.replace(/^-/, ""))}</span>` },
    // 2. Title
    { card: "title", dur: 6 },
    // 3-4. Mechanism
    { card: "how1", dur: 11 },
    { card: "how2", dur: 12 },
    { card: "euro", dur: 10 },
    // 5. Fork, markets, quote
    { src: "main", from: m("home"), to: m("wallet") + 1.2, kicker: K.demo, text: "Local fork · Phoenix's real mainnet programs · fork dev wallet" },
    { src: "main", from: m("funded"), to: m("quote") + 1.6, kicker: K.demo, text: "Every market at its live Phoenix mark, 24h change and funding" },
    { src: "main", from: m("quote") + 1.6, to: m("quote-end"), crop: quoteCrop, kicker: K.demo, text: "SOL · $50 long · 10% floor · 24h → premium, reserve, max loss F + P" },
    // 6. Onboard + deposit
    { src: "main", from: m("onboard-click") - 0.3, to: m("onboarded") + 1.0, kicker: K.demo, text: "Onboard on fork → Phoenix trader registered · Compliance pass" },
    { src: "main", from: m("deposit-click"), to: m("deposited") + 1.5, speed: 3, crop: actionCrop, kicker: K.demo, text: "LP side: deposit 1,000 fork USDC into the TailVault", label: "sped up 3×" },
    // 7. Open
    { src: "main", from: m("open-click"), to: m("opened") + 2.2, speed: 3, crop: actionCrop, kicker: K.demo, text: "Open protected perp: one tx, Phoenix CPI via Flight", label: "sped up 3×" },
    // 8. Positions + take profit
    { src: "main", from: m("positions") - 0.6, to: m("tp-click"), kicker: K.demo, text: "Positions: PnL bar runs from the −35% stop to profit, floor marked" },
    { src: "main", from: m("tp-click") - 0.3, to: m("settled"), speed: 3, kicker: K.demo, text: "Above the floor → take profit (close early) · offsetting fill on Phoenix", label: "sped up 3×" },
    { src: "main", from: m("settled"), to: m("settled") + 2.5, kicker: K.demo, text: "Status: settled · close, open and deposit signatures, each with Explorer" },
    // 9. Proof
    { src: "main", from: m("proof") - 0.3, to: m("proof-end"), crop: proofCrop, kicker: K.demo, text: "Proof: this session's Kevlar transactions, read back from the fork" },
    // 10. Wick replay in the app
    { src: "main", from: m("wick-load") - 0.5, to: m("wick"), kicker: K.replay, text: "Wick replay: 100 days of real Phoenix hourly marks" },
    { src: "main", from: m("wick"), to: m("wick") + 4, kicker: K.replay, text: "Stop fills at the low; Kevlar settles at the expiry close, premium included" },
    ...(main.marks.some((x) => x.name === "wick-chip1")
      ? [{ src: "main", from: m("wick-chip1") - 0.3, to: m("wick-chip1") + 3, kicker: K.replay, text: `Another real ${wSym} wick: ${chip1Summary()}` }]
      : []),
    // 11. Pricing and risk
    { src: "main", from: m("math"), to: m("math") + 6, crop: box(main, "math", "card", 10), kicker: K.pricing, text: "On-chain premium: Black-Scholes put spread + 1.2 × jump term, σ from hourly marks" },
    { src: "main", from: m("caps"), to: m("caps") + 4.5, crop: { x: 90, y: 20, w: 1310, h: 737 }, kicker: K.pricing, text: "Caps on gross one-sided open interest: market, bucket, global" },
    { src: "main", from: m("worst"), to: m("worst") + 4.5, crop: { x: 90, y: 590, w: 1310, h: 490 }, kicker: K.pricing, text: "Worst case at the caps, 10% floor: −22.5% of the vault" },
    // 12. Audit
    { card: "audit", dur: 11 },
    // 13. What's real
    { src: "main", from: m("mainnet") - 0.5, to: m("mainnet-disabled"), kicker: K.real, text: "Mainnet mode: live Phoenix marks, read-only, no send path" },
    { src: "main", from: m("mainnet-disabled"), to: m("mainnet-disabled") + 3.5, crop: mainnetNote, kicker: K.real, text: "Open is disabled on mainnet · Phoenix onboarding is ticket #1892" },
    { src: "explorer", from: T(explorer, "loaded") - 0.5, to: T(explorer, "loaded") + 4.5, kicker: K.real, text: "Kevlar program deployed on devnet: y2LEyb…qBcu (not initialized, no Phoenix there)" },
    { card: "real", dur: 8 },
    // 14. Close
    { card: "close", dur: 5 },
  ];
}
function chip1Summary() {
  const w = main.info.wickApi.wicks[1];
  if (!w) return "";
  const net = (10_000 * (w.close / w.open - 1) - main.info.wickApi.premiumUsd).toFixed(2);
  return `stop −$1,000 · Kevlar net −$${Math.abs(Number(net)).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
}

// ---- timeline: 9:16 ----
function shortTimeline() {
  const s = (n) => T(short, n);
  return [
    { src: "short", from: s("result") - 0.2, to: s("result") + 3.0, kicker: `Same ${wSym} wick · two traders`, text: `${wSym} fell ${wDraw} in hours,<br>then traded back.` },
    { src: "short", from: s("result") + 3.0, to: s("result") + 8.5, kicker: "10× long · −10% stop", text: `Stopped at the low ${wLow}.<br><span class="bad">${minus("-$" + wStopPnl.replace(/^-/, ""))}. Liquidated.</span>` },
    { src: "short", from: s("result") + 8.5, to: s("chips") - 1.2, hold: Math.max(0, 6 - (s("chips") - 1.2 - s("result") - 8.5)), kicker: "Kevlar · 10% floor", text: `Survived. Settled at ${wClose}.<br><span class="good">Net ${minus("-$" + wNet.replace(/^-/, ""))} incl. premium.</span>` },
    { src: "short", from: s("chip1"), to: s("chip1") + 4.5, kicker: `Another real ${wSym} wick · ${main.info.wickApi.wicks[1]?.entry.slice(0, 10) ?? ""}`, text: `10× stop: −$1,000.<br>Kevlar: ${(chip1Summary().split("Kevlar ")[1] ?? "").trim()}.` },
    { src: "short", from: s("back0"), to: s("end"), kicker: "Max loss = floor + premium", text: "Wick-proof inside a 35% move.<br>Settles at expiry." },
    { vcard: "end", dur: 4 },
  ];
}

// ---- rendering ----
function ff(args) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${args.join(" ")}`);
}
const ENC = ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", String(FPS), "-threads", "2", "-an"];

async function shoot(browser, jobs) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const job of jobs) {
    await page.setViewportSize({ width: job.w, height: job.h });
    await page.setContent(`<!doctype html><html><body>${job.html}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: job.out, omitBackground: true });
  }
  await ctx.close();
}

async function render(kind) {
  const vertical = kind === "short";
  const OW = vertical ? 1080 : 1920;
  const OH = vertical ? 1920 : 1080;
  // App area inside the frame; captions sit outside it.
  const APP = vertical ? { x: 0, y: 300, w: 1080, h: 1620 } : { x: 144, y: 20, w: 1632, h: 918 };
  const timeline = vertical ? shortTimeline() : demoTimeline();
  const dir = resolve(BUILD, kind);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const jobs = [];
  timeline.forEach((seg, i) => {
    if (seg.card) jobs.push({ w: OW, h: OH, html: `<style>${CSS}</style>${CARDS[seg.card]}`, out: resolve(dir, `card${i}.png`) });
    else if (seg.vcard) jobs.push({ w: OW, h: OH, html: `<style>${CSS}</style>${VCARDS[seg.vcard]}`, out: resolve(dir, `card${i}.png`) });
    else jobs.push({ w: OW, h: OH, html: captionHtml({ w: OW, h: OH, kicker: seg.kicker, text: seg.text, label: seg.label, vertical }), out: resolve(dir, `cap${i}.png`) });
  });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  await shoot(browser, jobs);
  await browser.close();

  const parts = [];
  const log = [];
  let clock = 0;
  timeline.forEach((seg, i) => {
    const out = resolve(dir, `seg${String(i).padStart(2, "0")}.mp4`);
    let dur;
    if (seg.card || seg.vcard) {
      dur = seg.dur;
      ff(["-loop", "1", "-framerate", String(FPS), "-t", String(dur), "-i", resolve(dir, `card${i}.png`),
        "-vf", `format=yuv420p,fade=t=in:st=0:d=0.35,fade=t=out:st=${(dur - 0.3).toFixed(2)}:d=0.3`, ...ENC, out]);
    } else {
      const speed = seg.speed ?? 1;
      const hold = seg.hold ?? 0;
      dur = (seg.to - seg.from) / speed + hold;
      const src = resolve(RAW, `${seg.src}.mp4`);
      const crop = seg.crop ? `crop=${seg.crop.w}:${seg.crop.h}:${seg.crop.x}:${seg.crop.y},` : "";
      const fc = [
        `color=c=0x12110e:s=${OW}x${OH}:r=${FPS}:d=${dur.toFixed(3)}[bg]`,
        `[0:v]trim=start=${seg.from.toFixed(3)}:end=${seg.to.toFixed(3)},setpts=(PTS-STARTPTS)/${speed},fps=${FPS},${crop}` +
          `scale=${APP.w}:${APP.h}:force_original_aspect_ratio=decrease:flags=lanczos,` +
          `tpad=stop_mode=clone:stop_duration=${hold.toFixed(3)},setsar=1[v]`,
        `[bg][v]overlay=x=${APP.x}+(${APP.w}-overlay_w)/2:y=${APP.y}+(${APP.h}-overlay_h)/2:shortest=1[b]`,
        `[b][1:v]overlay=0:0,format=yuv420p,fade=t=in:st=0:d=0.2[o]`,
      ].join(";");
      ff(["-i", src, "-loop", "1", "-framerate", String(FPS), "-i", resolve(dir, `cap${i}.png`),
        "-filter_complex", fc, "-map", "[o]", "-t", dur.toFixed(3), ...ENC, out]);
    }
    const real = Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], { encoding: "utf8" }).stdout.trim());
    log.push({ i, start: clock, dur: real, what: seg.card ?? seg.vcard ?? seg.text.replace(/<[^>]+>/g, "") });
    clock += real;
    parts.push(out);
  });
  writeFileSync(resolve(dir, "list.txt"), parts.map((p) => `file '${p}'`).join("\n") + "\n");
  const final = resolve(here, vertical ? "kevlar-short-9x16.mp4" : "kevlar-demo-16x9.mp4");
  ff(["-f", "concat", "-safe", "0", "-i", resolve(dir, "list.txt"), "-c", "copy", "-movflags", "+faststart", final]);
  writeFileSync(resolve(dir, "timeline.json"), JSON.stringify(log, null, 1));
  const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
  for (const row of log) console.log(`${fmt(row.start)}  ${row.dur.toFixed(1).padStart(5)}s  ${row.what}`);
  console.log(`${final}  ${fmt(clock)}`);
}

if (WHAT === "all" || WHAT === "demo") await render("demo");
if (WHAT === "all" || WHAT === "short") await render("short");
