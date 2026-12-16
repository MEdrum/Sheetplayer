import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Settings } from "$lib/types";

export const defaultSettings: Settings = {
  hiddenScores: [],
  recordingUsage: {},
  voiceVolumes: {},
  emphasizedVoices: [],
  mutedVoices: [],
  tempo: 100,
  globalAudioSource: "virtual",
  voiceMixes: {}
};

export function isSettings(value: unknown): value is Settings {
  if (!value || typeof value !== "object") return false;
  const settings = value as Partial<Settings>;
  return typeof settings.tempo === "number"
    && settings.tempo >= 20
    && settings.tempo <= 300
    && (settings.globalAudioSource === "virtual" || settings.globalAudioSource === "recorded")
    && (settings.hiddenScores === undefined || (Array.isArray(settings.hiddenScores)
      && settings.hiddenScores.every((key) => typeof key === "string" && scoreKey.test(key))))
    && (settings.recordingUsage === undefined || (!!settings.recordingUsage && typeof settings.recordingUsage === "object"
      && !Array.isArray(settings.recordingUsage) && Object.entries(settings.recordingUsage)
        .every(([url, flag]) => recordingKey.test(url) && typeof flag === "boolean")))
    && !!settings.voiceVolumes
    && typeof settings.voiceVolumes === "object"
    && Object.values(settings.voiceVolumes).every((volume) => typeof volume === "number" && volume >= 0 && volume <= 1)
    && Array.isArray(settings.emphasizedVoices)
    && settings.emphasizedVoices.every((voice) => typeof voice === "string")
    && Array.isArray(settings.mutedVoices)
    && settings.mutedVoices.every((voice) => typeof voice === "string")
    && !!settings.voiceMixes
    && typeof settings.voiceMixes === "object"
    && Object.values(settings.voiceMixes).every((source) => source === "virtual" || source === "recorded" || source === "muted");
}

export class SettingsStore {
  constructor(private readonly directory = "./data") {}

  async get(sessionId: string): Promise<Settings> {
    try {
      return { ...defaultSettings, ...JSON.parse(await readFile(join(this.directory, `${sessionId}.json`), "utf8")) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(defaultSettings);
      throw error;
    }
  }

  async save(sessionId: string, settings: Settings): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await writeFile(join(this.directory, `${sessionId}.json`), `${JSON.stringify(settings)}\n`, { mode: 0o600 });
  }

  async clear(sessionId: string): Promise<void> {
    try {
      await unlink(join(this.directory, `${sessionId}.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

const scoreKey = /^[a-z\d_-]{1,160}$/i;
const recordingKey = /^\/api\/scores\/[a-z\d_-]{1,160}\/(?:audio\/|recordings\?audio=)[a-z\d_-]{1,160}$/i;
const voiceKey = /^[a-z\d][a-z\d:_-]{0,95}$/i;

export function isSettingsPatch(value: unknown): value is import("../settings-patch").SettingsPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, field]) => {
    if (key === "tempo") return typeof field === "number" && field >= 20 && field <= 300;
    if (key === "globalAudioSource") return field === "virtual" || field === "recorded";
    if (!field || typeof field !== "object" || Array.isArray(field)) return false;
    const entries = Object.entries(field);
    if (entries.length > 500) return false;
    if (key === "hiddenScores") return entries.every(([id, flag]) => scoreKey.test(id) && typeof flag === "boolean");
    if (key === "recordingUsage") return entries.every(([url, flag]) => recordingKey.test(url) && (flag === null || typeof flag === "boolean"));
    return entries.every(([name, item]) => {
      if (!voiceKey.test(name) || ["constructor", "prototype"].includes(name)) return false;
      switch (key) {
        case "voiceVolumes": return item === null || (typeof item === "number" && item >= 0 && item <= 1);
        case "voiceMixes": return item === null || item === "virtual" || item === "recorded" || item === "muted";
        case "mutedVoices":
        case "emphasizedVoices": return typeof item === "boolean";
        default: return false;
      }
    }) && ["voiceVolumes", "voiceMixes", "mutedVoices", "emphasizedVoices"].includes(key);
  });
}
