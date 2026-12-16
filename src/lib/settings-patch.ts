import type { AudioSource, Settings } from "./types";

export interface SettingsPatch {
  hiddenScores?: Record<string, boolean>;
  recordingUsage?: Record<string, boolean | null>;
  tempo?: number;
  globalAudioSource?: Settings["globalAudioSource"];
  voiceVolumes?: Record<string, number | null>;
  voiceMixes?: Record<string, AudioSource | null>;
  mutedVoices?: Record<string, boolean>;
  emphasizedVoices?: Record<string, boolean>;
}

function changes<T>(before: Record<string, T>, after: Record<string, T>): Record<string, T | null> {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return Object.fromEntries([...keys].filter((key) => before[key] !== after[key]).map((key) => [key, after[key] ?? null]));
}

function flags(before: string[], after: string[]): Record<string, boolean> {
  const previous = new Set(before);
  const next = new Set(after);
  return Object.fromEntries([...new Set([...previous, ...next])]
    .filter((key) => previous.has(key) !== next.has(key))
    .map((key) => [key, next.has(key)]));
}

/** Records only locally changed fields, so edits to other parts survive a sync. */
export function diffSettings(before: Settings, after: Settings): SettingsPatch {
  const patch: SettingsPatch = {};
  if (before.tempo !== after.tempo) patch.tempo = after.tempo;
  if (before.globalAudioSource !== after.globalAudioSource) patch.globalAudioSource = after.globalAudioSource;
  const hidden = flags(before.hiddenScores ?? [], after.hiddenScores ?? []);
  const usage = changes(before.recordingUsage ?? {}, after.recordingUsage ?? {});
  if (Object.keys(hidden).length) patch.hiddenScores = hidden;
  if (Object.keys(usage).length) patch.recordingUsage = usage;
  const volume = changes(before.voiceVolumes, after.voiceVolumes);
  const mix = changes(before.voiceMixes, after.voiceMixes);
  const muted = flags(before.mutedVoices, after.mutedVoices);
  const emphasized = flags(before.emphasizedVoices, after.emphasizedVoices);
  if (Object.keys(volume).length) patch.voiceVolumes = volume;
  if (Object.keys(mix).length) patch.voiceMixes = mix;
  if (Object.keys(muted).length) patch.mutedVoices = muted;
  if (Object.keys(emphasized).length) patch.emphasizedVoices = emphasized;
  return patch;
}

function applyValues<T>(source: Record<string, T>, patch?: Record<string, T | null>): Record<string, T> {
  return Object.fromEntries([
    ...Object.entries(source).filter(([key]) => !Object.hasOwn(patch ?? {}, key)),
    ...Object.entries(patch ?? {}).filter((entry): entry is [string, T] => entry[1] !== null)
  ]);
}

function applyFlags(source: string[], patch?: Record<string, boolean>): string[] {
  return [
    ...source.filter((key) => !Object.hasOwn(patch ?? {}, key)),
    ...Object.entries(patch ?? {}).filter(([, value]) => value).map(([key]) => key)
  ];
}

export function applySettingsPatch(settings: Settings, patch: SettingsPatch): Settings {
  return {
    hiddenScores: applyFlags(settings.hiddenScores ?? [], patch.hiddenScores),
    recordingUsage: applyValues(settings.recordingUsage ?? {}, patch.recordingUsage),
    tempo: patch.tempo ?? settings.tempo,
    globalAudioSource: patch.globalAudioSource ?? settings.globalAudioSource,
    voiceVolumes: applyValues(settings.voiceVolumes, patch.voiceVolumes),
    voiceMixes: applyValues(settings.voiceMixes, patch.voiceMixes),
    mutedVoices: applyFlags(settings.mutedVoices, patch.mutedVoices),
    emphasizedVoices: applyFlags(settings.emphasizedVoices, patch.emphasizedVoices)
  };
}

export function mergeSettingsPatches(previous: SettingsPatch, next: SettingsPatch): SettingsPatch {
  return {
    ...previous, ...next,
    hiddenScores: { ...previous.hiddenScores, ...next.hiddenScores },
    recordingUsage: { ...previous.recordingUsage, ...next.recordingUsage },
    voiceVolumes: { ...previous.voiceVolumes, ...next.voiceVolumes },
    voiceMixes: { ...previous.voiceMixes, ...next.voiceMixes },
    mutedVoices: { ...previous.mutedVoices, ...next.mutedVoices },
    emphasizedVoices: { ...previous.emphasizedVoices, ...next.emphasizedVoices }
  };
}
