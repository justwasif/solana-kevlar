import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const shots = resolve(process.cwd(), "../docs/screenshots");
mkdirSync(shots, { recursive: true });

async function failOnError(page: Page, previous: string | null, timeout: number): Promise<string> {
  const started = Date.now();
  let last = previous ?? "";
  while (Date.now() - started < timeout) {
    const errors = (await page.locator("p.error").allTextContents()).map((line) => line.trim()).filter(Boolean);
    if (errors.length > 0) throw new Error(errors.join("\n"));
    const sig = (await page.getByTestId("last-sig").textContent().catch(() => ""))?.trim() ?? "";
    if (sig && sig !== previous) return sig;
    last = sig;
    await page.waitForTimeout(500);
  }
  throw new Error(`timed out waiting for a new signature (last=${last})`);
}

test("fork wallet trades, then mainnet stays read-only", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("network-fork").click();
  await page.getByTestId("fork-dev-wallet").click();
  await expect(page.getByTestId("market-row").first()).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("usdc-balance")).toContainText(/[1-9]/, { timeout: 180_000 });

  await page.getByTestId("onboard").click();
  await expect(page.getByTestId("compliance")).toContainText("Compliance pass", { timeout: 120_000 });

  await page.getByTestId("deposit-amount").fill("1000");
  const beforeDeposit = (await page.getByTestId("last-sig").textContent())?.trim() ?? "";
  await page.getByTestId("deposit").click();
  await failOnError(page, beforeDeposit, 120_000);
  await expect(page.getByTestId("open")).toBeEnabled({ timeout: 60_000 });

  await page.locator('[data-testid="market-row"][data-symbol="SOL"]').click();
  await page.getByTestId("notional").fill("50");
  const beforeOpen = (await page.getByTestId("last-sig").textContent())?.trim() ?? "";
  await page.getByTestId("open").click();
  await failOnError(page, beforeOpen, 120_000);
  await page.screenshot({ path: resolve(shots, "trade-fork.png"), fullPage: true });

  await page.getByRole("link", { name: "Positions" }).click();
  const row = page.getByTestId("position-row").first();
  await expect(row.getByTestId("position-status")).toHaveText("open", { timeout: 60_000 });
  await page.screenshot({ path: resolve(shots, "positions.png"), fullPage: true });
  await expect(row.getByTestId("close")).toBeEnabled({ timeout: 30_000 });
  await row.getByTestId("close").click();
  await expect(row.getByTestId("position-status")).toHaveText("settled", { timeout: 120_000 });

  await page.getByRole("link", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-assets")).not.toHaveText("$0.00", { timeout: 60_000 });
  await page.screenshot({ path: resolve(shots, "vault.png"), fullPage: true });

  await page.getByRole("link", { name: "Wick replay" }).click();
  await page.getByLabel("Tenor").selectOption("7d");
  await expect(page.locator("svg")).toBeVisible({ timeout: 120_000 });
  await page.screenshot({ path: resolve(shots, "wick.png"), fullPage: true });

  await page.getByRole("link", { name: "Proof" }).click();
  await expect(page.getByRole("heading", { name: "Proof" })).toBeVisible();
  await page.screenshot({ path: resolve(shots, "proof.png"), fullPage: true });

  await page.getByRole("link", { name: "How it works" }).click();
  await expect(page.getByRole("heading", { name: "How it works" })).toBeVisible();
  await page.screenshot({ path: resolve(shots, "how.png"), fullPage: true });

  await page.getByRole("link", { name: "Trade" }).click();
  await page.getByTestId("network-mainnet").click();
  await expect(page.getByTestId("market-row").first()).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("open")).toBeDisabled();
  await expect(page.getByTestId("trade-disabled")).toBeVisible();
  await expect(page.locator('[data-testid="market-row"][data-symbol="SOL"]')).toBeVisible();
  await page.screenshot({ path: resolve(shots, "trade-mainnet.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: resolve(shots, "trade-mobile.png"), fullPage: true });
});
