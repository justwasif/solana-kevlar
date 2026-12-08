// Records the running Kevlar app for the demo video.
//
//   node video/record.mjs main      # 16:9 walkthrough on the local fork (1280x720 CSS px at 1.5x -> 1920x1080)
//   node video/record.mjs short     # 9:16 wick replay (432x648 CSS px at 2.5x -> 1080x1620)
//   node video/record.mjs explorer  # devnet Solana Explorer page for the deployed program
//
// Needs: `bash scripts/fork-up.sh start` and `pnpm --filter app start` (http://127.0.0.1:3000).
// Frames come from the Chrome DevTools screencast and are piped into ffmpeg at a constant 25 fps,
// so wall-clock time in the browser equals time in the raw file. Every step writes a mark
// (seconds from the first frame) plus the numbers on screen to video/raw/<mode>.marks.json;
// render.mjs cuts scenes from those marks. Nothing here sends a mainnet or devnet transaction.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(here, "../app/package.json"));
const { chromium } = require("@playwright/test");

const MODE = process.argv[2] ?? "main";
const BASE = process.env.KEVLAR_URL ?? "http://127.0.0.1:3000";
const CHROME = process.env.CHROME_BIN ?? "/etc/profiles/per-user/juswasif/bin/google-chrome-stable";
const FPS = 25;
const RAW = resolve(here, "raw");
mkdirSync(RAW, { recursive: true });

const LAYOUTS = {
  main: { viewport: { width: 1280, height: 720 }, scale: 1.5 },
  short: { viewport: { width: 432, height: 648 }, scale: 2.5 },
  explorer: { viewport: { width: 1280, height: 720 }, scale: 1.5 },
};
const layout = LAYOUTS[MODE];
if (!layout) throw new Error(`unknown mode ${MODE}`);
const OUT_W = Math.round(layout.viewport.width * layout.scale);
const OUT_H = Math.round(layout.viewport.height * layout.scale);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Drawn cursor: headless Chrome has none. Real mouse events move it.
const CURSOR = `
(() => {
  const install = () => {
    if (document.getElementById("__rec_cursor")) return;
    const c = document.createElement("div");
    c.id = "__rec_cursor";
    c.innerHTML = '<svg width="22" height="30" viewBox="0 0 22 30"><path d="M1 1 L1 24 L7 18 L11 28 L15 26 L11 17 L19 17 Z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: "fixed", left: "-40px", top: "-40px", zIndex: 2147483647, pointerEvents: "none", transition: "transform 60ms linear" });
    document.documentElement.appendChild(c);
    window.addEventListener("mousemove", (e) => { c.style.left = e.clientX - 1 + "px"; c.style.top = e.clientY - 1 + "px"; }, true);
    window.addEventListener("mousedown", (e) => {
      const r = document.createElement("div");
      Object.assign(r.style, { position: "fixed", left: e.clientX - 18 + "px", top: e.clientY - 18 + "px", width: "36px", height: "36px", borderRadius: "50%", border: "3px solid #d7a441", zIndex: 2147483646, pointerEvents: "none", transition: "transform 450ms ease-out, opacity 450ms ease-out" });
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = "scale(1.8)"; r.style.opacity = "0"; });
      setTimeout(() => r.remove(), 600);
    }, true);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install); else install();
})();`;

class Recorder {
  constructor(page, name) {
    this.page = page;
    this.name = name;
    this.marks = [];
    this.info = {};
  }
  async start() {
    this.cdp = await this.page.context().newCDPSession(this.page);
    this.ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
      "-vf", `scale=${OUT_W}:${OUT_H}:flags=lanczos,format=yuv420p`,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-threads", "2", "-r", String(FPS),
      resolve(RAW, `${this.name}.mp4`),
    ], { stdio: ["pipe", "inherit", "inherit"] });
    this.latest = null;
    this.cdp.on("Page.screencastFrame", async ({ data, sessionId }) => {
      this.latest = Buffer.from(data, "base64");
      try { await this.cdp.send("Page.screencastFrameAck", { sessionId }); } catch { /* page closing */ }
    });
    await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: OUT_W, maxHeight: OUT_H, everyNthFrame: 1 });
    while (!this.latest) await sleep(20);
    this.t0 = Date.now();
    this.written = 0;
    this.timer = setInterval(() => this.pump(), 10);
  }
  pump() {
    const due = Math.floor(((Date.now() - this.t0) / 1000) * FPS);
    while (this.written < due) {
      this.ff.stdin.write(this.latest);
      this.written += 1;
    }
  }
  now() { return (Date.now() - this.t0) / 1000; }
  async mark(name, extra = {}) {
    const entry = { name, t: Number(this.now().toFixed(2)), ...extra };
    this.marks.push(entry);
    console.log(`[${this.name}] ${entry.t.toFixed(1)}s ${name}`);
  }
  async box(locator) {
    const b = await locator.boundingBox();
    if (!b) return null;
    const s = layout.scale;
    return { x: Math.round(b.x * s), y: Math.round(b.y * s), w: Math.round(b.width * s), h: Math.round(b.height * s) };
  }
  async stop() {
    clearInterval(this.timer);
    this.pump();
    await this.cdp.send("Page.stopScreencast").catch(() => {});
    this.ff.stdin.end();
    await new Promise((r) => this.ff.on("close", r));
    writeFileSync(resolve(RAW, `${this.name}.marks.json`), JSON.stringify({ fps: FPS, width: OUT_W, height: OUT_H, scale: layout.scale, duration: this.written / FPS, marks: this.marks, info: this.info }, null, 2));
  }
}

async function glide(page, locator, opts = {}) {
  await locator.scrollIntoViewIfNeeded();
  const b = await locator.boundingBox();
  if (!b) throw new Error("no box");
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: opts.steps ?? 22 });
  await sleep(opts.hover ?? 300);
}
async function click(page, locator, opts = {}) {
  await glide(page, locator, opts);
  await locator.click();
  await sleep(opts.after ?? 500);
}
async function smoothScroll(page, y, ms = 1200) {
  await page.evaluate(async ([target, dur]) => {
    const from = window.scrollY;
    const t0 = performance.now();
    await new Promise((done) => {
      const step = (t) => {
        const k = Math.min(1, (t - t0) / dur);
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        window.scrollTo(0, from + (target - from) * e);
        if (k < 1) requestAnimationFrame(step); else done();
      };
      requestAnimationFrame(step);
    });
  }, [y, ms]);
  await sleep(200);
}
async function scrollTo(page, locator, offset = 20, ms = 1200) {
  const y = await locator.evaluate((el, off) => el.getBoundingClientRect().top + window.scrollY - off, offset);
  await smoothScroll(page, Math.max(0, y), ms);
}
async function waitNewSig(page, previous, timeout = 150_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const errors = (await page.locator("p.error").allTextContents()).map((s) => s.trim()).filter(Boolean);
    if (errors.length) throw new Error(errors.join("\n"));
    const sig = (await page.getByTestId("last-sig").first().getAttribute("title").catch(() => null)) ?? "";
    if (sig && sig !== previous) return sig;
    await sleep(250);
  }
  throw new Error("timed out waiting for a signature");
}
const text = async (loc) => ((await loc.textContent()) ?? "").replace(/\s+/g, " ").trim();

// The hook wick: a 24h window that has fully closed. 7d windows from the last week are still
// open, so their "expiry close" would be the latest bar, not a settlement.
const WICK_SYMBOL = process.env.WICK_SYMBOL ?? "ETH";
const WICK_TENOR = process.env.WICK_TENOR ?? "24h";

async function wickScene(page, rec) {
  const api = await page.evaluate(async ([symbol, tenor]) => {
    const res = await fetch(`/api/wicks?symbol=${symbol}&drawdown=0.1&tenor=${tenor}`);
    return res.json();
  }, [WICK_SYMBOL, WICK_TENOR]);
  rec.info.wickApi = {
    symbol: api.symbol, tenor: WICK_TENOR, bars: api.bars, samples: api.samples, sigmaSource: api.sigmaSource,
    premiumUsd: Number(api.premiumMicro) / 1e6,
    wicks: api.wicks.map((w) => ({ entry: new Date(w.entryTs * 1000).toISOString(), expiry: new Date(w.expiryTs * 1000).toISOString(), open: w.entry, low: w.low, close: w.settle, drawdown: w.drawdown })),
  };
  const select = page.getByLabel("Market");
  await glide(page, select, { steps: 18, hover: 300 });
  const wait = page.waitForResponse((r) => r.url().includes(`symbol=${WICK_SYMBOL}`) && r.url().includes(`tenor=${WICK_TENOR}`), { timeout: 120_000 });
  await select.selectOption(WICK_SYMBOL);
  if (WICK_TENOR !== "24h") await page.getByLabel("Tenor").selectOption(WICK_TENOR);
  await wait;
  await page.locator("svg.chart").waitFor({ timeout: 60_000 });
  await sleep(500);
  const chips = page.locator(".actions .btn");
  const rows = page.locator("section.card.stack .row");
  rec.info.wick = {
    chip: await text(chips.nth(0)),
    prices: await text(rows.nth(0).locator(".num")),
    stop: await text(rows.nth(1).locator(".num")),
    kevlar: await text(rows.nth(2).locator(".num")),
    note: await text(page.locator("section.card.stack p.muted")),
  };
  return { count: await chips.count() };
}

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--hide-scrollbars", "--force-color-profile=srgb"] });
  const context = await browser.newContext({ viewport: layout.viewport, deviceScaleFactor: layout.scale, colorScheme: "dark" });
  await context.addInitScript(CURSOR);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);

  if (MODE === "explorer") {
    const rec = new Recorder(page, "explorer");
    await page.goto("about:blank");
    await rec.start();
    await page.goto("https://explorer.solana.com/address/y2LEybHdPntuohqKMfwcGG41kqP1Kthx9yRdZ1KqBcu?cluster=devnet", { waitUntil: "domcontentloaded" });
    await rec.mark("loading");
    await page.getByText(/Executable|Upgradeable|Program/i).first().waitFor({ timeout: 60_000 }).catch(() => {});
    await sleep(4000);
    await rec.mark("loaded");
    await page.mouse.move(640, 300, { steps: 20 });
    await sleep(4000);
    await smoothScroll(page, 260, 1500);
    await sleep(3500);
    await rec.mark("end");
    await rec.stop();
    await browser.close();
    return;
  }

  // Warm the server-side caches (markets, candles, wicks) before the clock starts.
  await page.goto(BASE + "/wick");
  await page.locator(".actions .btn").first().waitFor({ timeout: 180_000 });
  await page.goto(BASE + "/");
  await page.getByTestId("market-row").first().waitFor({ timeout: 180_000 });

  if (MODE === "short") {
    const rec = new Recorder(page, "short");
    await page.goto(BASE + "/wick");
    await page.locator(".actions .btn").first().waitFor({ timeout: 180_000 });
    await page.addStyleTag({ content: "#__rec_cursor{display:none}" });
    await rec.start();
    await page.mouse.move(380, 600);
    await wickScene(page, rec);
    await sleep(300);
    // Chart and result rows fill the frame.
    const card = page.locator("section.card.stack");
    await scrollTo(page, card, 8, 10);
    await sleep(1200);
    await rec.mark("result", { chart: await rec.box(page.locator("svg.chart")), rows: await rec.box(card.locator(".row").nth(0)) });
    await sleep(9000);
    const chips = page.locator(".actions .btn");
    await scrollTo(page, chips.first(), 120, 900);
    await rec.mark("chips");
    for (const i of [1, 2, 3]) {
      if (i >= (await chips.count())) break;
      await click(page, chips.nth(i), { steps: 14, after: 300 });
      await scrollTo(page, card, 8, 700);
      await rec.mark(`chip${i}`);
      await sleep(2800);
      await scrollTo(page, chips.first(), 120, 600);
    }
    await click(page, chips.nth(0), { steps: 14, after: 200 });
    await scrollTo(page, card, 8, 700);
    await rec.mark("back0");
    await sleep(3000);
    await rec.mark("end");
    await rec.stop();
    await browser.close();
    return;
  }

  // ---- main ----
  const rec = new Recorder(page, "main");
  await page.goto(BASE + "/");
  await page.getByTestId("market-row").first().waitFor({ timeout: 120_000 });
  await rec.start();
  await rec.mark("home");
  await page.mouse.move(700, 400);
  await sleep(800);
  await click(page, page.getByTestId("network-fork"));
  await click(page, page.getByTestId("fork-dev-wallet"));
  await page.getByTestId("market-row").first().waitFor({ timeout: 120_000 });
  rec.info.devPubkey = await text(page.getByTestId("dev-pubkey"));
  await rec.mark("wallet");
  // Fund if the dev wallet has no fork USDC yet.
  const t0 = Date.now();
  while (!/[1-9]/.test(await text(page.getByTestId("usdc-balance"))) && Date.now() - t0 < 60_000) await sleep(500);
  if (!/[1-9]/.test(await text(page.getByTestId("usdc-balance")))) {
    const before = (await page.getByTestId("last-sig").first().getAttribute("title").catch(() => null)) ?? "";
    await click(page, page.getByTestId("fund"));
    await waitNewSig(page, before);
  }
  await rec.mark("funded", { balance: await text(page.getByTestId("usdc-balance")) });

  // Pick SOL and show the quote.
  const sol = page.locator('[data-testid="market-row"][data-symbol="SOL"]');
  await glide(page, page.getByTestId("market-row").nth(2), { steps: 18 });
  await sol.scrollIntoViewIfNeeded();
  await click(page, sol, { steps: 18 });
  await click(page, page.getByTestId("notional"), { after: 150 });
  await page.getByTestId("notional").fill("");
  await page.getByTestId("notional").pressSequentially("50", { delay: 120 });
  await page.getByTestId("quote-card").waitFor({ timeout: 60_000 });
  await sleep(500);
  await rec.mark("quote", { card: await rec.box(page.getByTestId("quote-card")), order: await rec.box(page.locator("section.card.stack").first()) });
  rec.info.quote = await text(page.getByTestId("quote-card"));
  rec.info.solRow = await text(sol);
  await glide(page, page.getByTestId("quote-card").locator(".row").nth(3), { steps: 25, hover: 1500 });
  await glide(page, page.getByTestId("quote-card").locator(".row").nth(5), { steps: 15, hover: 1500 });
  await glide(page, page.getByTestId("quote-card").locator(".row").nth(6), { steps: 15, hover: 1500 });
  await rec.mark("quote-end");

  // Onboard.
  await scrollTo(page, page.getByTestId("compliance"), 160);
  await rec.mark("onboard-click");
  await click(page, page.getByTestId("onboard"), { after: 200 });
  await page.getByTestId("compliance").filter({ hasText: "Compliance pass" }).waitFor({ timeout: 150_000 });
  await glide(page, page.getByTestId("compliance"), { steps: 15, hover: 300 });
  await rec.mark("onboarded", { compliance: await text(page.getByTestId("compliance")) });
  await sleep(1500);

  // Deposit to the TailVault.
  await page.getByTestId("deposit-amount").fill("1000");
  const beforeDeposit = (await page.getByTestId("last-sig").first().getAttribute("title").catch(() => null)) ?? "";
  await rec.mark("deposit-click");
  await click(page, page.getByTestId("deposit"), { after: 200 });
  rec.info.depositSig = await waitNewSig(page, beforeDeposit);
  await page.getByTestId("open").waitFor({ state: "visible" });
  const tEnable = Date.now();
  while ((await page.getByTestId("open").isDisabled()) && Date.now() - tEnable < 60_000) await sleep(250);
  await scrollTo(page, page.getByTestId("open"), 260, 700);
  await glide(page, page.getByTestId("last-sig").first(), { steps: 15, hover: 300 });
  await rec.mark("deposited", { sig: await rec.box(page.getByTestId("last-sig").first()) });
  await sleep(2000);

  // Open the protected perp.
  const beforeOpen = rec.info.depositSig;
  await rec.mark("open-click");
  await click(page, page.getByTestId("open"), { after: 200 });
  rec.info.openSig = await waitNewSig(page, beforeOpen);
  await glide(page, page.getByTestId("last-sig").first(), { steps: 15, hover: 300 });
  await rec.mark("opened", { sig: await rec.box(page.getByTestId("last-sig").first()), order: await rec.box(page.locator("section.card.stack").first()) });
  await sleep(2500);

  // Positions and take profit.
  await smoothScroll(page, 0, 600);
  await click(page, page.getByRole("link", { name: "Positions" }));
  const row = page.getByTestId("position-row").first();
  await row.getByTestId("position-status").filter({ hasText: "open" }).waitFor({ timeout: 90_000 });
  await sleep(800);
  await scrollTo(page, row, 30, 900);
  await rec.mark("positions", { row: await rec.box(row) });
  rec.info.position = await text(row);
  await glide(page, row.locator(".pnl"), { steps: 25, hover: 2500 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="close"]')?.hasAttribute("disabled"), null, { timeout: 60_000 });
  await rec.mark("tp-click");
  await click(page, row.getByTestId("close"), { after: 200 });
  await row.getByTestId("position-status").filter({ hasText: "settled" }).waitFor({ timeout: 150_000 });
  await sleep(600);
  await glide(page, row.getByTestId("position-status"), { steps: 20, hover: 500 });
  await rec.mark("settled", { row: await rec.box(row) });
  rec.info.settled = await text(row);
  await sleep(3000);

  // Vault: NAV, caps, worst case.
  await smoothScroll(page, 0, 500);
  await click(page, page.getByRole("link", { name: "Vault" }));
  await page.getByTestId("vault-assets").filter({ hasNotText: "$0.00" }).waitFor({ timeout: 60_000 });
  await sleep(700);
  await scrollTo(page, page.locator("section.card").first(), 20, 900);
  await rec.mark("vault", { card: await rec.box(page.locator("section.card").first()) });
  rec.info.vault = await text(page.locator("section.card").first());
  await sleep(3500);
  const caps = page.locator("section.card").filter({ hasText: /open interest vs caps/i });
  await scrollTo(page, caps, 20, 1400);
  await rec.mark("caps", { card: await rec.box(caps) });
  rec.info.caps = await text(caps);
  await sleep(4000);
  const worst = page.locator("section.card").filter({ hasText: /worst case if/i });
  await scrollTo(page, worst, 20, 1400);
  await rec.mark("worst", { card: await rec.box(worst) });
  rec.info.worst = await text(worst);
  await sleep(4500);

  // Proof: the session's fork signatures, read back from the cluster.
  await smoothScroll(page, 0, 500);
  for (let attempt = 0; attempt < 8; attempt++) {
    await click(page, page.getByRole("link", { name: "Proof" }), { steps: 14 });
    await page.getByRole("heading", { name: "Proof" }).waitFor();
    await sleep(2500);
    if ((await page.locator("table tbody tr").count()) > 0) break;
    await click(page, page.getByRole("link", { name: "Vault" }), { steps: 10 });
    await sleep(4000);
  }
  await rec.mark("proof", { table: await rec.box(page.locator("table")) });
  rec.info.proof = (await page.locator("table tbody tr").allTextContents()).map((s) => s.replace(/\s+/g, " ").trim());
  await glide(page, page.locator("table tbody tr").first(), { steps: 25, hover: 4000 });
  await rec.mark("proof-end");

  // Wick replay.
  await click(page, page.getByRole("link", { name: "Wick replay" }));
  await page.locator(".actions .btn").first().waitFor({ timeout: 120_000 });
  await rec.mark("wick-load");
  await wickScene(page, rec);
  await sleep(500);
  const wcard = page.locator("section.card.stack");
  await scrollTo(page, wcard, 10, 1200);
  await rec.mark("wick", { card: await rec.box(wcard), chart: await rec.box(page.locator("svg.chart")) });
  await glide(page, wcard.locator(".row").nth(1), { steps: 30, hover: 2500 });
  await glide(page, wcard.locator(".row").nth(2), { steps: 20, hover: 3500 });
  await rec.mark("wick-chips");
  await scrollTo(page, page.locator(".actions"), 150, 900);
  const nChips = await page.locator(".actions .btn").count();
  for (let i = 1; i < Math.min(nChips, 3); i++) {
    await click(page, page.locator(".actions .btn").nth(i), { steps: 15, after: 1800 });
    await scrollTo(page, wcard, 10, 700);
    await rec.mark(`wick-chip${i}`, { card: await rec.box(wcard) });
    await sleep(3000);
    await scrollTo(page, page.locator(".actions"), 150, 700);
  }
  await click(page, page.locator(".actions .btn").nth(0), { steps: 15, after: 600 });
  await rec.mark("wick-end");

  // How it works: the pricing formulas.
  await smoothScroll(page, 0, 500);
  await click(page, page.getByRole("link", { name: "How it works" }));
  await page.getByRole("heading", { name: "How it works" }).waitFor();
  await sleep(600);
  const math = page.locator("section.card").filter({ hasText: /the math/i });
  await scrollTo(page, math, 10, 1300);
  await rec.mark("math", { card: await rec.box(math) });
  await sleep(6000);
  const real = page.locator("section.card").filter({ hasText: /what is real/i });
  await scrollTo(page, real, 10, 1300);
  await rec.mark("real", { card: await rec.box(real) });
  await sleep(5000);
  await rec.mark("how-end");

  // Mainnet read-only.
  await smoothScroll(page, 0, 600);
  await click(page, page.getByRole("link", { name: "Trade" }));
  await click(page, page.getByTestId("network-mainnet"));
  await page.getByTestId("market-row").first().waitFor({ timeout: 120_000 });
  await page.getByTestId("trade-disabled").waitFor({ timeout: 60_000 });
  await sleep(800);
  await rec.mark("mainnet");
  rec.info.banners = (await page.locator(".banner").allTextContents()).map((s) => s.replace(/\s+/g, " ").trim());
  await scrollTo(page, page.getByTestId("open"), 300, 1200);
  await glide(page, page.getByTestId("open"), { steps: 25, hover: 1200 });
  await rec.mark("mainnet-disabled", { note: await rec.box(page.getByTestId("trade-disabled")) });
  rec.info.tradeDisabled = await text(page.getByTestId("trade-disabled"));
  await sleep(4500);
  await rec.mark("end");
  await rec.stop();
  await browser.close();
}

main().catch((err) => { console.error(err); process.exit(1); });
