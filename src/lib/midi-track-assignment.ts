import { isSingingVoice, midiVoiceLabel, voiceId, type SingingVoice } from "./client/rehearsal";
import { builtInVoiceGroups, type VoiceGroup } from "./voice-groups";

export const midiTrackKinds = {
  choir: "Choir",
  solo: "Solo",
  instrument: "Instrument",
  percussion: "Percussion",
  spoken: "Spoken voice",
  other: "Other"
} as const;

export type MidiTrackKind = keyof typeof midiTrackKinds;
type NonSingingKind = Exclude<MidiTrackKind, "choir" | "solo">;
export type MidiVocalAssignment = { kind: "choir" | "solo"; register?: SingingVoice; division?: number };
export type MidiTrackAssignment = MidiVocalAssignment | { kind: NonSingingKind };
export type MidiTrackAssignments = Record<number, MidiTrackAssignment>;
export type PersonalMidiTrackAssignments = Record<number, MidiTrackAssignment | "auto">;
export const midiVoiceDivisions = [1, 2, 3, 4, 5, 6, 7, 8] as const;

export function isMidiTrackKind(value: unknown): value is MidiTrackKind {
  return typeof value === "string" && Object.hasOwn(midiTrackKinds, value);
}

export function isMidiVocalAssignment(value: MidiTrackAssignment | undefined): value is MidiVocalAssignment {
  return value?.kind === "choir" || value?.kind === "solo";
}

/** Reads both the original string assignments and the track metadata format. */
export function parseMidiTrackAssignment(value: unknown): MidiTrackAssignment | undefined {
  if (value === "") return { kind: "other" };
  if (isSingingVoice(value)) return { kind: "choir", register: value };
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { kind, register, division } = value as Record<string, unknown>;
  if (!isMidiTrackKind(kind)) return;
  if (kind !== "choir" && kind !== "solo") {
    return register === undefined && division === undefined ? { kind } : undefined;
  }
  if (register !== undefined && !isSingingVoice(register)) return;
  if (division !== undefined && (typeof division !== "number" || !midiVoiceDivisions.some((n) => n === division))) return;
  return { kind, ...(register && { register }), ...(division && { division }) };
}

export function importedMidiAssignment(name: string, index: number, groups: readonly VoiceGroup[] = []): MidiVocalAssignment | undefined {
  const [register, division] = voiceId(midiVoiceLabel(name), index, groups).split(/-(?=\d+$)/);
  if (!isSingingVoice(register)) return;
  return { kind: "choir", register, ...(division && { division: Number(division) }) };
}

function voiceGroupLabel(register: SingingVoice, groups: readonly VoiceGroup[]) {
  return groups.find(({ id }) => id === register)?.label ??
    builtInVoiceGroups.find(({ id }) => id === register)?.label ?? register;
}

export function midiTrackLabel(assignment: MidiTrackAssignment, fallback?: string, groups: readonly VoiceGroup[] = []): string {
  if (isMidiVocalAssignment(assignment)) {
    const { kind, register, division } = assignment;
    const voice = register ? voiceGroupLabel(register, groups) : midiTrackKinds[kind];
    const label = division ? `${voice} ${division}` : voice;
    return kind === "solo" && register ? `${label} (solo)` : label;
  }
  const category = midiTrackKinds[assignment.kind];
  return fallback && fallback !== category ? `${category} · ${fallback}` : category;
}

export function compactMidiTrackLabel(assignment: MidiTrackAssignment, groups: readonly VoiceGroup[] = []): string {
  if (isMidiVocalAssignment(assignment)) {
    const { kind, register, division } = assignment;
    const voice = register
      ? groups.find(({ id }) => id === register)?.abbreviation ?? builtInVoiceGroups.find(({ id }) => id === register)?.abbreviation ?? register
      : midiTrackKinds[kind];
    return voice + (division ? ` ${division}` : "") + (kind === "solo" && register ? " - Solo" : "");
  }
  if (assignment.kind === "instrument") return "Instr.";
  if (assignment.kind === "percussion") return "Perc.";
  return midiTrackKinds[assignment.kind];
}
