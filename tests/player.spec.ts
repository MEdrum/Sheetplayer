import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const xml = readFileSync(new URL("./fixtures/warmup.musicxml", import.meta.url), "utf8");
const analyzed = { offsetMs: 0, gain: 1, fits: { original: .8, speed: null, warp: null },
  preferred: "original", available: { speed: false, warp: false } };

async function catalog(page: Page, stems = false, recordingName?: string) {
  await page.route("**/api/catalog", (route) => route.fulfill({
    json: { scores: [{ id: "warmup", name: "Evening Warmup.musicxml", path: "Warmups/Evening Warmup.musicxml",
      format: "musicxml", ready: true, modifiedAt: null, size: null,
      audioTracks: stems ? { alto: "/api/scores/warmup/audio/alto" } : {},
      audioOptions: recordingName ? [{ name: recordingName, url: "/api/scores/warmup/audio/alto" }] : undefined }], error: null }
  }));
  if (stems) await page.route("**/api/scores/warmup/timing", (route) => route.fulfill({ json: {
    scoreAdvance: null, recordings: { "/api/scores/warmup/audio/alto": 0 },
    alignments: { "/api/scores/warmup/audio/alto": analyzed }
  } }));
  await page.route("**/api/scores/warmup/musicxml", (route) => route.fulfill({ contentType: "application/xml", body: xml }));
}

test("finds a score, opens a shared address and recovers from a score request error", async ({ page }) => {
  await catalog(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Scores" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Score player" })).toHaveCount(0);
  const search = page.getByRole("searchbox", { name: "Filter scores" });
  await expect(page.getByRole("button", { name: /Evening Warmup/ })).toBeVisible();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await search.fill("warmup");
  await page.keyboard.press("/");
  await page.keyboard.type("unknown");
  await expect(search).toHaveValue("unknown");
  await expect(page.getByText("No matching scores.")).toBeVisible();
  await search.fill("warmup");
  await page.getByRole("button", { name: /Evening Warmup/ }).click();
  await expect(page).toHaveURL(/[?&]score=warmup/);
  await expect(page.getByRole("heading", { name: "Evening Warmup" })).toBeFocused();
  await page.getByLabel("Sheet music", { exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByLabel("Sheet music", { exact: true }).locator("svg").first()).toBeVisible({ timeout: 15000 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Evening Warmup" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Score catalog" })).toHaveCount(0);
  await page.getByRole("button", { name: "Scores", exact: true }).click();
  await page.route("**/api/scores/warmup/musicxml", (route) => route.fulfill({ status: 503, json: { message: "Conversion temporarily unavailable." } }), { times: 1 });
  await page.getByRole("button", { name: /Evening Warmup/ }).click();
  await expect(page.getByRole("alert")).toHaveText("Conversion temporarily unavailable.");
  await page.getByRole("button", { name: "Retry score" }).click();
  await page.getByLabel("Sheet music", { exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByLabel("Sheet music", { exact: true }).locator("svg").first()).toBeVisible({ timeout: 15000 });
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("button", { name: /Evening Warmup/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Score player" })).toHaveCount(0);
});

test("opens the singing voice settings from Home setup", async ({ page }) => {
  await catalog(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Choose my singing voice", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My singing voice" })).toBeFocused();
  await expect(page.getByRole("group", { name: "Default singing voice" })).toBeVisible();
});

test("uses browser history and keeps a score open on the first Back", async ({ page }) => {
  await catalog(page);
  await page.route("**/api/scores/warmup/musicxml", (route) =>
    route.fulfill({ status: 503, json: { message: "Notation unavailable in this navigation test." } }));
  await page.goto("/");
  const score = page.getByRole("button", { name: /Evening Warmup/ });
  const heading = page.getByRole("heading", { name: "Evening Warmup" });
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await score.click();
  await expect(page).toHaveURL("/?score=warmup");
  await expect(heading).toBeFocused();
  const historyLength = await page.evaluate(() => history.length);
  await page.reload();
  await expect(heading).toBeFocused();
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  await settings.click();
  await expect(settings).toHaveAttribute("aria-expanded", "true");
  await page.goBack();
  await expect(page).toHaveURL("/?score=warmup");
  await expect(heading).toBeVisible();
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  await settings.click();
  await expect(settings).toHaveAttribute("aria-expanded", "true");
  await page.goBack();
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  await expect(heading).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(score).toBeVisible();
  await expect(heading).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL("/?score=warmup");
  await expect(heading).toBeVisible();
  await page.getByRole("link", { name: "Sheetplayer", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(score).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/?score=warmup");
  await expect(heading).toBeVisible();
});

test("rehearses one voice at a slower tempo, looping a measure", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await expect(page.getByLabel("Follow")).toBeHidden();
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Show").selectOption({ label: "Alt" });
  const mixer = page.getByRole("button", { name: "Voice mixer", exact: true });
  await expect(page.locator(".transport-buttons").getByRole("button", { name: "Voice mixer" })).toBeVisible();
  await expect(mixer.locator("svg")).toBeVisible();
  await mixer.click();
  await expect(page.getByRole("region", { name: "Voice mixer" })).toBeVisible();
  const focus = page.getByRole("button", { name: "Focus Alt" });
  const mute = page.getByRole("button", { name: "Mute Sopran" });
  await focus.click();
  await mute.click();
  const solo = page.getByRole("button", { name: "Solo Alt" });
  await solo.click();
  await expect(solo).toHaveAttribute("aria-pressed", "true");
  await expect(focus).toHaveAttribute("aria-pressed", "true");
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("link", { name: "Download MIDI" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy link" })).toHaveCount(0);
  await page.getByLabel("Speed").selectOption({ label: "75%" });
  await expect(page.getByLabel("Speed")).toHaveValue("0.75");
  const score = page.getByLabel("Sheet music", { exact: true });
  const surface = score.locator(".at-surface");
  const initialSurface = (await surface.boundingBox())!;
  const initialViewport = await page.evaluate(() => window.innerWidth);
  await expect(page.getByRole("button", { name: "Go", exact: true })).toBeVisible();
  await expect(page.getByLabel("Follow")).toBeVisible();
  await page.keyboard.press("Control+Equal");
  await expect.poll(async () => (await surface.boundingBox())!.width).toBeGreaterThan(initialSurface.width);
  expect(await page.evaluate(() => window.innerWidth)).toBe(initialViewport);
  await page.keyboard.press("Control+Minus");
  await expect.poll(async () => (await surface.boundingBox())!.width).toBeCloseTo(initialSurface.width, -1);
  expect(await page.evaluate(() => window.innerWidth)).toBe(initialViewport);
  for (let step = 0; step < 12; step++) await page.keyboard.press("Control+Minus");
  await expect.poll(async () => (await surface.boundingBox())!.width).toBeLessThan(initialSurface.width);
  expect(await page.evaluate(() => window.innerWidth)).toBe(initialViewport);
  await page.keyboard.press("Control+0");
  await expect(page.getByLabel("Show")).toBeVisible();
  await page.getByLabel("Follow").selectOption("off");
  await page.getByLabel("Follow").selectOption("regular");
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await expect(page.getByRole("button", { name: "Go", exact: true })).toBeVisible();
  await expect(page.getByLabel("Follow")).toBeHidden();
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await expect(page.getByRole("button", { name: "Go", exact: true })).toBeVisible();
  await page.getByLabel("Follow").selectOption("smooth");
  const beforeWheelZoom = (await surface.boundingBox())!.width;
  await score.evaluate((host) => host.dispatchEvent(new WheelEvent("wheel", {
    deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true
  })));
  await expect.poll(async () => (await surface.boundingBox())!.width).toBeGreaterThan(beforeWheelZoom);
  expect(await page.evaluate(() => window.innerWidth)).toBe(initialViewport);
  await page.keyboard.press("Control+0");
  await page.getByLabel("Follow").selectOption("regular");
  for (const label of ["Metronome", "Continuous staff"]) {
    await page.getByRole("button", { name: label === "Metronome" ? "Practice tools" : "Score view", exact: true }).click();
    const control = page.getByRole("button", { name: label, exact: true });
    const initial = await control.getAttribute("aria-pressed");
    await control.click();
    await expect(control).toHaveAttribute("aria-pressed", initial === "true" ? "false" : "true");
    await control.click();
  }
  await page.getByRole("button", { name: "Practice tools", exact: true }).click();
  await page.getByLabel("Transpose").selectOption({ label: "+2" });
  await page.getByLabel("Transpose").selectOption({ label: "0" });
  await page.getByRole("button", { name: "Practice tools", exact: true }).click();
  await page.getByLabel("Measure", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect.poll(async () => Number(await page.getByRole("slider", { name: "Playback position" }).inputValue())).toBeCloseTo(2, 1);
  await page.getByRole("button", { name: "Loop", exact: true }).click();
  await page.getByRole("button", { name: "Loop current measure" }).click();
  await expect(page.getByRole("group", { name: "Start of loop" })).toContainText("Start · Measure 2");
  await expect(page.getByRole("group", { name: "End of loop" })).toContainText("End · Measure 2");
  await expect(page.getByRole("button", { name: "Loop", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect.poll(async () => Number(await page.getByRole("slider", { name: "Playback position" }).inputValue())).toBeGreaterThan(2);
  await page.waitForTimeout(2800);
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  expect(Number(await page.getByRole("slider", { name: "Playback position" }).inputValue())).toBeLessThan(4.2);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(play).toBeVisible();
  await page.getByRole("button", { name: "Turn loop off" }).click();
  await expect(page.getByRole("button", { name: "Loop", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("pinches to zoom only the score on mobile", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile");
  await catalog(page);
  await page.goto("/?score=warmup");
  const score = page.getByLabel("Sheet music", { exact: true });
  const surface = score.locator(".at-surface");
  await expect(surface).toBeVisible({ timeout: 15000 });
  await expect(surface.locator("svg").first()).toBeVisible();
  const bounds = (await score.boundingBox())!;
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const browserScale = await page.evaluate(() => window.visualViewport?.scale ?? 1);
  const touchPoints = (distance: number) => [
    { x: centerX - distance / 2, y: centerY, id: 1 },
    { x: centerX + distance / 2, y: centerY, id: 2 }
  ];
  const cdp = await page.context().newCDPSession(page);
  const initialWidth = (await surface.boundingBox())!.width;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchPoints(60) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchPoints(100) });
  await expect(page.locator(".score-zoom-preview-label")).toBeVisible();
  // Holding a pinch still should preserve the live preview until the gesture ends.
  await page.waitForTimeout(200);
  await expect(surface).toHaveClass(/notation-zoom-preview/);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.locator(".score-zoom-preview-label")).toBeHidden();
  await expect(surface.locator("svg").first()).toBeVisible();
  expect(await score.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await expect.poll(async () => (await surface.boundingBox())!.width).toBeGreaterThan(initialWidth);
  expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(browserScale);
  const zoomedInWidth = (await surface.boundingBox())!.width;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchPoints(100) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchPoints(40) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.locator(".score-zoom-preview-label")).toBeHidden();
  await expect.poll(async () => (await surface.boundingBox())!.width).toBeLessThan(zoomedInWidth);
  expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(browserScale);
});

test("keeps Space on playback, exposes button shortcuts and remembers follow in the tab", async ({ page }, testInfo) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  const follow = page.getByLabel("Follow");
  const play = page.getByRole("button", { name: "Play", exact: true });
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  const view = page.getByRole("button", { name: "Score view", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.keyboard.press("Shift+v");
  await expect(follow).toBeFocused();
  await expect(follow).toHaveValue("smooth");
  await follow.blur();
  await page.keyboard.press("Shift+t");
  await expect(page.locator('select[data-field="speed"]')).toBeFocused();
  await page.locator('select[data-field="speed"]').blur();
  await page.keyboard.press("Shift+v");
  await expect(follow).toBeFocused();
  await view.focus();
  await expect(view).toBeFocused();
  await page.keyboard.press("Space");
  await expect(pause).toBeVisible();
  await expect(view).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(play).toBeVisible();
  await expect(view).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("p");
  const target = page.getByRole("button", { name: "Practice tools", exact: true });
  await expect(target.locator("kbd")).toHaveText("P");
  await expect(target).toHaveAttribute("aria-expanded", "true");
  await expect(view).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("c");
  await expect(page.getByRole("button", { name: "Count-in", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("c");
  await page.keyboard.press("Alt+m");
  await expect(page.getByRole("button", { name: "Voice mixer", exact: true }).locator("kbd")).toHaveText("⌥+M");
  const mute = page.getByRole("button", { name: "Mute Alt", exact: true });
  await expect(mute).toBeVisible();
  await page.keyboard.press("Shift+m");
  await expect(page.getByRole("dialog", { name: "Mute voices" })).toBeVisible();
  await page.keyboard.press("Shift+f");
  await expect(page.getByRole("dialog", { name: "Focus voices" })).toBeVisible();
  await page.keyboard.press("Shift+f");
  await expect(page.getByRole("dialog", { name: "Focus voices" })).toBeHidden();

  for (const [action, key, label] of [["Mute", "m", "Mute voices"], ["Solo", "s", "Solo parts"], ["Focus", "f", "Focus voices"]]) {
    const voiceButton = page.locator('.voice-strip button[aria-label="' + action + ' Alt"]');
    await expect(voiceButton.locator("kbd")).toHaveCount(0);
    await page.keyboard.press("Shift+" + key);
    const chooser = page.getByRole("dialog", { name: label });
    await expect(chooser).toBeVisible();
    await expect(chooser.getByRole("button")).toHaveCount(2);
    const altoChoice = chooser.getByRole("button", { name: "Alt", exact: true });
    const hint = chooser.getByText(/Changes apply immediately/);
    if (testInfo.project.name === "mobile") {
      await expect(hint).toBeHidden();
      await expect(altoChoice.locator("kbd").first()).toBeHidden();
    } else {
      await expect(hint).toBeVisible();
      await expect(altoChoice.locator("kbd")).toHaveText(["A", "2"]);
    }
    await page.keyboard.press("a");
    await expect(altoChoice).toHaveAttribute("aria-pressed", "true");
    await expect(voiceButton).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Shift+" + key);
    await expect(chooser).toBeHidden();
    await page.keyboard.press("Shift+" + key);
    await expect(chooser).toBeVisible();
    await expect(chooser.getByRole("heading")).toBeFocused();
    await page.keyboard.press("2");
    await expect(altoChoice).toHaveAttribute("aria-pressed", "false", { timeout: 1500 });
    await page.keyboard.press("Escape");
    await expect(voiceButton).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Shift+" + key);
    await expect(chooser).toBeVisible();
    await altoChoice.click();
    await expect(voiceButton).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Enter");
    await expect(chooser).toBeHidden();
    await page.keyboard.press("Shift+" + key);
    await expect(chooser).toBeVisible();
    await page.mouse.click(3, 3);
    await expect(chooser).toBeHidden();
  }
  await page.keyboard.press("Alt+m");
  await page.keyboard.press("l");
  const end = page.getByRole("group", { name: "End of loop" });
  await expect(end).toContainText("Measure 3");
  await page.keyboard.down("o");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.up("o");
  await expect(end).toContainText("Measure 2");
  await page.keyboard.press("?");
  await expect(page.getByRole("button", { name: "Reset defaults" }).locator("kbd")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change shortcut for Practice tools" }).locator("kbd")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Playback", exact: true })
    .getByRole("button", { name: "Change shortcut for Count-in" })).toHaveText(/^C/);
  await page.getByRole("button", { name: "Change shortcut for Practice tools", exact: true }).click();
  await page.keyboard.press("l");
  await expect(page.getByRole("alert")).toContainText("conflicts");
  await page.keyboard.press("t");
  await expect(page.getByRole("button", { name: "Change shortcut for Practice tools", exact: true })).toHaveText(/^T/);
  const symbols = page.getByRole("button", { name: "Show shortcut symbols" });
  await page.keyboard.press("Shift+k");
  await expect(symbols).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(target.locator("kbd")).toHaveText("T");
  await expect(target.locator("kbd")).toBeHidden();
  await page.keyboard.press("t");
  await expect(target).toHaveAttribute("aria-expanded", "false");
  await view.click();
  await follow.selectOption("off");
  await page.reload();
  await expect(follow).toHaveValue("off");
  await expect(page.locator(".app")).toHaveClass(/hide-shortcut-symbols/);
  await page.keyboard.press("t");
  await expect(target).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("?");
  await expect(symbols).toHaveAttribute("aria-pressed", "false");
  await symbols.press("Enter");
  await expect(symbols).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator(".app")).not.toHaveClass(/hide-shortcut-symbols/);
  await page.getByRole("button", { name: "Scores", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "Filter scores" });
  await search.pressSequentially("evening warmup");
  await expect(search).toHaveValue("evening warmup");
});

test("reveals the requested measure while playback is paused", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  const score = page.getByLabel("Sheet music", { exact: true });
  const centeringError = () => score.evaluate((host) => {
    const surface = host.querySelector(".at-surface")?.getBoundingClientRect();
    if (!surface || surface.height === 0 || surface.height >= host.clientHeight) return Infinity;
    const midpoint = host.getBoundingClientRect().top + host.clientTop + host.clientHeight / 2;
    return Math.abs(surface.top + surface.height / 2 - midpoint);
  });
  await expect.poll(centeringError).toBeLessThan(2);
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Follow").selectOption("off");
  await page.getByRole("button", { name: "Continuous staff", exact: true }).click();
  await expect.poll(centeringError).toBeLessThan(2);
  const surface = score.locator(".at-surface");
  const initialWidth = (await surface.boundingBox())!.width;
  await page.keyboard.press("Control+Equal");
  await expect.poll(async () => (await surface.boundingBox())!.width).toBeGreaterThan(initialWidth);
  await page.keyboard.press("Control+0");
  // Narrow the notation pane so the last measure is offscreen on both layouts.
  await score.evaluate((element) => { element.style.maxWidth = "200px"; });
  const before = await score.evaluate((element) => element.scrollLeft);
  const measure = page.getByLabel("Measure", { exact: true });
  await page.getByRole("button", { name: "Score view", exact: true }).focus();
  await page.keyboard.press("g");
  await expect(measure).toBeFocused();
  await page.keyboard.type("2");
  await expect(measure).toHaveValue("2");
  await measure.blur();
  await measure.click();
  await page.keyboard.type("3");
  await expect(measure).toHaveValue("3");
  await measure.press("Enter");
  await expect(measure).toBeVisible();
  await expect(measure).not.toBeFocused();
  await expect(page.getByRole("button", { name: "Score view", exact: true })).toBeFocused();
  await expect(page.getByRole("slider", { name: "Playback position" })).toHaveValue("4");
  await expect(measure).toHaveValue("3");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(measure).toHaveValue("2");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(measure).toHaveValue("3");
  await expect.poll(() => score.evaluate((element) => element.scrollLeft)).toBeGreaterThan(before);
  const scrub = page.getByRole("slider", { name: "Playback position" });
  const scrollLeft = () => score.evaluate((element) => element.scrollLeft);
  const endScroll = await scrollLeft();
  await scrub.fill("0");
  await expect(measure).toHaveValue("1");
  await expect.poll(scrollLeft).toBeLessThan(endScroll - 20);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(2);
  await expect(measure).toHaveValue("2");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await scrub.fill("0");
  const startScroll = await scrollLeft();
  await scrub.fill("4");
  await expect(measure).toHaveValue("3");
  await expect.poll(scrollLeft).toBeGreaterThan(startScroll + 20);
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Follow").selectOption("smooth");
  await scrub.fill("0");
  await expect.poll(scrollLeft).toBeLessThan(endScroll - 20);
  const smoothStart = await scrollLeft();
  await scrub.fill("4");
  await expect.poll(scrollLeft).toBeGreaterThan(smoothStart + 20);
  await expect.poll(() => score.evaluate((element) => {
    const pane = element.getBoundingClientRect();
    const cursor = element.querySelector(".at-cursor-beat")?.getBoundingClientRect();
    return !!cursor && cursor.left >= pane.left && cursor.right <= pane.right;
  })).toBe(true);
});

test("pairs independent browser profiles, synchronizes edits and unlinks", async ({ page, browser }) => {
  const otherContext = await browser.newContext();
  try {
    await page.goto("/");
    const other = await otherContext.newPage();
    await other.goto("/");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Generate pairing code" }).click();
    const code = page.getByLabel("One-time code");
    await expect(code).not.toHaveValue("");
    await other.getByRole("button", { name: "Settings", exact: true }).click();
    await other.getByLabel("Pairing code", { exact: true }).fill(await code.inputValue());
    await other.getByRole("button", { name: "Link this device" }).click();
    await expect(other.getByText("Settings are now linked.")).toBeVisible();
    await other.request.patch("/api/settings", { data: { tempo: 85 } });
    expect((await (await page.request.get("/api/settings")).json()).tempo).toBe(85);
    await other.getByRole("button", { name: "Unlink" }).click();
    await expect(other.getByRole("button", { name: "Unlink" })).toHaveCount(0);
    expect((await (await page.request.get("/api/settings")).json()).tempo).toBe(100);
    expect((await (await other.request.get("/api/settings")).json()).tempo).toBe(85);
  } finally {
    await otherContext.close();
  }
});

test("exposes the PWA manifest and service worker", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest.display).toBe("standalone");
  for (const size of [192, 512]) {
    const icon = manifest.icons.find(({ sizes }: { sizes: string }) => sizes === size + "x" + size);
    const png = await (await request.get(icon.src)).body();
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
  }
  expect((await request.get("/sw.js")).ok()).toBe(true);
});

function toneWave(seconds: number): Buffer {
  const rate = 8000;
  const samples = seconds * rate;
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 392 / rate) * 4000), 44 + i * 2);
  return data;
}

test("keeps the live engine and handles system media controls with a passive silent track", async ({ page }) => {
  await catalog(page);
  await page.addInitScript(() => {
    const actions = new Map<MediaSessionAction, MediaSessionActionHandler>();
    Object.assign(window, { liveActions: actions });
    if (navigator.mediaSession) navigator.mediaSession.setActionHandler = (action, handler) => {
      if (handler) actions.set(action, handler);
      else actions.delete(action);
    };
    const play = HTMLMediaElement.prototype.play;
    let nativeMixStarts = 0;
    let keeperStarts = 0;
    Object.defineProperties(window, {
      nativeMixStarts: { get: () => nativeMixStarts }, keeperStarts: { get: () => keeperStarts }
    });
    HTMLMediaElement.prototype.play = function () {
      if (this.hasAttribute("data-sheetplayer-keepalive")) keeperStarts++;
      else if (this.src.startsWith("blob:")) nativeMixStarts++;
      return play.call(this);
    };
  });

  const systemAction = (action: MediaSessionAction, seekTime?: number) => page.evaluate(({ action, seekTime }) => {
    const handler = (window as Window & { liveActions?: Map<MediaSessionAction, MediaSessionActionHandler> }).liveActions?.get(action);
    if (!handler) throw new Error("Missing live media action " + action);
    handler({ action, seekTime });
  }, { action, seekTime });

  await page.goto("/?score=warmup");
  await expect(page).toHaveTitle("Evening Warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  const position = page.getByRole("slider", { name: "Playback position" });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await play.click();
  await expect(pause).toBeEnabled();
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(.4);
  expect(await page.evaluate(() => Reflect.get(window, "keeperStarts"))).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await systemAction("pause");
  await expect(play).toBeEnabled();
  const stoppedAt = Number(await position.inputValue());
  expect(stoppedAt).toBeGreaterThan(0);
  await systemAction("seekto", 2);
  await expect(position).toHaveValue("2");
  await systemAction("play");
  await expect(pause).toBeEnabled();
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(2.2);
  expect(await page.evaluate(() => Reflect.get(window, "nativeMixStarts"))).toBe(0);
  expect(await page.evaluate(() => navigator.mediaSession?.metadata?.title)).toBe("Evening Warmup");
});

test("changes Background listening while the score keeps playing", async ({ page }) => {
  await catalog(page);
  await page.route("**/api/scores/warmup/musicxml", (route) => route.fulfill({
    contentType: "application/xml", body: xml.replace('tempo="120"', 'tempo="60"')
  }));
  await page.addInitScript(() => {
    const blobs = new Map<string, Blob>();
    const createUrl = URL.createObjectURL;
    URL.createObjectURL = (value) => {
      const url = createUrl.call(URL, value);
      if (value instanceof Blob) blobs.set(url, value);
      return url;
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.src.startsWith("blob:") || this.hasAttribute("data-sheetplayer-keepalive")) return play.call(this);
      const audio = this;
      Object.assign(window, { switchingMix: audio, switchingMixBlob: blobs.get(audio.src) });
      return new Promise<void>((resolve, reject) => {
        Object.assign(window, { startSwitchingMix: () => { void play.call(audio).then(resolve, reject); } });
      });
    };
  });

  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  const position = page.getByRole("slider", { name: "Playback position" });
  const readPosition = async () => Number(await position.inputValue());
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.getByLabel("Speed").selectOption({ label: "50%" });
  await play.click();
  await expect(pause).toBeEnabled();
  await expect.poll(readPosition).toBeGreaterThan(.3);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const background = page.getByRole("button", { name: "Background listening", exact: true });
  await background.click();
  await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, "startSwitchingMix"))).toBe("function");
  const before = await readPosition();
  await expect.poll(readPosition).toBeGreaterThan(before + .1);
  await expect(pause).toBeEnabled();
  await page.evaluate(() => Reflect.get(window, "startSwitchingMix")());
  await expect.poll(() => page.evaluate(() => {
    const mix = Reflect.get(window, "switchingMix") as HTMLAudioElement | undefined;
    return Boolean(mix && !mix.paused && !mix.muted);
  })).toBe(true);
  await expect(pause).toBeEnabled();
  const nativePosition = await readPosition();
  expect(nativePosition).toBeGreaterThan(before);
  await background.click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "switchingMix")?.paused)).toBe(true);
  await expect(pause).toBeEnabled();
  await expect.poll(readPosition).toBeGreaterThan(nativePosition + .15);

  await page.evaluate(() => {
    Reflect.set(window, "firstMixBlob", Reflect.get(window, "switchingMixBlob"));
    Reflect.deleteProperty(window, "startSwitchingMix");
  });
  await background.click();
  await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, "startSwitchingMix"))).toBe("function");
  expect(await page.evaluate(() => {
    const first = Reflect.get(window, "firstMixBlob");
    return first instanceof Blob && first === Reflect.get(window, "switchingMixBlob");
  })).toBe(true);
  await page.evaluate(() => Reflect.get(window, "startSwitchingMix")());
  await expect.poll(() => page.evaluate(() => {
    const mix = Reflect.get(window, "switchingMix") as HTMLAudioElement | undefined;
    return Boolean(mix && !mix.paused && !mix.muted);
  })).toBe(true);
  await expect(pause).toBeEnabled();
  await pause.click();
  await expect(play).toBeEnabled();
});

test("keeps a native rehearsal mix playing while hidden and restores the score position", async ({ page }) => {
  await catalog(page, true);
  await page.route("**/api/scores/warmup/audio/alto", (route) =>
    route.fulfill({ contentType: "audio/wav", body: toneWave(6) }));
  await page.addInitScript(() => {
    const actions = new Map<MediaSessionAction, MediaSessionActionHandler>();
    Object.assign(window, { nativeActions: actions });
    if (navigator.mediaSession) navigator.mediaSession.setActionHandler = (action, handler) => {
      if (handler) actions.set(action, handler);
      else actions.delete(action);
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.startsWith("blob:")) Object.assign(window, { listeningMedia: this });
      return play.call(this);
    };
  });
  const media = () => page.evaluate(() => {
    const audio = (window as Window & { listeningMedia?: HTMLAudioElement }).listeningMedia;
    return audio && { time: audio.currentTime, src: audio.src, paused: audio.paused, loop: audio.loop, duration: audio.duration };
  });

  const nativeAction = (action: MediaSessionAction) => page.evaluate((action) => {
    const handler = (window as Window & { nativeActions?: Map<MediaSessionAction, MediaSessionActionHandler> }).nativeActions?.get(action);
    if (!handler) throw new Error("Missing native action: " + action);
    handler({ action });
  }, action);

  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  await page.getByRole("button", { name: "Background listening" }).click();
  await settings.click();
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  await page.getByLabel("Alt audio source").selectOption({ label: "TeachMe" });
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Measure", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  const position = page.getByRole("slider", { name: "Playback position" });
  await expect(position).toHaveValue("2");
  await page.getByRole("button", { name: "Loop", exact: true }).click();
  await page.getByRole("button", { name: "Loop current measure" }).click();
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  await expect(pause).toBeVisible({ timeout: 20000 });
  await expect.poll(async () => (await media())?.duration).toBeGreaterThan(2);
  const before = (await media())!;
  const signal = await page.evaluate(async ({ src, offset }) => {
    const wave = new DataView(await (await fetch(src)).arrayBuffer());
    let peak = 0;
    let sine = 0;
    let cosine = 0;
    const rate = wave.getUint32(24, true);
    const firstSample = 44 + Math.round(offset * rate) * 2;
    for (let i = firstSample; i < Math.min(wave.byteLength, firstSample + rate * 2); i += 2) {
      peak = Math.max(peak, Math.abs(wave.getInt16(i, true)));
    }
    for (let i = 0; i < rate; i++) {
      const sample = wave.getInt16(firstSample + 2 * i, true);
      const phase = i * 2 * Math.PI * 392 / rate;
      sine += sample * Math.sin(phase);
      cosine += sample * Math.cos(phase);
    }
    return { peak, teachMe: 2 * Math.hypot(sine, cosine) / rate };
  }, { src: before.src, offset: before.time });
  expect(signal.teachMe).toBeGreaterThan(100);
  expect(signal.peak).toBeGreaterThan(signal.teachMe * 1.5);
  expect(signal.peak).toBeLessThan(32767);
  expect(before.loop).toBe(false);

  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const hiddenPosition = await position.inputValue();
  await expect.poll(async () => (await media())?.time).toBeGreaterThan(before.time + 0.3);
  await expect(position).toHaveValue(hiddenPosition);
  await nativeAction("pause");
  await expect.poll(async () => (await media())?.paused).toBe(true);
  const pausedAt = (await media())!.time;
  await expect(play).toBeEnabled();
  await nativeAction("play");
  await expect.poll(async () => (await media())?.time).toBeGreaterThan(pausedAt + .05);
  expect((await media())?.src).toBe(before.src);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(async () => Math.abs(Number(await position.inputValue()) - (await media())!.time)).toBeLessThan(0.25);
  expect((await media())?.src).toBe(before.src);
  await pause.click();
  await expect.poll(async () => (await media())?.paused).toBe(true);
  await play.click();
  await expect(pause).toBeVisible();
  expect((await media())?.src).toBe(before.src);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect.poll(async () => (await media())?.time).toBe(0);
});

test("auditions notes and starting pitches with synthesis and dims silenced staves", async ({ page }, testInfo) => {
  await catalog(page, true);
  const scoreWithHalfNotes = xml.replace(
    '<note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><type>whole</type><lyric><text>flows</text></lyric></note>',
    '<note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration><type>half</type><lyric><text>flows</text></lyric></note>'
    + '<note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>'
  ).replace(
    '<note><pitch><step>E</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><lyric><text>home</text></lyric></note>',
    '<note><rest/><duration>2</duration><type>half</type></note>'
    + '<note><pitch><step>E</step><octave>5</octave></pitch><duration>2</duration><type>half</type></note>'
  );
  await page.route("**/api/scores/warmup/musicxml", (route) =>
    route.fulfill({ contentType: "application/xml", body: scoreWithHalfNotes }));
  await page.route("**/api/scores/warmup/audio/alto", (route) =>
    route.fulfill({ contentType: "audio/wav", body: toneWave(6) }));
  await page.addInitScript(() => {
    const notes: { pitch: number; onset: number; end?: number }[] = [];
    Object.assign(window, { pitchReferences: notes });
    const events = new WeakMap<OscillatorNode, typeof notes[number]>();
    const start = OscillatorNode.prototype.start;
    const stop = OscillatorNode.prototype.stop;
    OscillatorNode.prototype.start = function (onset = 0) {
      const event = { pitch: Math.round(69 + 12 * Math.log2(this.frequency.value / 440)), onset };
      notes.push(event);
      events.set(this, event);
      start.call(this, onset);
    };
    OscillatorNode.prototype.stop = function (end = 0) {
      const event = events.get(this);
      if (event && event.end === undefined) event.end = end;
      stop.call(this, end);
    };
  });
  const references = () => page.evaluate(() =>
    (window as Window & { pitchReferences?: { pitch: number; onset: number; end?: number }[] }).pitchReferences ?? []);
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  await page.getByLabel("Alt audio source").selectOption({ label: "TeachMe" });
  await page.getByRole("button", { name: "Practice tools", exact: true }).click();
  const starting = page.getByRole("button", { name: "Play starting notes", exact: true });
  await expect(starting.locator("kbd")).toHaveText("⇧+E");
  await page.keyboard.press("Shift+e");
  await expect.poll(async () => (await references()).map(({ pitch }) => pitch)).toEqual([64, 72, 64, 72]);
  const [low, high, chordLow, chordHigh] = await references();
  expect(high.onset - low.onset).toBeCloseTo(0.98);
  expect(chordLow.onset - high.onset).toBeCloseTo(0.98);
  expect(chordHigh.onset).toBe(chordLow.onset);

  const mute = page.getByRole("button", { name: "Mute Sopran", exact: true });
  const solo = page.getByRole("button", { name: "Solo Alt", exact: true });
  const dimmed = page.locator(".dimmed-staff");
  const mixer = page.getByRole("button", { name: "Voice mixer", exact: true });
  await mixer.click();
  await mute.click();
  await expect(dimmed).toHaveCount(1);
  await mixer.click();
  await starting.click();
  await expect.poll(async () => (await references()).slice(4).map(({ pitch }) => pitch)).toEqual([64, 64]);
  await mixer.click();
  await mute.click();
  await expect(dimmed).toHaveCount(0);
  await solo.click();
  await expect(dimmed).toHaveCount(1);
  await solo.click();
  await expect(dimmed).toHaveCount(0);

  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Show").selectOption({ label: "Alt" });
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Sheet music", { exact: true }).scrollIntoViewIfNeeded();
  const notehead = page.locator(".notation svg text").filter({ hasText: "\uE0A2" }).first();
  await notehead.scrollIntoViewIfNeeded();
  const { x, y } = await notehead.evaluate((note: SVGTextElement) => {
    const baseline = note.getStartPositionOfChar(0).matrixTransform(note.getScreenCTM()!);
    const bounds = note.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: baseline.y };
  });
  if (testInfo.project.name === "mobile") await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect.poll(async () => (await references()).slice(6).map(({ pitch }) => pitch)).toEqual([64]);
  const clicked = (await references())[6];
  expect((clicked.end ?? 0) - clicked.onset).toBeCloseTo(0.58);

  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Show").selectOption({ label: "All parts" });
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByRole("button", { name: "Practice tools", exact: true }).click();
  await starting.focus();
  const position = page.getByRole("slider", { name: "Playback position" });
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveValue("2");
  await expect.poll(async () => (await references()).slice(7).map(({ pitch }) => pitch).sort()).toEqual([65, 74]);
  const [chordFirst, chordSecond] = (await references()).slice(7);
  expect(chordFirst.onset).toEqual(chordSecond.onset);
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveValue("3");
  await expect.poll(async () => (await references()).slice(9).map(({ pitch }) => pitch)).toEqual([67]);
  await page.keyboard.press("Shift+ArrowRight");
  await expect(position).toHaveValue("4");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(position).toHaveValue("2");
  expect(await references()).toHaveLength(10);
  await page.keyboard.press("ArrowLeft");
  await expect(position).toHaveValue("0");
  await expect.poll(async () => (await references()).slice(10).map(({ pitch }) => pitch).sort()).toEqual([64, 72]);
  await position.fill("4");
  await starting.click();
  await expect.poll(async () => (await references()).slice(12).map(({ pitch }) => pitch)).toEqual([67, 76, 67]);
});

test("edits a MIDI track from its compact mixer label", async ({ page }) => {
  await catalog(page);
  await page.route("**/api/catalog", (route) => route.fulfill({
    json: { scores: [{ id: "warmup", name: "Evening Warmup.mid", path: "Evening Warmup.mid", format: "midi", ready: true }] }
  }));
  await page.goto("/?score=warmup");
  const mixer = page.getByRole("button", { name: "Voice mixer", exact: true });
  await expect(mixer).toBeEnabled({ timeout: 16000 });
  await expect(page.getByRole("link", { name: "Download MIDI" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy link" })).toHaveCount(0);
  await mixer.click();
  const panel = page.getByRole("region", { name: "Voice mixer" });
  const strips = panel.locator(".voice-strip:not(.output-strip):not(.metronome-strip)");
  await expect(strips).toHaveCount(2);
  const outputStrip = panel.locator(".output-strip");
  await expect(outputStrip).toHaveCount(1);
  await expect(outputStrip.getByRole("slider", { name: "Output volume" })).toBeVisible();
  const firstStrip = await strips.first().boundingBox();
  const secondStrip = await strips.last().boundingBox();
  const outputBounds = (await outputStrip.boundingBox())!;
  expect(secondStrip!.x).toBeGreaterThan(firstStrip!.x);
  expect(outputBounds.x).toBeGreaterThan(secondStrip!.x);
  expect(secondStrip!.y).toBeCloseTo(firstStrip!.y);
  const fader = strips.first().getByRole("slider");
  const faderBounds = (await fader.boundingBox())!;
  const titleBounds = (await strips.first().getByRole("button", { name: /^Edit track 1:/ }).boundingBox())!;
  const controlsBounds = (await strips.first().getByRole("button", { name: /^Solo / }).boundingBox())!;
  const sourceBounds = (await strips.first().getByRole("combobox").boundingBox())!;
  await expect(strips.first().locator(".voice-strip-actions button")).toHaveText(["S", "M", "F"]);
  expect(titleBounds.y).toBeLessThan(faderBounds.y);
  expect(faderBounds.height).toBeGreaterThan(faderBounds.width);
  expect(controlsBounds.y).toBeGreaterThan(faderBounds.y + faderBounds.height);
  expect(sourceBounds.y).toBeGreaterThan(controlsBounds.y);
  const scrollArea = panel.locator(".voice-strips");
  await scrollArea.evaluate((element) => { element.style.gridAutoColumns = "55vw"; });
  expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await scrollArea.evaluate((element) => { element.style.removeProperty("grid-auto-columns"); });
  await scrollArea.evaluate((element) => { element.style.width = "120px"; });
  const originalLevel = await fader.inputValue();
  const faderHandle = (await strips.first().locator(".voice-volume").boundingBox())!;
  await page.mouse.move(faderHandle.x + faderHandle.width / 2, faderHandle.y + faderHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move(faderHandle.x + faderHandle.width / 2 - 40, faderHandle.y + faderHandle.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(fader).toHaveValue(originalLevel);
  expect(await scrollArea.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await fader.press("Home");
  await fader.press("ArrowUp");
  await expect(fader).toHaveValue("0.05");
  const viewport = page.viewportSize()!;
  if (viewport.width <= 525) {
    const bounds = (await panel.boundingBox())!;
    expect(bounds.width).toBeCloseTo(viewport.width, 0);
    expect(bounds.height).toBeLessThan(viewport.height * 0.40);
  }
  const edit = page.getByRole("button", { name: /^Edit track 1:/ });
  await expect(edit).toHaveText("Sop.");
  await expect(edit.locator("svg")).toHaveCount(0);
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Edit MIDI track" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Solo voice" })).toHaveAttribute("aria-pressed", "false");
  await dialog.getByRole("button", { name: "Solo voice" }).click();
  await dialog.getByRole("button", { name: "Sop. 2", exact: true }).click();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(edit).toHaveText("Sop. 2 - Solo");
  await expect(edit).toBeFocused();
  await page.getByRole("button", { name: /^Edit track 2:/ }).click();
  await dialog.getByRole("button", { name: "Percussion", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Solo voice" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Edit track 2:/ })).toHaveText("Perc.");
  await page.reload();
  await expect(mixer).toBeEnabled({ timeout: 16000 });
  await mixer.click();
  await expect(edit).toHaveText("Sop. 2 - Solo");
});

test("dims muted and non-soloed staves above the notation", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  const dimmed = page.locator(".dimmed-staff");
  const mute = page.getByRole("button", { name: "Mute Sopran", exact: true });
  const solo = page.getByRole("button", { name: "Solo Alt", exact: true });
  for (const control of [mute, solo]) {
    await control.click();
    await expect(dimmed).toHaveCount(1);
    await expect.poll(() => dimmed.evaluate((overlay) => {
      const fragment = overlay.closest(".at-surface")?.querySelector(".at-surface-svg")?.parentElement;
      return fragment ? Number(getComputedStyle(overlay.parentElement!).zIndex) >
        Number(getComputedStyle(fragment).zIndex) : false;
    })).toBe(true);
    await control.click();
    await expect(dimmed).toHaveCount(0);
  }
});

test("plays only simultaneous entries across split singing registers", async ({ page }) => {
  const scoreWithSplitAlt = xml
    .replace("<part-name>Alt</part-name>", "<part-name>Alt 1</part-name>")
    .replace(
      '<note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>whole</type><lyric><text>Light</text></lyric></note>',
      '<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type><lyric><text>Light</text></lyric></note>'
        + '<note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>'
        + '<note><rest/><duration>2</duration><type>half</type></note>'
    )
    .replace("</part-list>", '<score-part id="P3"><part-name>Alt 2</part-name></score-part></part-list>')
    .replace("</score-partwise>", `<part id="P3">
      <measure number="1">
        <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
        <note><rest/><duration>1</duration><type>quarter</type></note>
        <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
        <note><rest/><duration>2</duration><type>half</type></note>
      </measure>
      <measure number="2"><note><rest/><duration>4</duration><type>whole</type></note></measure>
      <measure number="3"><note><rest/><duration>4</duration><type>whole</type></note></measure>
    </part></score-partwise>`);
  await catalog(page);
  await page.route("**/api/scores/warmup/musicxml", (route) =>
    route.fulfill({ contentType: "application/xml", body: scoreWithSplitAlt }));
  await page.addInitScript(() => {
    const notes: { pitch: number; onset: number }[] = [];
    Object.assign(window, { pitchReferences: notes });
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (onset = 0) {
      notes.push({ pitch: Math.round(69 + 12 * Math.log2(this.frequency.value / 440)), onset });
      start.call(this, onset);
    };
  });
  const references = () => page.evaluate(() =>
    (window as Window & { pitchReferences?: { pitch: number; onset: number }[] }).pitchReferences ?? []);
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Practice tools", exact: true }).click();
  const starting = page.getByRole("button", { name: "Play starting notes", exact: true });

  await starting.click();
  await expect.poll(async () => (await references()).map(({ pitch }) => pitch)).toEqual([64, 72]);
  const [firstAlt, firstSoprano] = await references();
  expect(firstSoprano.onset - firstAlt.onset).toBeCloseTo(0.98);

  await page.getByRole("slider", { name: "Playback position" }).fill("0.5");
  await starting.click();
  await expect.poll(async () => (await references()).slice(2).map(({ pitch }) => pitch)).toEqual([62, 67, 72, 62, 67, 72]);
  const [altOne, altTwo, soprano] = (await references()).slice(2);
  expect(altOne.onset).toBe(altTwo.onset);
  expect(soprano.onset - altOne.onset).toBeCloseTo(0.98);
});

test("starts TeachMe at the selected score position and rate", async ({ page }) => {
  await catalog(page, true, "Alt.wav");
  const wave = toneWave(6);
  await page.route("**/api/scores/warmup/audio/alto", (route) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    const start = Number(range?.[1] ?? 0);
    const end = Math.min(range?.[2] ? Number(range[2]) : wave.length - 1, wave.length - 1);
    const headers: Record<string, string> = { "accept-ranges": "bytes", "content-length": String(end - start + 1) };
    if (range) headers["content-range"] = `bytes ${start}-${end}/${wave.length}`;
    return route.fulfill({ status: range ? 206 : 200, contentType: "audio/wav", headers, body: wave.subarray(start, end + 1) });
  });
  await page.addInitScript(() => {
    const events: { offset: number; rate: number; pitch: boolean }[] = [];
    let analyser: AnalyserNode | undefined;
    let rate = 0;
    let nextGain = false;
    let stemGain: GainNode | undefined;
    let outputGain: GainNode | undefined;
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args: [AudioNode | AudioParam, number?, number?]) {
      if (this instanceof GainNode && args[0] instanceof AudioDestinationNode) outputGain = this;
      return Reflect.apply(connect, this, args);
    };
    Object.defineProperty(globalThis, "teachMeGain", {
      value: () => (stemGain?.gain.value ?? 0) * (outputGain?.gain.value ?? 1)
    });
    const makeGain = AudioContext.prototype.createGain;
    AudioContext.prototype.createGain = function () {
      const gain = makeGain.call(this);
      if (nextGain) { stemGain = gain; nextGain = false; }
      return gain;
    };
    Object.defineProperty(globalThis, "recordedClock", { value: events });
    Object.defineProperty(globalThis, "recordedFrequency", {
      value: () => {
        if (!analyser) return 0;
        const samples = new Float32Array(analyser.frequencyBinCount);
        analyser.getFloatFrequencyData(samples);
        const peak = samples.reduce((best, sample, index) => sample > samples[best] ? index : best, 0);
        return peak * rate / analyser.fftSize;
      }
    });
    const createSource = AudioContext.prototype.createMediaElementSource;
    AudioContext.prototype.createMediaElementSource = function (media) {
      const source = createSource.call(this, media);
      nextGain = true;
      analyser = this.createAnalyser();
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0;
      rate = this.sampleRate;
      source.connect(analyser);
      return source;
    };
    const rates: number[] = [];
    Object.defineProperty(globalThis, "recordedRates", { value: rates });
    const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "playbackRate")!;
    Object.defineProperty(HTMLMediaElement.prototype, "playbackRate", {
      ...descriptor,
      set(this: HTMLMediaElement, rate: number) {
        if (this.src.includes("/audio/alto")) rates.push(rate);
        descriptor.set!.call(this, rate);
      }
    });
    const playMedia = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      events.push({ offset: this.currentTime, rate: this.playbackRate, pitch: this.preservesPitch });
      return playMedia.call(this);
    };
  });
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  await page.getByRole("button", { name: "Solo Alt" }).click();
  await page.getByLabel("Alt audio source").selectOption({ label: "Alt.wav" });
  await page.getByLabel("Speed").selectOption({ label: "75%" });
  await expect(page.getByLabel("Speed")).toHaveValue("0.75");
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Measure", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await play.click();
  const clock = () => page.evaluate(() => (globalThis as unknown as { recordedClock: { offset: number; rate: number; pitch: boolean }[] }).recordedClock.filter((event) => event.rate === 0.75));
  await expect.poll(clock).not.toHaveLength(0);
  const [event] = await clock();
  expect(event.pitch).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const frequency = (globalThis as unknown as { recordedFrequency: () => number }).recordedFrequency();
    return Math.abs(frequency - 392);
  })).toBeLessThan(18);
  expect(event.offset).toBeGreaterThanOrEqual(1.95);
  expect(event.offset).toBeLessThan(2.35);
  const gain = () => page.evaluate(() => (globalThis as unknown as { teachMeGain: () => number }).teachMeGain());
  await expect.poll(gain).toBeGreaterThan(0.1);
  const level = await gain();
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  await page.getByRole("slider", { name: "Alt volume" }).fill("0.5");
  await expect.poll(gain).toBeLessThan(level * 0.75);
  await page.getByRole("slider", { name: "Output volume" }).fill("0");
  await expect.poll(gain).toBeLessThan(0.005);
  const rates = await page.evaluate(() => (globalThis as unknown as { recordedRates: number[] }).recordedRates);
  expect(rates).toEqual([0.75]);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(play).toBeVisible();
});

test("keeps the player fixed while the score scrolls and resizes", async ({ page }) => {
  await catalog(page);
  const longScore = xml.replace(/<measure number="3">[\s\S]*?<\/measure>/g, (measure) =>
    Array.from({ length: 28 }, (_, index) => measure.replace('number="3"', `number="${index + 3}"`)).join(""));
  await page.route("**/api/scores/warmup/musicxml", (route) =>
    route.fulfill({ contentType: "application/xml", body: longScore }));
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  const score = page.getByLabel("Sheet music", { exact: true });
  const transport = page.locator(".transport");
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  const view = page.getByRole("button", { name: "Score view", exact: true });
  const measureViewport = () => page.evaluate(() => ({
    height: window.innerHeight,
    documentHeight: document.documentElement.scrollHeight,
    scroll: window.scrollY
  }));
  const original = (await score.boundingBox())!;
  const dock = (await transport.boundingBox())!;
  await settings.click();
  await expect(page.getByRole("region", { name: "Settings", exact: true })).toBeVisible();
  expect((await score.boundingBox())!.height).toBeCloseTo(original.height);
  await settings.click();
  await view.click();
  expect((await score.boundingBox())!.height).toBeLessThan(original.height);
  expect((await transport.boundingBox())!.y).toBeCloseTo(dock.y);
  await view.click();
  await view.click();
  await page.getByLabel("Follow").selectOption("regular");
  await view.click();
  await page.evaluate(() => window.scrollTo(0, 1000));
  const outer = await measureViewport();
  expect(outer.scroll).toBe(0);
  expect(outer.documentHeight).toBeCloseTo(outer.height, 0);
  expect((await transport.boundingBox())!.y).toBeCloseTo(dock.y);
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: viewport.width, height: viewport.height + 160 });
  await expect.poll(async () => (await score.boundingBox())!.height).toBeGreaterThan(original.height + 150);
  const resizedDock = (await transport.boundingBox())!;
  expect(resizedDock.y + resizedDock.height).toBeCloseTo((await measureViewport()).height, 0);

  await score.evaluate((element) => { element.scrollTop = 90; });
  const mixerToggle = page.getByRole("button", { name: "Voice mixer", exact: true });
  const closedY = await score.evaluate((element) => element.scrollTop);
  const closedScrollExtent = await score.evaluate((element) => element.scrollHeight - element.clientHeight);
  await mixerToggle.click();
  const mixer = page.getByRole("region", { name: "Voice mixer" });
  await expect(mixer).toBeVisible();
  await expect.poll(() => score.evaluate((element) => element.scrollTop)).toBe(closedY);
  const mixerBounds = (await mixer.boundingBox())!;
  expect(mixerBounds.y + mixerBounds.height).toBeLessThanOrEqual(resizedDock.y);
  expect(await mixer.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
  expect(await mixer.locator(".voice-strips").evaluate((element) => getComputedStyle(element).overflowY)).toBe("hidden");
  const openScrollExtent = await score.evaluate((element) => element.scrollHeight - element.clientHeight);
  expect(openScrollExtent - closedScrollExtent).toBeGreaterThan(mixerBounds.height - 4);
  await score.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const openY = await score.evaluate((element) => element.scrollTop);
  expect(openY).toBeGreaterThan(closedY);
  await mixerToggle.click();
  await expect(mixer).toBeHidden();
  await expect.poll(() => score.evaluate((element) => element.scrollTop)).toBe(closedY);
  await mixerToggle.click();
  await expect(mixer).toBeVisible();
  await expect.poll(() => score.evaluate((element) => element.scrollTop)).toBe(openY);
});

test("keeps appearance after reload and fits the score viewport", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  const appearance = page.getByRole("region", { name: "Appearance", exact: true }).getByLabel("Theme");
  const app = page.locator(".app");
  const score = page.getByLabel("Sheet music", { exact: true });
  await expect(score.locator("svg").first()).toBeVisible({ timeout: 15000 });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await appearance.selectOption("system");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(app).toHaveAttribute("data-theme", "dark");
  await appearance.selectOption("light");
  await expect(app).toHaveCSS("background-color", "rgb(245, 236, 218)");
  await appearance.selectOption("dark");
  await expect(app).toHaveCSS("background-color", "color(srgb 0.0757647 0.0296471 0.107882)");
  await appearance.selectOption("amoled");
  await expect(score).toHaveCSS("background-color", "rgb(255, 251, 241)");
  const inversion = page.getByRole("button", { name: "Invert sheet music colors" });
  await inversion.click();
  await expect(score).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await score.scrollIntoViewIfNeeded();
  await expect(score.locator('svg [style*="--original-fill"]').first()).toBeAttached();
  const paints = await score.evaluate(async (host) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("at-surface-svg");
    const shapes = ["#000", "#fff", "#c00", "#a9e5a9"].map((fill) => {
      const rect = document.createElementNS(svg.namespaceURI, "rect");
      rect.setAttribute("fill", fill);
      svg.append(rect);
      return rect;
    });
    host.append(svg);
    await new Promise(requestAnimationFrame);
    const context = document.createElement("canvas").getContext("2d")!;
    const rgb = shapes.map((shape) => {
      context.fillStyle = getComputedStyle(shape).fill;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    });
    svg.remove();
    return rgb;
  });
  expect(paints[0]).toEqual([255, 255, 255]);
  expect(paints[1]).toEqual([0, 0, 0]);
  expect(paints[2][0]).toBeGreaterThan(Math.max(paints[2][1], paints[2][2]));
  expect(paints[3][1]).toBeGreaterThan(Math.max(paints[3][0], paints[3][2]));
  expect(paints[3][1]).toBeLessThan(128);
  await appearance.selectOption("light");
  await expect(score).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await inversion.click();
  await expect(score).toHaveCSS("background-color", "rgb(255, 251, 241)");
  await inversion.click();
  await appearance.selectOption("amoled");
  const primary = page.getByLabel("Accent hex", { exact: true });
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 15000 });
  await primary.fill("#ffe032");
  await expect(play).toHaveCSS("background-color", "rgb(255, 224, 50)");
  await expect(play).toHaveCSS("color", "rgb(0, 0, 0)");
  await primary.fill("6C3667");
  await expect(play).toHaveCSS("background-color", "rgb(108, 54, 103)");
  await expect(play).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(score.locator(".at-cursor-beat")).toHaveCSS("background-color", "rgb(108, 54, 103)");
  await primary.fill("#gggggg");
  await expect(primary).toHaveAttribute("aria-invalid", "true");
  await expect(app).toHaveCSS("--chosen-accent", "#6c3667");
  await page.getByLabel("Secondary accent hex").fill("#1f82a9");
  await page.reload();
  await expect(app).toHaveAttribute("data-theme", "amoled");
  await expect(score).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(app).toHaveCSS("--chosen-accent", "#6c3667");
  await expect(app).toHaveCSS("--chosen-secondary", "#1f82a9");
  await expect(page.getByRole("heading", { name: "Evening Warmup" })).toBeVisible();
  const fullscreenPossible = await page.evaluate(() => document.fullscreenEnabled);
  if (fullscreenPossible) {
    await page.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains("player"))).toBe(true);
    await expect(page.getByRole("button", { name: "Score view", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Practice tools", exact: true })).toBeVisible();
    await expect(page.locator(".score-tools")).toBeHidden();
    await expect(page.getByRole("button", { name: "Exit fullscreen" })).toBeVisible();
    const fullscreenControls = page.getByRole("group", { name: "Fullscreen view controls" });
    const exitControls = page.getByRole("group", { name: "Fullscreen controls" });
    const leftBounds = (await fullscreenControls.boundingBox())!;
    const rightBounds = (await exitControls.boundingBox())!;
    expect(leftBounds.x).toBeLessThan(page.viewportSize()!.width * 0.1);
    expect(rightBounds.x + rightBounds.width).toBeGreaterThan(page.viewportSize()!.width * 0.9);
    expect(leftBounds.y).toBeCloseTo(rightBounds.y, 0);
    await expect(page.getByRole("heading", { name: "Evening Warmup" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Go", exact: true })).toBeHidden();
    await page.getByRole("button", { name: "Exit fullscreen" }).click();
    await expect(page.getByRole("button", { name: "Fullscreen", exact: true })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("reflects legacy voice levels and lets the singer unmute a migrated part", async ({ page }) => {
  await catalog(page);
  await page.goto("/");
  const saved = await page.request.put("/api/settings", {
    data: {
      tempo: 100, globalAudioSource: "virtual", voiceVolumes: { alto: 0.35 },
      mutedVoices: [], emphasizedVoices: [], voiceMixes: { alto: "muted" }
    }
  });
  expect(saved.ok()).toBe(true);
  await page.goto("/?score=warmup");
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  const mute = page.getByRole("button", { name: "Mute Alt" });
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("slider", { name: "Alt volume" })).toHaveValue("0.35");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).voiceMixes.alto).toBeUndefined();
});

for (const background of [false, true]) {
  test(`keeps playing from the playhead when the loop markers move (${background ? "background" : "live"})`, async ({ page }) => {
    test.setTimeout(60_000);
    await catalog(page);
    if (background) {
      await page.addInitScript(() => {
        localStorage.setItem("sheetplayer-background-listening", "on");
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          if (this.src.startsWith("blob:")) Object.assign(window, { loopTestAudio: this });
          return play.call(this);
        };
      });
    }
    await page.goto("/?score=warmup");
    const loop = page.getByRole("button", { name: "Loop", exact: true });
    await expect(loop).toBeEnabled({ timeout: 25000 });
    await loop.click();
    await page.locator("select[data-field=speed]").selectOption("0.5");
    const position = page.getByRole("slider", { name: "Playback position" });
    const seconds = async () => Number(await position.inputValue());
    const turnLoopOn = page.getByRole("button", { name: "Turn loop on", exact: true });
    const play = page.getByRole("button", { name: "Play", exact: true });
    await play.click();
    await expect.poll(seconds).toBeGreaterThan(0.3);
    const audioSrc = background ? await page.evaluate(() =>
      (window as Window & { loopTestAudio?: HTMLMediaElement }).loopTestAudio?.src) : undefined;
    const beforeLoopChange = await seconds();
    await turnLoopOn.click();
    expect(await seconds()).toBeGreaterThanOrEqual(beforeLoopChange - 0.15);
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    if (background) {
      expect(await page.evaluate(() => (window as Window & { loopTestAudio?: HTMLMediaElement }).loopTestAudio?.src)).toBe(audioSrc);
    }
    await expect.poll(seconds).toBeGreaterThan(0.3);
    await page.getByRole("button", { name: "Move loop start to next measure" }).click();
    if (background) {
      expect(await page.evaluate(() => (window as Window & { loopTestAudio?: HTMLMediaElement }).loopTestAudio?.src)).toBe(audioSrc);
    }
    expect(await seconds()).toBeLessThan(2);
    await expect.poll(seconds, { timeout: 10000 }).toBeGreaterThan(2.4);
    await page.getByRole("button", { name: "Move loop end to previous measure" }).click();
    if (background) {
      expect(await page.evaluate(() => (window as Window & { loopTestAudio?: HTMLMediaElement }).loopTestAudio?.src)).toBe(audioSrc);
    }
    expect(await seconds()).toBeGreaterThan(2.3);
    await expect.poll(seconds).toBeGreaterThan(3.4);
    await expect.poll(seconds).toBeLessThan(2.7);
    expect(await seconds()).toBeGreaterThanOrEqual(2);
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  });
}

test("adjusts individual loop boundaries and keeps playback at the bottom", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  const loop = page.getByRole("button", { name: "Loop", exact: true });
  await expect(loop).toBeEnabled({ timeout: 16000 });
  const score = await page.getByLabel("Sheet music").boundingBox();
  const viewport = page.viewportSize()!;
  if (viewport.width < 600) {
    const dock = await page.locator(".transport").boundingBox();
    expect(dock!.y - score!.y).toBeGreaterThan(viewport.height * 0.5);
  }
  await loop.click();
  const end = page.getByRole("group", { name: "End of loop" });
  await page.getByRole("button", { name: "Set loop end to playhead" }).click();
  await expect(end).toContainText("End · Measure 1");
  await page.getByRole("button", { name: "Move loop end to next measure" }).click();
  await expect(end).toContainText("End · Measure 2");
  const position = page.getByRole("slider", { name: "Playback position" });
  await position.fill("0.8");
  await page.getByRole("button", { name: "Set loop start to playhead" }).click();
  await page.getByRole("button", { name: "Turn loop on", exact: true }).click();
  await expect(position).toHaveValue("0.8");
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  await loop.click();
  await expect(page.getByRole("region", { name: "Loop controls" })).toHaveCount(0);
  const dock = await page.locator(".transport").boundingBox();
  expect(dock!.y + dock!.height).toBeCloseTo(page.viewportSize()!.height, 0);
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Follow").selectOption("smooth");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  const marker = page.locator(".fixed-cursor");
  await expect(marker).toBeVisible();
  const markerBox = (await marker.boundingBox())!;
  const frame = (await page.locator(".score-frame").boundingBox())!;
  expect(Math.abs(markerBox.x - frame.x - frame.width / 3)).toBeLessThan(2);
});

test("chooses loop boundaries directly on the notation", async ({ page }, testInfo) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  const loop = page.getByRole("button", { name: "Loop", exact: true });
  await expect(loop).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Show").selectOption({ label: "Alt" });
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  const notes = page.locator('.notation svg g[class^="b"] text');
  await expect(notes).toHaveCount(3);
  await loop.click();
  await page.getByRole("button", { name: "Pick measures on score" }).click();
  const selectNote = async (index: number) => {
    const note = notes.nth(index);
    await note.scrollIntoViewIfNeeded();
    const { x, y } = await note.evaluate((element: SVGTextElement) => {
      const baseline = element.getStartPositionOfChar(0).matrixTransform(element.getScreenCTM()!);
      const bounds = element.getBoundingClientRect();
      return { x: bounds.x + bounds.width / 2, y: baseline.y };
    });
    if (testInfo.project.name === "mobile") await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  };
  await selectNote(0);
  await expect(page.getByText(/Measure 1 selected as the start/)).toBeVisible();
  await expect(page.locator(".picked-measure")).toHaveCount(1);
  await selectNote(1);
  await expect(page.locator(".outside-loop")).toHaveCount(1);
  await expect(page.locator(".inside-loop")).toHaveCount(2);
  await expect(page.locator(".loop-marker-start")).toHaveText("Loop start");
  await expect(page.locator(".loop-marker-end")).toHaveText("Loop end");
  await expect(loop).toHaveCSS("background-color", "rgb(92, 36, 131)");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => page.getByLabel("Sheet music", { exact: true }).evaluate((host) => {
    const outside = host.querySelector(".outside-loop")?.getBoundingClientRect();
    const current = host.querySelector(".at-cursor-bar")?.getBoundingClientRect();
    if (!outside || !current) return Infinity;
    return Math.max(Math.abs(outside.top - current.top), Math.abs(outside.bottom - current.bottom));
  })).toBeLessThan(2);
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("group", { name: "Start of loop" })).toContainText("Start · Measure 1");
  await expect(page.getByRole("group", { name: "End of loop" })).toContainText("End · Measure 2");
});

test("keeps floating controls above score highlights", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.locator(".score-frame").evaluate((frame) => {
    const highlight = document.createElement("div");
    highlight.className = "at-cursor-bar";
    Object.assign(highlight.style, { position: "fixed", inset: "0", zIndex: "999999" });
    frame.append(highlight);
  });
  const clickTargetsPlay = await play.evaluate((button) => {
    const bounds = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
  });
  expect(clickTargetsPlay).toBe(true);
});

test("applies the all-choirs voice default across scores", async ({ page }) => {
  await catalog(page);
  await page.route("**/api/catalog", (route) => route.fulfill({
    json: { scores: ["warmup", "encore"].map((id) => ({
      id, name: id + ".musicxml", path: id + ".musicxml", format: "musicxml", ready: true
    })), error: null }
  }));
  await page.route("**/api/scores/encore/musicxml", (route) => route.fulfill({ contentType: "application/xml", body: xml }));
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("group", { name: "Default singing voice" })
    .getByRole("button", { name: "Alto", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("region", { name: "Settings" })).toBeHidden();
  const highlights = page.locator(".singing-part-highlight");
  await expect(highlights.first()).toBeVisible();
  await page.getByRole("button", { name: "Score view", exact: true }).click();
  await page.getByLabel("Show").selectOption({ label: "Sopran" });
  await expect(highlights).toHaveCount(0);
  await page.getByRole("button", { name: "Scores", exact: true }).click();
  await page.getByRole("button", { name: /encore.*musicxml/i }).click();
  await expect(highlights.first()).toBeVisible();
});

test("practice shortcuts work with the menu closed and a count-in can be paused", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.keyboard.press("c");
  await page.keyboard.press("m");
  const practice = page.getByRole("button", { name: "Practice tools", exact: true });
  await expect(practice).toHaveAttribute("aria-expanded", "false");
  await practice.click();
  await expect(page.getByRole("button", { name: "Count-in", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Metronome", exact: true })).toHaveAttribute("aria-pressed", "true");
  await practice.click();
  await play.click();
  await pause.click();
  await expect(play).toBeEnabled();
  await expect(page.locator(".position")).toHaveText(/^0:00\s*\//);
  await play.click();
  await expect(page.locator(".position")).not.toHaveText(/^0:00\s*\//, { timeout: 8000 });
  await expect(play).toBeEnabled({ timeout: 16000 });
  const [position, end] = (await page.locator(".position").innerText()).split("/").map((value) => value.trim());
  expect(position).toBe(end);
});

test("plays the selected singer’s next note and fades it before count-in ends", async ({ page }) => {
  await catalog(page);
  await page.addInitScript(() => {
    const tones: { pitch: number; on: number; off?: number }[] = [];
    Object.assign(window, { countInTones: tones });
    const events = new WeakMap<OscillatorNode, typeof tones[number]>();
    const start = OscillatorNode.prototype.start;
    const stop = OscillatorNode.prototype.stop;
    OscillatorNode.prototype.start = function (on = 0) {
      if (this.type === "triangle") {
        const tone = { pitch: Math.round(69 + 12 * Math.log2(this.frequency.value / 440)), on };
        events.set(this, tone);
        tones.push(tone);
      }
      start.call(this, on);
    };
    OscillatorNode.prototype.stop = function (off = 0) {
      const tone = events.get(this);
      if (tone) tone.off = off;
      stop.call(this, off);
    };
  });
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  await page.getByRole("group", { name: "Default singing voice" }).getByRole("button", { name: "Alto", exact: true }).click();
  await settings.click();
  await page.getByLabel("Measure", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  const practice = page.getByRole("button", { name: "Practice tools", exact: true });
  await practice.click();
  const countIn = page.getByRole("button", { name: "Count-in", exact: true });
  const pitch = page.getByRole("button", { name: "Play my starting pitch during count-in" });
  await expect(countIn).toHaveAttribute("aria-pressed", "false");
  await pitch.click();
  await expect(pitch).toHaveAttribute("aria-pressed", "true");
  await expect(countIn).toHaveAttribute("aria-pressed", "true");
  await practice.click();
  await play.click();
  const tones = () => page.evaluate(() => (window as Window & { countInTones?: { pitch: number; on: number; off: number }[] }).countInTones ?? []);
  await expect.poll(async () => (await tones()).map(({ pitch }) => pitch)).toEqual([65]);
  const [tone] = await tones();
  expect(tone.off - tone.on).toBeCloseTo(1.8);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(play).toBeEnabled();

  await settings.click();
  await page.getByRole("button", { name: "Background listening" }).click();
  await settings.click();
  await practice.click();
  await expect(countIn).toBeDisabled();
  await expect(page.getByText("Turn off Background listening to hear count-in and starting pitch.")).toBeVisible();
  await pitch.click();
  await pitch.click();
});

test("manages all score recordings in a separate dialog and uploads from the mixer", async ({ page }) => {
  await catalog(page);
  await page.route("**/api/catalog", (route) => route.fulfill({
    json: {
      scores: [{ id: "warmup", name: "Evening Warmup.mid", path: "Warmups/Evening Warmup.mid",
        format: "midi", ready: true, modifiedAt: null, size: null,
        audioOptions: [
          { name: "Rehearsal/Alto.wav", url: "/api/scores/warmup/audio/file-1" },
          { name: "Rehearsal/Alt langsam.wav", url: "/api/scores/warmup/audio/file-2" },
          { name: "Rehearsal/Sopran.wav", url: "/api/scores/warmup/audio/file-3" }
        ] }]
    }
  }));
  await page.route("**/api/scores/warmup/recordings**", (route) => {
    if (route.request().method() !== "PUT") return route.fulfill({ json: [] });
    const name = new URL(route.request().url()).searchParams.get("name");
    if (name === "Large.opus") return route.fulfill({ status: 413, contentType: "text/plain", body: "Request too large" });
    return route.fulfill({ json: { part: 1, name, id: "user-recording", shared: true, owned: true } });
  });
  await page.route("**/api/scores/warmup/audio/file-*", (route) => route.fulfill({ contentType: "audio/wav", body: toneWave(3) }));
  const savedTiming = { scoreAdvance: 40, recordings: { "/api/scores/warmup/audio/file-1": 60 } as Record<string, number>,
    alignments: { "/api/scores/warmup/audio/file-1": {
      offsetMs: 100, gain: 1, fits: { original: .8, speed: .7, warp: .7 }, available: { speed: false, warp: false }, preferred: "original"
    } } };
  await page.route("**/api/scores/warmup/timing", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: savedTiming });
    const { recording, advance } = route.request().postDataJSON();
    savedTiming.recordings[recording] = advance;
    return route.fulfill({ json: { advance } });
  });
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  const part = page.locator(".voice-strip").filter({ has: page.getByRole("button", { name: "Edit track 2: Alto" }) });
  const choice = part.getByRole("combobox", { name: "Alto audio source", exact: true });
  await expect(choice.locator("option")).toHaveText(["Default", "Synthesized", "Rehearsal/Alto.wav", "Upload audio…"]);
  await expect(page.getByRole("combobox", { name: "Soprano audio source" }).locator("option"))
    .toHaveText(["Default", "Synthesized", "Upload audio…"]);
  await expect(part.getByText("Timing", { exact: true })).toHaveCount(0);
  const mixer = page.getByRole("region", { name: "Voice mixer" });
  const output = mixer.locator(".output-strip");
  const leveling = output.getByRole("button", { name: "Even out volume" });
  await expect(leveling).toHaveText("Even out volume");
  const outputFader = output.getByRole("slider", { name: "Output volume" });
  const faderBox = (await outputFader.boundingBox())!;
  expect((await leveling.boundingBox())!.y).toBeGreaterThanOrEqual(faderBox.y + faderBox.height);
  const mixerHeight = (await mixer.boundingBox())!.height;
  await expect(leveling).toHaveAttribute("aria-pressed", "false");
  await leveling.click();
  await expect(leveling).toHaveAttribute("aria-pressed", "true");
  expect((await mixer.boundingBox())!.height).toBe(mixerHeight);
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Score audio" });
  await expect(dialog).toBeVisible();
  const alto = dialog.getByRole("region", { name: "Rehearsal/Alto.wav" });
  const alternate = dialog.getByRole("region", { name: "Rehearsal/Alt langsam.wav" });
  await expect(dialog.getByRole("region", { name: "Rehearsal/Sopran.wav" }).getByLabel("Advance (ms)")).toBeVisible();
  await expect(alto.getByText(/Volume adjusted/)).toBeVisible({ timeout: 10000 });
  await expect(dialog.getByLabel("Score advance (ms)")).toHaveValue("40");
  await expect(alto.getByLabel("Advance (ms)")).toHaveValue("60");
  const timingSaved = page.waitForResponse((response) =>
    response.url().endsWith("/timing") && response.request().method() === "PATCH" && response.ok());
  await alto.getByLabel("Advance (ms)").fill("125");
  await alto.getByLabel("Advance (ms)").blur();
  await timingSaved;
  expect(savedTiming.recordings["/api/scores/warmup/audio/file-1"]).toBe(125);
  await expect(alternate.getByLabel("Advance (ms)")).toHaveValue("");
  await expect(alternate.getByRole("button", { name: "Show in mixer" })).toHaveAttribute("aria-pressed", "false");
  const player = alternate.locator("audio");
  await player.evaluate((audio: HTMLAudioElement) => audio.play());
  await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(0);
  const preview = await player.elementHandle();
  await page.mouse.click(3, 3);
  await expect(dialog).toBeHidden();
  await expect.poll(() => preview!.evaluate((audio) => (audio as HTMLAudioElement).paused)).toBe(true);
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  await alternate.getByLabel("Advance (ms)").fill("0");
  await alternate.getByLabel("Advance (ms)").blur();
  await expect(alternate.getByRole("button", { name: "Show in mixer" })).toHaveAttribute("aria-pressed", "true");
  await expect(alto.getByLabel("Advance (ms)")).toHaveValue("125");
  const soprano = dialog.getByRole("region", { name: "Rehearsal/Sopran.wav" });
  await soprano.getByRole("button", { name: "Alto", exact: true }).click();
  await soprano.getByRole("button", { name: "Show in mixer" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(choice.locator("option")).toContainText(["Rehearsal/Alt langsam.wav", "Rehearsal/Sopran.wav"]);
  await choice.selectOption({ label: "Upload audio…" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Voice" })).toHaveValue("1");
  await page.getByRole("button", { name: "Share with everyone who can access this score" }).click();
  const file = page.getByLabel("Audio file");
  await file.setInputFiles({ name: "Large.opus", mimeType: "audio/ogg", buffer: Buffer.from("OggS") });
  await expect(dialog.getByText("The recording exceeds the upload size limit.")).toBeVisible();
  const request = page.waitForRequest((request) => request.method() === "PUT" && request.url().includes("shared=true"));
  await file.setInputFiles({ name: "Live.opus", mimeType: "audio/ogg", buffer: Buffer.from("OggS") });
  await request;
  const uploaded = dialog.getByRole("region", { name: "Live.opus (shared)" });
  await expect(uploaded.getByRole("button", { name: "Show in mixer" })).toHaveAttribute("aria-pressed", "false");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(choice.getByRole("option", { name: "Live.opus (shared)" })).toHaveCount(0);
});

test("preselects all voices for an inferred tutti recording", async ({ page }) => {
  test.setTimeout(60_000);
  const name = "Aufnahmen/Choir rehearsal.wav";
  await catalog(page, false, name);
  await page.route("**/api/scores/warmup/recordings", (route) => route.fulfill({ json: [{
    id: "reference", part: 0, shared: true, owned: false,
    name: "Aufnahmen/Choir rehearsal recording from the second evening with the full choir and conductor.wav"
  }] }));
  await page.route("**/api/scores/warmup/timing*", (route) => route.fulfill({ json: {
    scoreAdvance: null, recordings: { "/api/scores/warmup/audio/alto": 0 }
  } }));
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 35000 });
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Score audio" });
  await expect(dialog.getByRole("combobox", { name: "Alignment reference" }).first()
    .getByRole("option", { name: /second evening/ })).toHaveCount(1);
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  const voices = page.getByRole("region", { name }).getByRole("group", { name: "Voices" });
  await expect(voices.getByRole("button", { pressed: true })).toHaveCount(2);
  await voices.getByRole("button", { name: "Alt", exact: true }).click();
  await expect(voices.getByRole("button", { name: "Alt", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(voices.getByRole("button", { name: "Sopran", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("sheetplayer-recording-assignments:warmup") ?? "{}")))
    .toEqual({ "/api/scores/warmup/audio/alto": [0] });
});

test("uses a piece-wide reference and allows an added mixer slice to override it", async ({ page }) => {
  test.setTimeout(100_000);
  const take = "/api/scores/warmup/audio/take", guide = "/api/scores/warmup/audio/guide";
  const alternate = "/api/scores/warmup/audio/alternate", alto = "/api/scores/warmup/audio/alto";
  const audioOptions = [{ name: "Choir take.wav", url: take }, { name: "Choir reference.wav", url: guide },
    { name: "Alternate recording.wav", url: alternate }, { name: "Alto.wav", url: alto }];
  await catalog(page);
  await page.route("**/api/catalog", (route) => route.fulfill({ json: { scores: [{
    id: "warmup", name: "Evening Warmup.musicxml", path: "Evening Warmup.musicxml", ready: true, format: "musicxml", audioOptions
  }] } }));
  await page.route("**/api/scores/warmup/recordings", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/scores/warmup/audio/*", (route) =>
    route.fulfill({ contentType: "audio/wav", body: toneWave(6) }));
  let pieceTargets: string[][] = [], sliceTargets: string[][] = [];
  const fit = (referenceUrl?: string, warp = false) => ({ offsetMs: 0, gain: 1,
    fits: { original: .3, speed: null, warp: warp ? .8 : null }, available: { speed: false, warp },
    preferred: warp ? "warp" : "original", revision: warp ? "slice-warp" : "base", referenceUrl });
  await page.route("**/api/scores/warmup/timing*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    pieceTargets = query.getAll("reference").map((value) => JSON.parse(value));
    sliceTargets = query.getAll("sliceReference").map((value) => JSON.parse(value));
    const references = Object.fromEntries(pieceTargets);
    return route.fulfill({ json: { scoreAdvance: 0, recordings: {},
      alignments: Object.fromEntries(audioOptions.map(({ url }) => [url,
        url === guide ? { ...fit(), offsetMs: null } : fit(references[url])])),
      sliceAlignments: Object.fromEntries(sliceTargets.map(([slice, recording, reference]) =>
        [slice, { recording, alignment: fit(reference, true) }])) } });
  });
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 55000 });
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  const audio = page.getByRole("dialog", { name: "Score audio" });
  await audio.getByRole("combobox", { name: "Alignment reference", exact: true }).selectOption(guide);
  await expect.poll(() => pieceTargets).toEqual([[take, guide], [alternate, guide]]);
  await audio.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  await page.getByRole("button", { name: "Add recording to mixer" }).click();
  const strip = page.getByRole("group", { name: "Added recording 1", exact: true });
  const source = strip.getByRole("button", { name: "Added recording 1 source" });
  await source.press("Enter");
  const picker = page.getByRole("dialog", { name: "Choose recording" });
  await expect(picker.getByRole("button", { name: "Choir reference.wav" })).toBeVisible();
  await picker.getByRole("button", { name: "Choir take.wav" }).press("Enter");
  await expect(picker).toBeHidden();
  await strip.getByRole("button", { name: "Alignment reference for Added recording 1" }).press("Enter");
  const slice = page.getByRole("dialog", { name: "Recording alignment reference" });
  await expect(slice.getByRole("combobox")).toHaveValue("piece");
  await slice.getByRole("combobox").selectOption(alternate);
  await expect.poll(() => sliceTargets.map(([, recording, reference]) => [recording, reference])).toEqual([[take, alternate]]);
  await slice.getByRole("button", { name: "Done" }).click();
  await expect(source).toHaveText("Choir take.wav (time warped)");
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  await expect(audio.getByRole("combobox", { name: "Alignment reference", exact: true })).toHaveValue(guide);
  await expect(audio.getByRole("region", { name: "Choir take.wav" }).locator("audio")).toHaveAttribute("src", take);
});

test("adds independently controlled tutti and voice recordings alongside the score", async ({ page }) => {
  test.setTimeout(105_000);
  const tutti = "/api/scores/warmup/audio/tutti", alto = "/api/scores/warmup/audio/alto";
  await catalog(page);
  await page.route("**/api/catalog", (route) => route.fulfill({ json: { scores: [{
    id: "warmup", name: "Evening Warmup.musicxml", path: "Evening Warmup.musicxml", ready: true, format: "musicxml",
    audioOptions: [{ name: "Full Choir.wav", url: tutti }, { name: "Alto.wav", url: alto }]
  }] } }));
  await page.route("**/api/scores/warmup/timing", (route) =>
    route.fulfill({ json: { scoreAdvance: null, recordings: { [tutti]: 0, [alto]: 0 }, alignments: { [tutti]: analyzed, [alto]: analyzed } } }));
  await page.route("**/api/scores/warmup/audio/*", (route) =>
    route.fulfill({ contentType: "audio/wav", body: toneWave(10) }));
  await page.addInitScript(() => {
    const media: Record<string, HTMLMediaElement> = {};
    Object.assign(window, { mixerMedia: media });
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.includes("/audio/")) media[new URL(this.src).pathname] = this;
      return play.call(this);
    };
  });
  const time = (url: string) => page.evaluate((path) => {
    const media = (window as Window & { mixerMedia?: Record<string, HTMLMediaElement> }).mixerMedia?.[path];
    return media && !media.paused ? media.currentTime : 0;
  }, url);
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 40000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  const add = page.getByRole("button", { name: "Add recording to mixer" });
  const first = page.getByRole("group", { name: "Added recording 1", exact: true });
  const second = page.getByRole("group", { name: "Added recording 2", exact: true });
  await add.click();
  await first.getByRole("button", { name: "Added recording 1 source" }).press("Enter");
  await page.getByRole("dialog", { name: "Choose recording" }).getByRole("button", { name: "Full Choir.wav" }).press("Enter");
  await first.getByRole("slider").fill("0.4");
  await add.click();
  await second.getByRole("button", { name: "Added recording 2 source" }).press("Enter");
  await page.getByRole("dialog", { name: "Choose recording" }).getByRole("button", { name: "Alto.wav" }).press("Enter");
  await expect(first.getByRole("button", { name: "Added recording 1 source" })).toHaveText("Full Choir.wav");
  await expect(second.getByRole("button", { name: "Added recording 2 source" })).toHaveText("Alto.wav");
  await play.click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible({ timeout: 15000 });
  await expect.poll(() => time(tutti), { timeout: 10000 }).toBeGreaterThan(.1);
  await expect.poll(() => time(alto)).toBeGreaterThan(.1);
  await second.getByRole("button", { name: /Remove/ }).click();
  await expect(second).toHaveCount(0);
  await expect.poll(() => time(alto)).toBe(0);
  await expect.poll(() => time(tutti)).toBeGreaterThan(.1);
  await page.reload();
  await expect(play).toBeEnabled({ timeout: 40000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  await expect(first.getByRole("button", { name: "Added recording 1 source" })).toHaveText("Full Choir.wav");
  await expect(first.getByRole("slider")).toHaveValue("0.4");
});

test("hides scores across reloads and closes the catalog when opening settings", async ({ page }) => {
  await catalog(page);
  await page.goto("/");
  const show = page.getByRole("button", { name: "Show hidden scores" });
  const score = page.locator(".score-item").first();
  await show.click();
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/settings") && response.request().method() === "PATCH" && response.ok());
  await page.getByRole("button", { name: "Hide Evening Warmup" }).click();
  await saved;
  await expect(score).toHaveCSS("opacity", "0.55");
  await page.reload();
  await expect(page.getByText("No matching scores.")).toBeVisible();
  await show.click();
  await page.getByRole("button", { name: "Show Evening Warmup" }).click();
  await score.click();
  await page.getByRole("button", { name: "Scores", exact: true }).click();
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  await expect(page.getByRole("complementary", { name: "Score catalog" })).toHaveCount(0);
  await expect(settings).toHaveAttribute("aria-expanded", "true");
});

test("filters score search by concert and puts management in Settings", async ({ page }) => {
  await catalog(page);
  await page.route("**/api/catalog", (route) => route.fulfill({ json: {
    groups: [{ id: "choir", name: "Test Choir" }],
    concerts: [{ id: "winter", groupId: "choir", name: "Winter", date: "2099-12-10", time: "19:30", scoreIds: ["warmup"] }],
    scores: [
      { id: "warmup", name: "Evening Warmup.musicxml", path: "Evening Warmup.musicxml", format: "musicxml", groups: [{ id: "choir", name: "Test Choir" }] },
      { id: "other", name: "Other Song.musicxml", path: "Other Song.musicxml", format: "musicxml", groups: [{ id: "choir", name: "Test Choir" }] }
    ]
  } }));
  await page.goto("/");
  const search = page.getByRole("complementary", { name: "Score catalog" });
  await expect(search.getByRole("button", { name: /Other Song/ })).toBeVisible();
  await search.getByRole("combobox", { name: "Concert" }).selectOption("winter");
  await expect(search.getByRole("button", { name: /Other Song/ })).toHaveCount(0);
  await expect(search.getByRole("button", { name: /Evening Warmup/ })).toBeVisible();
  await expect(search.getByText("Choirs and concerts")).toHaveCount(0);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Choirs and concerts", exact: true })).toBeVisible();
  const next = page.locator(".next-concert");
  await expect(next.getByText("Next concert")).toBeVisible();
  const name = (await next.getByText("Winter", { exact: true }).boundingBox())!;
  const date = (await next.getByText(/2099.*19:30/).boundingBox())!;
  expect(date.x).toBeGreaterThan(name.x);
  expect(Math.abs(date.y - name.y)).toBeLessThan(4);
  await expect(page.getByRole("button", { name: "Leave choir", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Manage concerts" }).click();
  await expect(page.getByRole("button", { name: "Add concert", exact: true })).toBeVisible();
  await expect(page.getByText("≈ 0:06")).toBeVisible();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Duplicate" })).toBeVisible();
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Edit concert" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add scores" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel edit" }).click();
  await page.mouse.click(3, 3);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("dismisses a successful invitation notice after five seconds", async ({ page, context, baseURL }) => {
  await catalog(page);
  await page.clock.install();
  await context.addCookies([{
    name: "sheetplayer_invite_result",
    value: encodeURIComponent(JSON.stringify({ accent: "#123456", secondaryAccent: "#abcdef" })),
    url: baseURL!
  }]);
  await page.goto("/");
  const notice = page.getByText("Welcome! Your invitation has granted access to its choir group.");
  await expect(notice).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(notice).toBeHidden();
});

test("uses synthesized playback when a selected recording cannot load", async ({ page }) => {
  await catalog(page, true);
  await page.route("**/api/scores/warmup/audio/alto", (route) => route.fulfill({ status: 404 }));
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  const source = page.getByLabel("Alt audio source");
  await source.selectOption({ label: "TeachMe" });
  await play.click();
  await expect(page.getByRole("alert")).toContainText("Using synthesized audio for Alt");
  await expect(source).toHaveValue("virtual");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(page.locator(".position")).not.toHaveText(/^0:00\s*\//);
});

test("plays the score without requesting a selected recording whose analysis is pending", async ({ page }) => {
  test.setTimeout(60_000);
  await catalog(page, true, "Alto.wav");
  await page.addInitScript(() => {
    localStorage.setItem("sheetplayer-pending-settings", JSON.stringify({ globalAudioSource: "recorded" }));
    localStorage.setItem("sheetplayer-recording-offsets:warmup", JSON.stringify({ "/api/scores/warmup/audio/alto": 0 }));
  });
  let releaseAnalysis!: () => void;
  const analysisAllowed = new Promise<void>((resolve) => { releaseAnalysis = resolve; });
  await page.route("**/api/scores/warmup/timing", async (route) => {
    await analysisAllowed;
    await route.fulfill({ json: { scoreAdvance: null, recordings: {} } });
  });
  await page.route("**/api/scores/warmup/audio/alto", (route) =>
    route.fulfill({ contentType: "audio/wav", body: toneWave(6) }));
  let recordingRequests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/audio/alto")) recordingRequests++;
  });
  try {
    await page.goto("/?score=warmup");
    const play = page.getByRole("button", { name: "Play", exact: true });
    await expect(play).toBeEnabled({ timeout: 35000 });
    await play.click();
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible({ timeout: 10000 });
    expect(recordingRequests).toBe(0);
  } finally {
    releaseAnalysis();
  }
});

test("uses cached automatic renditions and restores the detected offset after clearing a manual edit", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const starts: AudioBuffer[] = [];
    Object.assign(window, { auditionStarts: starts });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer && this.buffer.duration >= 5.9) starts.push(this.buffer);
      return start.apply(this, args);
    };
  });
  const alto = "/api/scores/warmup/audio/alto", other = "/api/scores/warmup/audio/other";
  const teachme = "/api/scores/warmup/audio/teachme";
  await catalog(page);
  await page.route("**/api/scores/warmup/recordings", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/catalog", (route) => route.fulfill({ json: { scores: [{
    id: "warmup", name: "Evening Warmup.musicxml", path: "Evening Warmup.musicxml", ready: true, format: "musicxml",
    audioOptions: [{ name: "Alto.wav", url: alto }, { name: "Other.wav", url: other }, { name: "TeachMes/Full Choir.wav", url: teachme }]
  }] } }));
  let manual: number | null = null;
  let analysisRequests = 0;
  let requestedVoices: number[] | undefined;
  let anchorWrite: { offsets: Record<number, number>; revision: string } | undefined;
  let analysis = {
    offsetMs: 237, gain: 1, fits: { original: .55, speed: .7, warp: .83 }, revision: "initial", offsets: {} as Record<number, number>,
    available: { speed: true, warp: true }, preferred: "warp",
    anchors: [{ index: 1, score: 2, recording: 2.4, automatic: 2.4, fit: .23, min: 2, max: 3, affectedFrom: 0, affectedTo: 4 },
      { index: 2, score: 4, recording: 4.7, automatic: 4.7, fit: .55, min: 4, max: 5, affectedFrom: 2, affectedTo: 6 }]
  };
  let releaseRefinement!: () => void;
  const refinement = new Promise<void>((resolve) => { releaseRefinement = resolve; });
  await page.route("**/api/scores/warmup/timing*", async (route) => {
    if (route.request().method() === "PATCH") {
      const data = route.request().postDataJSON();
      if ("offsets" in data) {
        if (data.preview) {
          await refinement;
          return route.fulfill({ contentType: "audio/wav", body: toneWave(6) });
        }
        anchorWrite = data;
        analysis = { ...analysis, revision: data.offsets[1] ? "edited" : "initial", offsets: data.offsets,
          anchors: analysis.anchors.map((point) => ({ ...point, recording: point.automatic + (data.offsets[point.index] ?? 0) / 1000 })) };
        return route.fulfill({ json: analysis });
      }
      manual = data.advance;
      return route.fulfill({ json: { advance: manual } });
    }
    const choice = new URL(route.request().url()).searchParams.get("voices");
    requestedVoices = choice ? JSON.parse(choice)[1] : undefined;
    return route.fulfill({ json: { scoreAdvance: 40, recordings: manual === null ? {} : { [alto]: manual }, alignments: {
      [alto]: { ...analysis, voices: requestedVoices },
      [teachme]: { offsetMs: 0, gain: 1, fits: { original: .99, speed: null, warp: null },
        available: { speed: false, warp: false }, preferred: "original" },
      [other]: { offsetMs: 0, gain: 1, fits: { original: .9, speed: .8, warp: .84 },
        available: { speed: false, warp: true }, preferred: "original" }
    } } });
  });
  await page.route(/\/api\/scores\/warmup\/audio\//, (route) => {
    if (route.request().method() !== "GET") analysisRequests++;
    return route.fulfill({ contentType: "audio/wav", body: toneWave(6) });
  });
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 45000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  await expect(page.getByRole("button", { name: "Added recording 1 source" })).toHaveText("Other.wav");
  await page.getByRole("button", { name: "Remove Added recording 1" }).click();
  const chooser = page.getByRole("button", { name: "Mute voices", exact: true });
  if (isMobile) await expect(chooser).toBeHidden();
  else await expect(chooser).toBeVisible();
  if (isMobile) await page.getByRole("button", { name: "Score audio", exact: true }).click();
  else await page.keyboard.press("Alt+a");
  const recording = page.getByRole("region", { name: "Alto.wav" });
  const versions = recording.getByLabel("Recording version");
  const player = recording.locator("audio");
  const offset = recording.getByLabel("Advance (ms)", { exact: true });
  await expect(versions).toHaveValue("auto");
  await expect(versions.locator('option[value="warp"]')).toContainText("Pitch fit 83 / 100");
  await expect(player).toHaveAttribute("src", /processed=warp&analysis=initial$/);
  await expect(offset).toHaveValue("197");
  const otherRecording = page.getByRole("region", { name: "Other.wav" });
  const otherVersions = otherRecording.getByLabel("Recording version");
  await expect(otherVersions.locator('option[value="speed"]')).toHaveAttribute("disabled", "");
  await otherVersions.selectOption("warp");
  await expect(otherRecording.locator("audio")).toHaveAttribute("src", /processed=warp$/);
  await otherVersions.selectOption("auto");
  await expect(otherRecording.locator("audio")).toHaveAttribute("src", /other$/);
  await versions.selectOption("speed");
  await expect(player).toHaveAttribute("src", /processed=speed&analysis=initial$/);
  await versions.selectOption("original");
  await expect(player).toHaveAttribute("src", /alto$/);
  await offset.fill("85");
  await offset.blur();
  await expect.poll(() => manual).toBe(85);
  await offset.fill("");
  await offset.blur();
  await expect.poll(() => manual).toBeNull();
  await expect(offset).toHaveValue("197");
  await expect(player).toHaveAttribute("src", /processed=warp&analysis=initial$/);
  if (!isMobile) {
    await versions.focus();
    await page.keyboard.press("Alt+w");
    await expect(player).toHaveAttribute("src", /alto$/);
    await page.keyboard.press("Alt+w");
    await expect(versions).toHaveValue("warp");
  }
  await recording.getByRole("button", { name: "Adjust local timing" }).click();
  const editor = page.getByRole("dialog", { name: "Adjust local timing" });
  await expect(editor.getByRole("button", { name: "Play preview" })).toBeVisible();
  await expect(editor.getByText(/Preview 0–6 s/)).toBeVisible();
  await expect(editor.locator(".affected-passage")).toBeVisible();
  await editor.getByRole("button", { name: "Play preview" }).click();
  const canvas = editor.locator("canvas");
  const waveform = await canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL());
  await page.evaluate(() => {
    const starts = (window as Window & { auditionStarts?: AudioBuffer[] }).auditionStarts ?? [];
    Object.assign(window, { lastAudition: starts.at(-1), auditionCount: starts.length });
  });
  try {
    await editor.getByRole("slider", { name: "Fine advance" }).fill("80");
    await expect.poll(() => canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL())).not.toBe(waveform);
    await expect.poll(() => page.evaluate(() => {
      const state = window as Window & { auditionStarts?: AudioBuffer[]; lastAudition?: AudioBuffer; auditionCount?: number };
      return state.auditionStarts?.slice(state.auditionCount).some((buffer) => buffer !== state.lastAudition);
    })).toBe(true);
  } finally {
    releaseRefinement();
  }
  await editor.getByRole("button", { name: "Stop preview" }).click();
  await expect(editor.getByLabel("Measure", { exact: true })).toHaveValue("2");
  await expect(editor.getByLabel("Beat", { exact: true })).toHaveValue("1");
  await expect(editor.getByRole("group", { name: "Score alignment overview" }).getByRole("button")).toHaveCount(2);
  await expect(editor.locator(".waveforms .timing-mark")).toHaveCount(1);
  await editor.getByRole("button", { name: "Next beat" }).click();
  await expect(editor.getByLabel("Beat", { exact: true })).toHaveValue("2");
  await editor.getByRole("slider", { name: "Fine advance" }).fill("50");
  await expect(editor.locator(".waveforms .timing-mark")).toHaveCount(2);
  await editor.getByRole("button", { name: "Reset to 0 ms" }).click();
  await editor.getByRole("button", { name: "Previous beat" }).click();
  await editor.getByRole("button", { name: "Next measure" }).click();
  await expect(editor.getByLabel("Measure", { exact: true })).toHaveValue("3");
  const measure = editor.getByLabel("Measure", { exact: true });
  await measure.fill("2");
  await measure.blur();
  const beat = editor.getByLabel("Beat", { exact: true });
  await beat.fill("2");
  await beat.blur();
  await expect(beat).toHaveValue("2");
  await editor.getByRole("button", { name: "Previous beat" }).click();
  await expect(editor.getByText("80 ms", { exact: true })).toBeVisible();
  expect(anchorWrite).toBeUndefined();
  await editor.getByRole("button", { name: "Play through" }).click();
  await expect(editor.getByRole("button", { name: "Pause playback" })).toBeVisible();
  await expect(editor.getByText("Buffering playback…", { exact: true })).toBeHidden();
  await editor.getByRole("button", { name: "Pause playback" }).click();
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(editor).toBeHidden();
  await expect.poll(() => anchorWrite).toMatchObject({ offsets: { 1: 80 }, revision: "initial" });
  await expect(player).toHaveAttribute("src", /processed=warp&analysis=edited$/);
  await recording.getByRole("button", { name: "Adjust local timing" }).click();
  await expect(editor.getByText("80 ms", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Reset to 0 ms" }).click();
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(editor).toBeHidden();
  await expect.poll(() => anchorWrite).toMatchObject({ offsets: { 1: 0 }, revision: "edited" });
  await expect(player).toHaveAttribute("src", /processed=warp&analysis=initial$/);
  const soprano = recording.getByRole("button", { name: "Sopran", exact: true });
  await soprano.click();
  await expect.poll(() => requestedVoices).toEqual([0, 1]);
  await expect(player).toHaveAttribute("src", /analysis=initial&voices=0,1$/);
  await soprano.click();
  await expect.poll(() => requestedVoices).toBeUndefined();
  await expect(player).toHaveAttribute("src", /analysis=initial$/);
  expect(analysisRequests).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem("sheetplayer-mixer-recordings:warmup"))).toBe("[]");
});

test("refreshes the fit graph for pitch correction, local previews and saved timing", async ({ page }) => {
  test.setTimeout(75_000);
  const alto = "/api/scores/warmup/audio/alto";
  await catalog(page, false, "Alto.wav");
  await page.route("**/api/scores/warmup/recordings", (route) => route.fulfill({ json: [] }));
  let edited = false;
  const alignment = () => ({
    offsetMs: 0, gain: 1, fits: { original: .3, speed: null, warp: .4 }, revision: edited ? "edited" : "initial",
    available: { speed: false, warp: true }, preferred: "warp", pitchAvailable: true,
    correctedFit: { overall: .8, local: [null, edited ? .92 : .72, .85, null] },
    offsets: edited ? { 1: 80 } : {},
    anchors: [{ index: 1, score: 2, recording: edited ? 2.48 : 2.4, automatic: 2.4, fit: .23,
      min: 2, max: 3, affectedFrom: 0, affectedTo: 4 },
    { index: 2, score: 4, recording: 4.7, automatic: 4.7, fit: .55, min: 4, max: 5, affectedFrom: 2, affectedTo: 6 }]
  });
  let pitchPreview = false;
  await page.route("**/api/scores/warmup/timing*", (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON();
      if (body.preview) {
        pitchPreview = body.correctPitch;
        return route.fulfill({ contentType: "audio/wav", body: toneWave(6),
          headers: { "x-sheetplayer-preview-fit": "[[1,88],[2,85]]" } });
      }
      edited = true;
      return route.fulfill({ json: alignment() });
    }
    return route.fulfill({ json: { scoreAdvance: 0, recordings: {}, alignments: { [alto]: alignment() } } });
  });
  await page.route("**/api/scores/warmup/audio/alto*", (route) => route.fulfill({ contentType: "audio/wav", body: toneWave(6) }));
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 35000 });
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  const recording = page.getByRole("region", { name: "Alto.wav" });
  const editor = page.getByRole("dialog", { name: "Adjust local timing" });
  const open = recording.getByRole("button", { name: "Adjust local timing" });
  const pitch = recording.getByRole("button", { name: "Gentle pitch correction" });
  await open.click();
  await expect(editor.getByRole("button", { name: "Jump to 2.0 seconds, fit 23" })).toBeVisible();
  await editor.getByRole("button", { name: "Done" }).click();
  await pitch.click();
  await expect(recording.locator("audio")).toHaveAttribute("src", /pitch=1$/);
  await open.click();
  await expect(editor.getByRole("button", { name: "Jump to 2.0 seconds, fit 72" })).toBeVisible();
  await editor.getByRole("slider", { name: "Fine advance" }).fill("80");
  await expect(editor.getByRole("button", { name: "Jump to 2.0 seconds, fit 88" })).toBeVisible();
  expect(pitchPreview).toBe(true);
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(recording.locator("audio")).toHaveAttribute("src", /analysis=edited.*pitch=1$/);
  await open.click();
  await expect(editor.getByRole("button", { name: "Jump to 2.0 seconds, fit 92" })).toBeVisible();
});

test("keeps local timing editable after choosing a recording start point", async ({ page }) => {
  test.setTimeout(60_000);
  const alto = "/api/scores/warmup/audio/alto";
  await catalog(page, false, "Alto.wav");
  await page.route("**/api/scores/warmup/recordings", (route) => route.fulfill({ json: [] }));
  const alignment = {
    offsetMs: 0, gain: 1, fits: { original: .3, speed: null, warp: .4 }, revision: "initial",
    available: { speed: false, warp: true }, preferred: "warp",
    automaticMap: [{ score: 0, recording: 0 }, { score: 6, recording: 6 }],
    anchors: [{ index: 1, score: 2, recording: 2.4, automatic: 2.4, fit: .23, min: 2, max: 3,
      affectedFrom: 0, affectedTo: 4 }]
  };
  let localPreview: Record<string, unknown> | undefined;
  let savedTiming: Record<string, unknown> | undefined;
  await page.route("**/api/scores/warmup/timing*", (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON();
      if (body.preview) {
        localPreview = body;
        return route.fulfill({ contentType: "audio/wav", body: toneWave(6), headers: {
          "x-sheetplayer-preview-map": JSON.stringify(alignment.automaticMap),
          "x-sheetplayer-preview-fit": "[[1,40]]"
        } });
      }
      savedTiming = body;
      return route.fulfill({ json: { ...alignment, revision: "edited", offsets: body.offsets, opening: body.opening } });
    }
    return route.fulfill({ json: { scoreAdvance: 0, recordings: {}, alignments: { [alto]: alignment } } });
  });
  await page.route("**/api/scores/warmup/audio/alto*", (route) => {
    const preview = new URL(route.request().url()).searchParams.get("preview");
    const [start, duration] = preview?.split(",").map(Number) ?? [0, 6];
    return route.fulfill({ contentType: "audio/wav", body: toneWave(duration),
      headers: { "x-sheetplayer-preview-start": String(start) } });
  });
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 35000 });
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  await page.getByRole("button", { name: "Adjust local timing" }).click();
  const editor = page.getByRole("dialog", { name: "Adjust local timing" });
  const original = editor.getByLabel("Original recording");
  await expect.poll(() => original.evaluate((audio: HTMLAudioElement) => Number.isFinite(audio.duration) && audio.duration > 0)).toBe(true);
  await original.evaluate((audio: HTMLAudioElement) => { audio.currentTime = 1.25; });
  await editor.getByRole("button", { name: "Use this point" }).click();
  await expect(editor.getByLabel("Beat", { exact: true })).toHaveValue("2");
  const fineAdvance = editor.getByRole("slider", { name: "Fine advance" });
  await expect(fineAdvance).toBeEnabled();
  await fineAdvance.fill("80");
  await expect.poll(() => Object.values((localPreview?.offsets as Record<string, number> | undefined) ?? {})).toContain(80);
  await expect(editor.getByText("80 ms", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Done" }).click();
  await expect.poll(() => savedTiming).toMatchObject({ opening: { score: 2, recording: 1.25 } });
});

test("records beat taps over the original, replays over the warp and deletes a run", async ({ page }) => {
  test.setTimeout(60_000);
  const alto = "/api/scores/warmup/audio/alto";
  await catalog(page, false, "Alto.wav");
  await page.route("**/api/scores/warmup/recordings", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/scores/warmup/timing*", (route) => route.fulfill({ json: { scoreAdvance: 0, recordings: {}, alignments: {
    [alto]: { offsetMs: 0, gain: 1, fits: { original: .4, speed: null, warp: .7 }, revision: "initial",
      available: { speed: false, warp: true }, preferred: "warp",
      automaticMap: [{ score: 0, recording: 1.4 }, { score: 6, recording: 7.4 }],
      anchors: [{ index: 1, score: 2, recording: 3.4, automatic: 3.4, fit: .23, min: 2, max: 4, affectedFrom: 0, affectedTo: 4 }] }
  } } }));
  await page.route("**/api/scores/warmup/audio/alto*", (route) => {
    const preview = new URL(route.request().url()).searchParams.get("preview");
    const [start, duration] = preview?.split(",").map(Number) ?? [0, 8];
    return route.fulfill({ contentType: "audio/wav", body: toneWave(duration),
      headers: { "x-sheetplayer-preview-start": String(start) } });
  });
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 35000 });
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  await page.getByRole("button", { name: "Adjust local timing" }).click();
  const editor = page.getByRole("dialog", { name: "Adjust local timing" });
  await editor.getByRole("button", { name: "Beat taps", exact: true }).click();
  const tapStart = page.waitForRequest((request) => {
    const query = new URL(request.url()).searchParams;
    return query.get("preview") === "3,5" && !query.has("processed");
  });
  await editor.getByRole("button", { name: "Record tap run" }).click();
  await tapStart;
  const tap = editor.getByRole("button", { name: "Tap beat" });
  await expect(tap).toBeEnabled();
  const [target, panel] = await Promise.all([
    tap.boundingBox(), editor.getByRole("region", { name: "Beat tap runs" }).boundingBox()
  ]);
  expect(target!.height).toBeGreaterThanOrEqual(100);
  expect(target!.width).toBeGreaterThanOrEqual(panel!.width - 2);
  await expect.poll(() => editor.locator(".waveforms .cursor").evaluate((element) =>
    Number.parseFloat((element as HTMLElement).style.left))).toBeGreaterThan(0);
  await tap.press("Space");
  await expect(editor.getByText("1 tap", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Finish run" }).click();
  await expect(editor.getByRole("combobox", { name: "Tap run", exact: true })).toHaveValue("0");
  await expect(editor.getByRole("button", { name: "Use tap runs" })).toBeEnabled();
  await expect(editor.locator(".waveforms .tap-line")).toHaveCount(1);
  const replay = page.waitForRequest((request) => {
    const query = new URL(request.url()).searchParams;
    return query.has("preview") && query.get("processed") === "warp";
  });
  await editor.getByRole("button", { name: "Play taps over recording" }).click();
  await replay;
  await editor.getByRole("button", { name: "Stop replay" }).click();
  await editor.getByRole("button", { name: "Delete run" }).click();
  await expect(editor.getByRole("button", { name: "Use tap runs" })).toBeDisabled();
});

test("shows a quiet right-channel recording in the timing editor", async ({ page }) => {
  test.setTimeout(60_000);
  await catalog(page, true, "Alto.wav");
  await page.addInitScript(() => {
    const starts: number[] = [];
    Object.assign(window, { timingTakeStarts: starts });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      if (this.buffer?.numberOfChannels === 2 && this.buffer.sampleRate === 22050) starts.push(args[1] ?? 0);
      Reflect.apply(start, this, args);
    };
  });
  const mono = toneWave(8);
  const stereo = Buffer.alloc(44 + (mono.length - 44) * 2);
  mono.copy(stereo, 0, 0, 44);
  stereo.writeUInt32LE(stereo.length - 8, 4);
  stereo.writeUInt16LE(2, 22);
  stereo.writeUInt32LE(mono.readUInt32LE(24) * 4, 28);
  stereo.writeUInt16LE(4, 32);
  stereo.writeUInt32LE(stereo.length - 44, 40);
  for (let i = 0; i < (mono.length - 44) / 2; i++) {
    stereo.writeInt16LE(Math.round(mono.readInt16LE(44 + i * 2) / 100), 46 + i * 4);
  }
  await page.route(/\/api\/scores\/warmup\/audio\/alto(?:\?|$)/, (route) =>
    route.fulfill({ contentType: "audio/wav", body: stereo, headers: { "x-sheetplayer-preview-start": "0" } }));
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 30000 });
  await page.getByRole("button", { name: "Score audio", exact: true }).click();
  const clip = page.waitForRequest((request) => new URL(request.url()).searchParams.has("preview"));
  await page.getByRole("button", { name: "Adjust timing", exact: true }).click();
  expect(new URL((await clip).url()).searchParams.get("preview")).toBe("0,17");
  const editor = page.getByRole("dialog", { name: "Adjust recording timing" });
  await expect(editor.getByRole("button", { name: "Play preview" })).toBeVisible();
  await expect.poll(() => editor.locator("canvas").evaluate((element: HTMLCanvasElement) => {
    const row = element.getContext("2d")!.getImageData(0, Math.round(element.height * .87), element.width, 1).data;
    return row.filter((value, index) => index % 4 === 3 && value > 0).length;
  })).toBeGreaterThan(100);
  const starts = () => page.evaluate(() => (window as Window & { timingTakeStarts?: number[] }).timingTakeStarts ?? []);
  await editor.getByRole("button", { name: "Play preview" }).click();
  await expect.poll(async () => (await starts()).length).toBe(1);
  await editor.getByRole("slider", { name: "Fine advance" }).evaluate((slider: HTMLInputElement) => {
    for (let advance = 1; advance <= 80; advance++) {
      slider.value = String(advance);
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await expect.poll(async () => (await starts()).length).toBe(2);
  await expect(editor.getByText("80 ms", { exact: true })).toBeVisible();
  await editor.getByLabel("Preview section").selectOption("2");
  await expect(editor.getByText(/Preview from 4 s/)).toBeVisible();
  const priorStarts = (await starts()).length;
  await editor.getByRole("button", { name: "Play preview" }).click();
  await expect.poll(async () => (await starts()).length).toBeGreaterThanOrEqual(priorStarts + 2);
  const base = editor.getByLabel("Base advance (seconds)");
  await base.fill("25");
  await base.press("Tab");
  await expect(editor.getByText("25000 ms", { exact: true })).toBeVisible();
  await expect(editor.getByRole("slider", { name: "Fine advance" })).toHaveAttribute("step", "1");
});

test("uses the chosen instrument and metronome sound during playback", async ({ page }) => {
  await catalog(page);
  await page.addInitScript(() => {
    const sound = { programs: [] as number[], clicks: 0, clickGain: 0, synthInMix: false, volumes: {} as Record<number, number> };
    Object.assign(window, { rehearsalSound: sound });
    const inputs = new WeakSet<AudioNode>();
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args: [AudioNode | AudioParam, number?, number?]) {
      const destination: unknown = args[0];
      if (destination instanceof DynamicsCompressorNode) inputs.add(this);
      if (this instanceof AudioBufferSourceNode && destination instanceof GainNode &&
          Math.abs((this.buffer?.duration ?? 0) - 0.024) < 0.001) sound.clickGain = destination.gain.value;
      if (destination instanceof AudioNode && inputs.has(destination) &&
          (this instanceof AudioWorkletNode || this instanceof ScriptProcessorNode)) sound.synthInMix = true;
      return Reflect.apply(connect, this, args);
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, transfer) {
      if (message.cmd === "alphaSynth.setChannelVolume") sound.volumes[message.channel] = message.volume;
      if (message.cmd === "alphaSynth.loadMidi" && message.midi instanceof Float64Array) {
        const midi = message.midi;
        sound.programs = [];
        for (let i = 3 + midi[2]; i < midi.length; i += 7) {
          if (midi[i] === 192) sound.programs.push(midi[i + 4]);
        }
      }
      post.call(this, message, Array.isArray(transfer) ? { transfer } : transfer);
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
      if (Math.abs((this.buffer?.duration ?? 0) - 0.024) < 0.001) sound.clicks++;
      start.call(this, when, offset, duration);
    };
  });

  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  const mixer = page.getByRole("button", { name: "Voice mixer", exact: true });
  await mixer.click();
  const instrument = page.getByRole("combobox", { name: "Default instrument", exact: true });
  await instrument.selectOption("73");
  const soundSelect = page.getByLabel("Metronome sound");
  await expect(soundSelect.locator("option")).toHaveText(["Classic click", "Woodblock", "Claves", "Rim click", "Cowbell", "Electronic beep"]);
  await soundSelect.selectOption("rim");
  await page.getByRole("button", { name: "Even out volume", exact: true }).click();
  await page.getByRole("slider", { name: "Metronome volume", exact: true }).fill("0.4");
  await page.getByRole("button", { name: "Practice tools", exact: true }).click();
  await page.getByRole("button", { name: "Metronome", exact: true }).click();
  await expect(mixer).toHaveAttribute("aria-expanded", "false");
  await mixer.click();
  const focus = page.getByRole("button", { name: "Focus Metronome", exact: true });
  const mute = page.getByRole("button", { name: "Mute Metronome", exact: true });
  const solo = page.getByRole("button", { name: "Solo Metronome", exact: true });
  const sound = () => page.evaluate(() => (window as Window & {
    rehearsalSound?: { programs: number[]; clicks: number; clickGain: number; synthInMix: boolean; volumes: Record<number, number> };
  }).rehearsalSound!);
  const voicePeak = async () => Math.max(...Object.values((await sound()).volumes));
  await expect.poll(voicePeak).toBeCloseTo(1);
  await focus.click();
  await expect(focus).toHaveAttribute("aria-pressed", "true");
  await expect.poll(voicePeak).toBeLessThan(1);
  await focus.click();
  await solo.click();
  await expect(solo).toHaveAttribute("aria-pressed", "true");
  await expect.poll(voicePeak).toBe(0);
  await play.click();

  await expect.poll(async () => [...new Set((await sound()).programs)]).toEqual([73]);
  await expect.poll(async () => (await sound()).clicks).toBeGreaterThan(0);
  expect((await sound()).clickGain).toBeCloseTo(0.4);
  await expect.poll(async () => (await sound()).synthInMix).toBe(true);
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  const mutedClicks = (await sound()).clicks;
  const position = page.getByRole("slider", { name: "Playback position" });
  const mutedAt = Number(await position.inputValue());
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(mutedAt + 1);
  expect((await sound()).clicks).toBe(mutedClicks);
  await mute.click();
  await expect.poll(async () => (await sound()).clicks).toBeGreaterThan(mutedClicks);
  await solo.click();
  const beforeChange = Number(await position.inputValue());
  await page.getByRole("combobox", { name: "Alt instrument", exact: true }).selectOption("11");
  await expect.poll(async () => [...new Set((await sound()).programs)].sort((a, b) => a - b)).toEqual([11, 73]);
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(beforeChange);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.reload();
  await mixer.click();
  await expect(instrument).toHaveValue("73");
  await expect(page.getByRole("combobox", { name: "Alt instrument", exact: true })).toHaveValue("11");
  await expect(soundSelect).toHaveValue("rim");
  await expect(page.getByRole("slider", { name: "Metronome volume", exact: true })).toHaveValue("0.4");
});

test("aligns a recording selected while another recording is playing", async ({ page }) => {
  await catalog(page);
  const soprano = "/api/scores/warmup/audio/file-1";
  const alto = "/api/scores/warmup/audio/file-2";
  await page.route("**/api/catalog", (route) => route.fulfill({ json: {
    scores: [{
      id: "warmup", name: "Evening Warmup.musicxml", path: "Evening Warmup.musicxml", format: "musicxml", ready: true,
      audioOptions: [{ name: "Sopran.wav", url: soprano }, { name: "Alt.wav", url: alto }]
    }]
  } }));
  await page.route("**/api/scores/warmup/timing", (route) =>
    route.fulfill({ json: { scoreAdvance: 0, recordings: { [soprano]: 0, [alto]: 0 }, alignments: { [soprano]: analyzed, [alto]: analyzed } } }));
  const wave = toneWave(8);
  await page.route("**/api/scores/warmup/audio/file-*", (route) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    if (!range) return route.fulfill({ body: wave, contentType: "audio/wav" });
    const first = Number(range[1]);
    const last = range[2] ? Math.min(Number(range[2]), wave.length - 1) : wave.length - 1;
    return route.fulfill({
      status: 206, body: wave.subarray(first, last + 1), contentType: "audio/wav",
      headers: { "content-range": "bytes " + first + "-" + last + "/" + wave.length, "accept-ranges": "bytes" }
    });
  });
  await page.addInitScript(() => {
    const media = new Set<HTMLMediaElement>();
    Object.assign(window, { rehearsalMedia: media });
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { media.add(this); return play.call(this); };
  });

  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Voice mixer", exact: true }).click();
  const sopranoSource = page.getByRole("combobox", { name: "Sopran audio source", exact: true });
  await sopranoSource.selectOption("virtual");
  await page.getByRole("combobox", { name: "Alt audio source", exact: true }).selectOption(alto);
  await play.click();
  const clocks = () => page.evaluate(() => {
    const media = (window as Window & { rehearsalMedia?: Set<HTMLMediaElement> }).rehearsalMedia ?? [];
    return [...media].filter((element) => !element.paused).map((element) => element.currentTime);
  });
  await expect.poll(async () => (await clocks())[0] ?? 0).toBeGreaterThan(0.7);
  await sopranoSource.selectOption(soprano);
  await expect.poll(async () => {
    const times = await clocks();
    return times.length === 2 ? Math.abs(times[0] - times[1]) : Infinity;
  }, { timeout: 1100 }).toBeLessThan(0.12);
});

test("renders Smooth at a stable scale from the first visible layout", async ({ page }) => {
  await catalog(page);
  await page.addInitScript(() => {
    sessionStorage.setItem("sheetplayer-follow", "smooth");
    const heights: number[] = [];
    Object.assign(window, { smoothRenderHeights: heights });
    document.addEventListener("alphaTab.renderFinished", (event) => {
      const height = (event as CustomEvent<{ totalHeight: number }>).detail.totalHeight;
      if (height > 0) heights.push(Math.round(height));
    }, true);
  });
  await page.goto("/?score=warmup");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled({ timeout: 16000 });
  const dimensions = () => page.evaluate(() => ({
    heights: (window as Window & { smoothRenderHeights?: number[] }).smoothRenderHeights ?? [],
    viewport: document.querySelector<HTMLElement>(".notation")!.clientHeight
  }));
  await expect.poll(async () => (await dimensions()).heights.length).toBeGreaterThan(0);
  const { heights, viewport } = await dimensions();
  expect(heights[0]).toBeLessThanOrEqual(viewport + 1);
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(3);
});
