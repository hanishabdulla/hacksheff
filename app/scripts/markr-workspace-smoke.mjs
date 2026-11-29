import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ||
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const context = await browser.newContext({
  viewport: { width: 1366, height: 1024 },
  colorScheme: "dark",
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const base = process.env.BASE_URL || "http://localhost:5175";
const dir = fileURLToPath(
  new URL("../artifacts/browser/markr", import.meta.url),
);
await mkdir(dir, { recursive: true });
const state = () => page.evaluate(() => window.__pearceCopilot.getState());
async function appearance(value) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByLabel("Appearance", { exact: true }).selectOption(value);
  await page.keyboard.press("Escape");
}
try {
  await page.goto(`${base}/?pearce=1`);
  await page.locator(".markr-workspace").waitFor();
  await page.waitForFunction(
    () => window.__pearceCopilot?.getState().partCount === 23,
  );
  assert.equal(
    await page.locator(".markr-workspace").getAttribute("data-theme"),
    "dark",
  );
  assert.equal((await state()).renderMode, "graphite");
  assert.equal(
    await page.getByRole("switch", { name: "Share view with AI" }).count(),
    0,
  );
  await page.screenshot({ path: `${dir}/arrival-dark.png` });
  await appearance("light");
  await page.waitForFunction(
    () => window.__pearceCopilot.getState().renderMode === "paper",
  );
  assert.equal(
    await page.locator(".markr-workspace").getAttribute("data-theme"),
    "light",
  );
  await page.screenshot({ path: `${dir}/arrival-light.png` });
  console.log(
    "Light palette:",
    await page
      .locator(".markr-back")
      .evaluate((e) => ({
        background: getComputedStyle(e).backgroundColor,
        ink: getComputedStyle(e).color,
        pill: getComputedStyle(e).getPropertyValue("--cp-bg"),
      })),
  );
  await page.reload();
  await page.waitForFunction(
    () => window.__pearceCopilot?.getState().partCount === 23,
  );
  assert.equal(
    await page.locator(".markr-workspace").getAttribute("data-theme"),
    "light",
  );
  await appearance("system");
  await page.waitForFunction(
    () => window.__pearceCopilot.getState().renderMode === "graphite",
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => window.__pearceCopilot.getState().renderMode === "paper");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => window.__pearceCopilot.getState().renderMode === "graphite");
  await page
    .getByRole("button", { name: "Display style", exact: true })
    .click();
  await page.getByRole("button", { name: "Machined", exact: true }).click();
  await page.keyboard.press("Escape");
  await appearance("light");
  assert.equal(
    (await state()).renderMode,
    "machined",
    "Explicit material survives theme choice",
  );
  await appearance("dark");
  await page
    .getByRole("button", { name: "Display style", exact: true })
    .click();
  await page.getByRole("button", { name: "Graphite", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Explode", exact: true }).click();
  await page.waitForFunction(() => window.__pearceCopilot.getState().explodeFactor > .5);
  await page.getByRole("button", { name: "Explode", exact: true }).click();
  await page.waitForFunction(() => window.__pearceCopilot.getState().explodeFactor < .05);
  await page.getByRole("button", { name: "Parts", exact: true }).click();
  await page
    .locator(".pearce-part-row")
    .filter({ hasText: "Left Piston" })
    .click();
  await page
    .getByRole("heading", { name: "Left Piston", exact: true })
    .waitFor();
  await page.getByText("Mapping verified", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Isolate", exact: true })
    .last()
    .click();
  assert.equal((await state()).visiblePartIds.length, 1);
  await page.screenshot({ path: `${dir}/inspect-dark.png` });
  await page.getByRole("button", { name: "Close parts", exact: true }).click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await page
    .getByRole("button", { name: "Break it down", exact: true })
    .click();
  await page.getByRole("region", { name: "Narration", exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Next tour step", exact: true })
    .click();
  await page.waitForFunction(
    () =>
      Math.abs(window.__pearceCopilot.getState().explodeFactor - 0.45) < 0.05,
  );
  await page.screenshot({ path: `${dir}/tour-dark.png` });
  await page
    .locator(".pearce-gl-canvas")
    .click({ position: { x: 650, y: 400 } });
  await page.getByText("Paused — Shall I carry on?", { exact: true }).waitFor();
  assert.equal(
    await page.locator(".markr-primary").count(),
    1,
    "Interruption owns the one primary action",
  );
  await page.screenshot({ path: `${dir}/interrupted-dark.png` });
  await page.getByRole("button", { name: "Carry on", exact: true }).click();
  await page
    .getByRole("button", { name: "Stop guided tour", exact: true })
    .click();
  await context.setOffline(true);
  await page.getByText("Off the grid", { exact: true }).waitFor();
  assert.equal(
    await page.locator(".markr-workspace").getAttribute("data-theme"),
    "dark",
  );
  await page.getByRole("button", { name: "Explode 65%", exact: true }).click();
  await page.waitForFunction(
    () =>
      Math.abs(window.__pearceCopilot.getState().explodeFactor - 0.65) < 0.05,
  );
  await page.screenshot({ path: `${dir}/offline-dark.png` });
  await context.setOffline(false);
  await page.getByRole("button", { name: "Rebuild", exact: true }).click();
  await page.getByRole("region", { name: "Reassembly challenge" }).waitFor();
  await page.screenshot({ path: `${dir}/rebuild-dark.png` });
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await page.route("**/api/live-token", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: '{"error":"Voice unavailable"}',
    }),
  );
  await page
    .getByRole("button", { name: "Talk to markr", exact: false })
    .click();
  await page.locator(".live3d-bar.status-error").waitFor();
  await page.getByRole("button", { name: "Try again", exact: true }).waitFor();
  await page.screenshot({ path: `${dir}/voice-error-dark.png` });
  await page
    .getByRole("button", { name: "End live voice session", exact: true })
    .click();
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const bounds = await page.locator(".markr-start-controls").boundingBox();
    assert.ok(
      bounds.x >= 0 && bounds.x + bounds.width <= viewport.width,
      "Dock fits viewport",
    );
    await page.screenshot({ path: `${dir}/arrival-${viewport.width}.png` });
  }
  await page.getByRole("button", { name: "Close viewer", exact: true }).click();
  await page.locator(".markr-workspace").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS: themes, persistence, material choice, inspector, tour, interruption, offline, rebuild, voice errors, responsive layout, notebook return",
  );
} finally {
  await browser.close();
}
