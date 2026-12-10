import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const xml = readFileSync(new URL("./fixtures/warmup.musicxml", import.meta.url), "utf8");

async function catalog(page: Page, stems = false) {
  await page.route("**/api/catalog", (route) => route.fulfill({
    json: { scores: [{ id: "warmup", name: "Evening Warmup.musicxml", path: "Warmups/Evening Warmup.musicxml",
      format: "musicxml", ready: true, modifiedAt: null, size: null,
      audioTracks: stems ? { alto: "/api/scores/warmup/audio/alto" } : {} }], error: null }
  }));
  await page.route("**/api/scores/warmup/musicxml", (route) => route.fulfill({ contentType: "application/xml", body: xml }));
}

test("finds a score, opens a shared address and recovers from a score request error", async ({ page }) => {
  await catalog(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Scores" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Choose a score" })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Filter scores" });
  await expect(page.getByRole("button", { name: /Evening Warmup/ })).toBeVisible();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await search.fill("unknown");
  await expect(page.getByText("No matching scores.")).toBeVisible();
  await search.fill("warmup");
  await page.getByRole("button", { name: /Evening Warmup/ }).click();
  await expect(page).toHaveURL(/[?&]score=warmup/);
  await expect(page.getByRole("heading", { name: "Evening Warmup" })).toBeFocused();
  await page.getByLabel("Sheet music").scrollIntoViewIfNeeded();
  await expect(page.getByLabel("Sheet music").locator("svg").first()).toBeVisible({ timeout: 15000 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Evening Warmup" })).toBeVisible();
  await page.route("**/api/scores/warmup/musicxml", (route) => route.fulfill({ status: 503, json: { message: "Conversion temporarily unavailable." } }), { times: 1 });
  await page.getByRole("button", { name: /Evening Warmup/ }).click();
  await expect(page.getByRole("alert")).toHaveText("Conversion temporarily unavailable.");
  await page.getByRole("button", { name: "Retry score" }).click();
  await page.getByLabel("Sheet music").scrollIntoViewIfNeeded();
  await expect(page.getByLabel("Sheet music").locator("svg").first()).toBeVisible({ timeout: 15000 });
});

test("rehearses one voice at a slower tempo, looping a measure", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.getByLabel("Show").selectOption({ label: "Alt" });
  const focus = page.getByRole("button", { name: "Focus Alt" });
  const mute = page.getByRole("button", { name: "Mute Sopran" });
  await focus.click();
  await mute.click();
  const solo = page.getByRole("button", { name: "Solo Alt" });
  await solo.click();
  await expect(solo).toHaveAttribute("aria-pressed", "true");
  await expect(focus).toHaveAttribute("aria-pressed", "true");
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Speed").selectOption({ label: "75%" });
  await expect(page.getByLabel("Speed")).toHaveValue("0.75");
  await page.getByLabel("Zoom").selectOption({ label: "125%" });
  for (const label of ["Metronome", "Follow", "Continuous staff"]) {
    const control = page.getByRole("button", { name: label, exact: true });
    const initial = await control.getAttribute("aria-pressed");
    await control.click();
    await expect(control).toHaveAttribute("aria-pressed", initial === "true" ? "false" : "true");
    await control.click();
  }
  await page.getByLabel("Transpose").selectOption({ label: "+2" });
  await page.getByLabel("Transpose").selectOption({ label: "0" });
  await page.getByLabel("Measure", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect.poll(async () => Number(await page.getByRole("slider", { name: "Playback position" }).inputValue())).toBeCloseTo(2, 1);
  await page.getByRole("button", { name: "Loop", exact: true }).click();
  await page.getByLabel("From measure").fill("2");
  await page.getByLabel("Through measure").fill("2");
  await page.getByRole("button", { name: "Set loop" }).click();
  await expect(page.getByRole("button", { name: "Loop", exact: true })).toHaveAttribute("aria-pressed", "true");
  await play.click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect.poll(async () => Number(await page.getByRole("slider", { name: "Playback position" }).inputValue())).toBeGreaterThan(2);
  await page.waitForTimeout(2800);
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  expect(Number(await page.getByRole("slider", { name: "Playback position" }).inputValue())).toBeLessThan(4.2);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(play).toBeVisible();
  await page.getByRole("button", { name: "Clear loop" }).click();
  await expect(page.getByRole("button", { name: "Loop", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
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
  expect((await request.get("/manifest.webmanifest")).ok()).toBe(true);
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

test("starts TeachMe at the selected score position and rate", async ({ page }) => {
  await catalog(page, true);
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
      analyser = this.createAnalyser();
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0;
      rate = this.sampleRate;
      source.connect(analyser);
      return source;
    };
    const playMedia = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      events.push({ offset: this.currentTime, rate: this.playbackRate, pitch: this.preservesPitch });
      return playMedia.call(this);
    };
  });
  await page.goto("/?score=warmup");
  const play = page.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 16000 });
  await page.getByRole("button", { name: "Solo Alt" }).click();
  await page.getByLabel("Alt audio source").selectOption({ label: "TeachMe" });
  await page.getByLabel("Speed").selectOption({ label: "75%" });
  await expect(page.getByLabel("Speed")).toHaveValue("0.75");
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
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(play).toBeVisible();
});

test("keeps appearance after reload and fits the score viewport", async ({ page }) => {
  await catalog(page);
  await page.goto("/?score=warmup");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Appearance").selectOption("dark");
  await page.getByLabel("Accent").fill("#6c3667");
  await page.reload();
  await expect(page.locator(".app")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".app")).toHaveCSS("--chosen-accent", "#6c3667");
  await expect(page.getByRole("heading", { name: "Evening Warmup" })).toBeVisible();
  const fullscreenPossible = await page.evaluate(() => document.fullscreenEnabled);
  if (fullscreenPossible) {
    await page.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await expect(page.getByRole("button", { name: "Exit fullscreen" })).toBeVisible();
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
  const mute = page.getByRole("button", { name: "Mute Alt" });
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("slider", { name: "Alt volume" })).toHaveValue("0.35");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).voiceMixes.alto).toBeUndefined();
});
