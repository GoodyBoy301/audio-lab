import { test, expect } from "@playwright/test";
test("local studio", async ({ page }) => {
  page.on("pageerror", (err) => console.error(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(msg.text());
  });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext({ sampleRate: 48000 }),
        osc = ctx.createOscillator(),
        output = ctx.createMediaStreamDestination();
      osc.connect(output);
      osc.start();
      await ctx.resume();
      return output.stream;
    };
  });
  let droppedRange = false;
  await page.route("**/assets/*.wav", (route) => {
    if (
      !droppedRange &&
      route.request().headers().range?.startsWith("bytes=4194304-")
    ) {
      droppedRange = true;
      return route.abort();
    }
    return route.continue();
  });
  await page.goto("http://localhost:5173");
  await expect(page.locator(".shade")).toHaveCount(0, { timeout: 30000 });
  await expect(page.locator(".notice")).toHaveCount(0);
  await expect(page.locator(".track")).toHaveCount(5);
  expect(droppedRange).toBe(true);
  const header = await page.locator(".track").first().boundingBox();
  const canvas = await page.locator("canvas").boundingBox();
  expect(header!.y).toBeCloseTo(canvas!.y + 34, 0);
  expect(header!.x + header!.width + 1).toBeCloseTo(canvas!.x, 0);
  await page.getByTitle("Play", { exact: true }).click();
  await page.waitForTimeout(550);
  await expect(page.locator(".master span").last()).not.toHaveText("−∞");
  await page.getByTitle("Pause").click();
  await page.keyboard.press("s");
  await expect(page.locator(".tools small")).toContainText("19.");
  await expect(page.locator(".saved")).toHaveText("Saved locally");
  await page.reload();
  await expect(page.locator(".track")).toHaveCount(5, { timeout: 15000 });
  await page.getByTitle("Record", { exact: true }).click();
  await expect(page.locator(".record.on")).toHaveCount(1);
  await page.waitForTimeout(700);
  await page.getByTitle("Stop", { exact: true }).click();
  await expect(page.locator(".track")).toHaveCount(6);
  await expect(page.locator(".shade")).toHaveCount(0);
  await expect(page.locator(".notice")).toHaveCount(0);
  await page.getByText("Preview 5s region").click();
  await expect(page.locator("audio")).toHaveAttribute("src", /wav/, {
    timeout: 45000,
  });
  await page.getByTitle("Close", { exact: true }).click();
  await page.getByText("Export", { exact: true }).click();
  await page.getByRole("button", { name: "Render master" }).click();
  await expect(page.getByText("Download WAV")).toBeVisible({ timeout: 45000 });
});
