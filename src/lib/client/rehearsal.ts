import { builtInVoiceGroups, isVoiceGroupId, type VoiceGroup } from "../voice-groups";

const aliases: Record<string, string> = {
  soprano: "soprano", sopran: "soprano",
  mezzo: "mezzo", mezzosopran: "mezzo", mezzosoprano: "mezzo",
  alto: "alto", alt: "alto", contralto: "contralto", countertenor: "countertenor",
  tenor: "tenor", baritone: "baritone", bariton: "baritone", bass: "bass"
};

/** Uses a known choir-part alias, retaining labels for distinct numbered parts. */
export function voiceId(name: string, index: number, customGroups: readonly VoiceGroup[] = []): string {
  for (const group of customGroups) {
    const label = group.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`^${label}(?:\\s*[- ]?\\s*(\\d+))?$`, "i").exec(name.trim());
    if (match) return match[1] ? `${group.id}-${match[1]}` : group.id;
  }
  const match = /^(mezzo(?:[ -]?soprano?)?|soprano?|alto?|contralto|countertenor|tenor|baritone?|bass)(?:\s*[- ]?\s*(\d+))?$/i.exec(name.trim());
  if (!match) return `track-${index}`;
  const voice = aliases[match[1].toLowerCase().replace(/[- ]/g, "")];
  return match[2] ? `${voice}-${match[2]}` : voice;
}

/** MuseScore prefixes an imported MIDI track name with its playback instrument. */
export function midiVoiceLabel(name: string): string {
  return name.slice(name.lastIndexOf(",") + 1).trim();
}

export function loopBoundaryX(tick: number, bar: { start: number; end: number }, left: number, right: number,
  beats: readonly { tick: number; x: number }[]): number {
  if (tick <= bar.start) return left;
  if (tick >= bar.end) return right;
  let before = { tick: bar.start, x: left };
  let after = { tick: bar.end, x: right };
  for (const beat of beats) {
    if (beat.tick <= tick && beat.tick >= before.tick) before = beat;
    if (beat.tick > tick && beat.tick < after.tick) after = beat;
  }
  const position = before.x + (after.x - before.x) * (tick - before.tick) / (after.tick - before.tick);
  return Math.max(left, Math.min(right, position));
}

export function selectionRange(
  bars: readonly { start: number; end: number }[], first: number, last: number
): { startTick: number; endTick: number } | null {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || first > last || last > bars.length) return null;
  const startTick = bars[first - 1].start;
  const endTick = bars[last - 1].end;
  return endTick > startTick ? { startTick, endTick } : null;
}

export function transportTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export const singingVoices = builtInVoiceGroups.map(({ id }) => id);
export type SingingVoice = string;

export function isSingingVoice(value: unknown): value is SingingVoice {
  return isVoiceGroupId(value);
}

/** Prefers an exact division, falling back to an undivided part when available. */
export function singingTrackIndexes(names: string[], preference: string, customGroups: readonly VoiceGroup[] = []): Set<number> {
  const custom = customGroups.find(({ id }) => preference === id || preference.startsWith(id + "-"));
  const match = custom ? undefined : /^([a-z]+)(?:-(\d+))?$/.exec(preference);
  const family = custom?.id ?? match?.[1];
  if (!family || !isSingingVoice(family)) return new Set();
  const ids = names.map((name, index) => voiceId(name, index, customGroups));
  const customDivision = custom && preference !== custom.id ? preference.slice(custom.id.length + 1) : undefined;
  const division = customDivision ?? match?.[2];
  const exact = Boolean(division) && ids.includes(preference);
  return new Set(ids.flatMap((id, index) => {
    const matches = exact ? id === preference : id === family || (!division && id.startsWith(family + "-"));
    return matches ? [index] : [];
  }));
}
