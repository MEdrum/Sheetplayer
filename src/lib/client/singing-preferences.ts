import { isSingingVoice, type SingingVoice } from "./rehearsal";

export const allChoirsScope = "all";

export interface SingingPreferences {
  defaults: Record<string, SingingVoice | null>;
  scores: Record<string, number[]>;
}

export interface SingingTrack {
  index: number;
  family: string;
}

export function parseSingingPreferences(value: string | null, legacy: string | null): SingingPreferences {
  const preferences: SingingPreferences = { defaults: {}, scores: {} };
  if (!value) {
    const oldVoice = /^([a-z]+)(?:-\d+)?$/.exec(legacy ?? "")?.[1];
    if (isSingingVoice(oldVoice)) preferences.defaults[allChoirsScope] = oldVoice;
    return preferences;
  }

  try {
    const saved: unknown = JSON.parse(value);
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return preferences;
    const record = saved as Record<string, unknown>;
    if (record.defaults && typeof record.defaults === "object" && !Array.isArray(record.defaults)) {
      for (const [scope, voice] of Object.entries(record.defaults)) {
        if (scope && (voice === null || isSingingVoice(voice))) preferences.defaults[scope] = voice;
      }
    }
    if (record.scores && typeof record.scores === "object" && !Array.isArray(record.scores)) {
      for (const [score, indexes] of Object.entries(record.scores)) {
        if (score && Array.isArray(indexes)) {
          preferences.scores[score] = [...new Set(indexes.filter((index): index is number =>
            Number.isSafeInteger(index) && index >= 0))];
        }
      }
    }
  } catch {
    return preferences;
  }
  return preferences;
}

export function singingVoiceForScope(preferences: SingingPreferences, scope: string): SingingVoice | null {
  if (Object.hasOwn(preferences.defaults, scope)) return preferences.defaults[scope] ?? null;
  return scope === allChoirsScope ? null : preferences.defaults[allChoirsScope] ?? null;
}

export function singingScopeForScore(groupIds: string[], selectedScope: string): string {
  if (groupIds.length === 1) return groupIds[0];
  if (selectedScope !== allChoirsScope && groupIds.includes(selectedScope)) return selectedScope;
  return allChoirsScope;
}

export function selectedSingingTracks(
  preferences: SingingPreferences,
  scoreId: string | null,
  groupIds: string[],
  selectedScope: string,
  tracks: SingingTrack[]
): Set<number> {
  if (!scoreId) return new Set();
  if (Object.hasOwn(preferences.scores, scoreId)) return new Set(preferences.scores[scoreId]);
  const scope = singingScopeForScore(groupIds, selectedScope);
  const voice = singingVoiceForScope(preferences, scope);
  return new Set(voice ? tracks.filter((track) => track.family === voice).map((track) => track.index) : []);
}
