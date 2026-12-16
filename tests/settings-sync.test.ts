import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SettingsSync } from "../src/lib/server/settings-sync";
import { applySettingsPatch, diffSettings } from "../src/lib/settings-patch";
import { defaultSettings, isSettingsPatch } from "../src/lib/server/settings";

const resources: { directory: string; store: SettingsSync }[] = [];

function open() {
  const directory = mkdtempSync(join(tmpdir(), "sheetplayer-sync-"));
  const store = new SettingsSync(directory);
  resources.push({ directory, store });
  return store;
}

afterEach(() => {
  for (const { directory, store } of resources.splice(0)) {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("device pairing", () => {
  it("uses a single-use expiring code and propagates only changed fields", async () => {
    const store = open();
    await store.update("browser-a", { voiceVolumes: { soprano: 0.6 } });
    const invite = await store.issue("browser-a", 100);
    expect((await store.redeem("browser-b", invite.code, 101))?.voiceVolumes.soprano).toBe(0.6);
    expect(await store.redeem("browser-c", invite.code, 101)).toBeNull();
    await store.update("browser-a", { voiceVolumes: { tenor: 0.8 } });
    await store.update("browser-b", { mutedVoices: { soprano: true }, tempo: 75 });
    expect(await store.get("browser-a")).toMatchObject({
      tempo: 75, voiceVolumes: { soprano: 0.6, tenor: 0.8 }, mutedVoices: ["soprano"]
    });
    const url = "/api/scores/warmup/audio/file-1";
    const choices = { hiddenScores: { warmup: true }, recordingUsage: { [url]: false } };
    expect(isSettingsPatch(choices)).toBe(true);
    await store.update("browser-a", choices);
    expect(await store.get("browser-b")).toMatchObject({ hiddenScores: ["warmup"], recordingUsage: { [url]: false } });
    await store.update("browser-b", { hiddenScores: { warmup: false }, recordingUsage: { [url]: true } });
    expect(await store.get("browser-a")).toMatchObject({ hiddenScores: [], recordingUsage: { [url]: true } });
    const next = await store.issue("browser-a", 500);
    expect(await store.redeem("browser-c", next.code, next.expires)).toBeNull();
  });

  it("prevents cross-profile revocation and preserves the other device after clear", async () => {
    const store = open();
    await store.update("browser-a", { tempo: 65 });
    const invite = await store.issue("browser-a");
    await store.redeem("browser-b", invite.code);
    const other = store.list("browser-a").find((device) => !device.current)!;
    expect(store.revoke("browser-c", other.id)).toBe(false);
    expect(store.revoke("browser-a", other.id)).toBe(true);
    expect((await store.get("browser-b")).tempo).toBe(100);
    await store.redeem("browser-b", (await store.issue("browser-a")).code);
    await store.clear("browser-a");
    expect((await store.get("browser-a")).tempo).toBe(100);
    expect((await store.get("browser-b")).tempo).toBe(65);
    expect(store.list("browser-b")).toHaveLength(1);
  });

  it("preserves unrelated settings and supports restoring default sources", () => {
    const previous = { ...defaultSettings, voiceMixes: { alto: "recorded" as const } };
    const patch = diffSettings(previous, { ...previous, voiceMixes: {}, mutedVoices: ["bass"] });
    expect(isSettingsPatch(patch)).toBe(true);
    expect(applySettingsPatch({ ...previous, tempo: 65 }, patch)).toMatchObject({
      voiceMixes: {}, mutedVoices: ["bass"], tempo: 65
    });
    expect(isSettingsPatch(JSON.parse('{"voiceVolumes":{"__proto__":0.4}}'))).toBe(false);
  });
});
