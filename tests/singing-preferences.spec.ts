import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const xml = readFileSync(new URL("./fixtures/warmup.musicxml", import.meta.url), "utf8");

test("sets choir defaults and score-specific singing tracks", async ({ page }) => {
  const choir = { id: "concert-choir", name: "Concert Choir" };
  await page.route("**/api/catalog", (route) => route.fulfill({
    json: {
      scores: [{ id: "warmup", name: "Evening Warmup.musicxml", path: "Warmups/Evening Warmup.musicxml",
        format: "musicxml", ready: true, modifiedAt: null, size: null, groups: [choir] }],
      groups: [choir],
      error: null
    }
  }));
  await page.route("**/api/scores/warmup/musicxml", (route) =>
    route.fulfill({ contentType: "application/xml", body: xml }));
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Settings", exact: true }).click();

  const choirScope = page.getByLabel("Voice default choir");
  await expect(choirScope).toHaveValue("all");
  await expect(choirScope.locator("option")).toContainText(["All choirs", "Concert Choir"]);
  const voiceOptions = page.getByRole("group", { name: "Default singing voice" });
  await voiceOptions.getByRole("button", { name: "Alto", exact: true }).click();
  await expect(voiceOptions.getByRole("button", { name: "Alto", exact: true })).toHaveAttribute("aria-pressed", "true");

  await choirScope.selectOption("concert-choir");
  await expect(page.getByText("This choir is using the All choirs default.")).toBeVisible();
  await expect(voiceOptions.getByRole("button", { name: "Alto", exact: true })).toHaveAttribute("aria-pressed", "true");
  await voiceOptions.getByRole("button", { name: "Bass", exact: true }).click();
  await expect(page.getByText("This choir has its own voice default.")).toBeVisible();
  await expect(voiceOptions.getByRole("button", { name: "Bass", exact: true })).toHaveAttribute("aria-pressed", "true");

  const scoreOptions = page.getByRole("group", { name: "Tracks for this score" });
  const tracks = scoreOptions.getByRole("group", { name: "Tracks to sing" });
  const altoTrack = tracks.getByRole("button", { name: "Alt", exact: true });
  const sopranoTrack = tracks.getByRole("button", { name: "Sopran", exact: true });
  await expect(altoTrack).toHaveAttribute("aria-pressed", "false");
  await sopranoTrack.click();
  await expect(sopranoTrack).toHaveAttribute("aria-pressed", "true");
  await expect(altoTrack).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".singing-part-highlight")).toHaveCount(1);

  await page.reload();
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const persistedOptions = page.getByRole("group", { name: "Tracks for this score" });
  const persistedTracks = persistedOptions.getByRole("group", { name: "Tracks to sing" });
  await expect(persistedTracks.getByRole("button", { name: "Sopran", exact: true })).toHaveAttribute("aria-pressed", "true");
  await persistedOptions.getByRole("button", { name: /Use Concert Choir default/ }).click();
  await expect(persistedTracks.getByRole("button", { name: "Sopran", exact: true })).toHaveAttribute("aria-pressed", "false");
});
