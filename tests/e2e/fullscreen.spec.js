import { test, expect } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 620 }, deviceScaleFactor: 1.25 });

test("TV canvas fills the viewport through fullscreen and restore", async ({
  page,
}) => {
  await page.goto("/");
  const host = page.locator(".immersive-canvas");
  await expect(host).toHaveAttribute("data-scene-ready", "true", {
    timeout: 45000,
  });
  const toggle = page.getByRole("button", { name: "Fullscreen table" });
  await toggle.press("Enter");
  await page.waitForFunction(() => document.fullscreenElement !== null);

  // Headless Chromium enters fullscreen without changing its emulated viewport.
  const session = await page.context().newCDPSession(page);
  async function checkSize(width, height) {
    await session.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1.25,
      mobile: false,
    });
    await expect
      .poll(() => host.locator("canvas").boundingBox(), {
        timeout: 10000,
      })
      .toEqual({ x: 0, y: 0, width, height });
  }
  await checkSize(1280, 720);
  await toggle.press("Enter");
  await page.waitForFunction(() => document.fullscreenElement === null);
  await checkSize(1024, 640);
});
