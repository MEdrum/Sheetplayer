export type RecordingVersion = "original" | "speed" | "warp";
export function bestRecordingVersion(fits: Record<RecordingVersion, number | null>,
    available: { speed: boolean; warp: boolean }, edited = false): RecordingVersion {
  if (edited && available.warp) return "warp";
  const versions = (["original", "speed", "warp"] as const)
    .filter((version) => (version === "original" || available[version]) && fits[version] !== null);
  const best = Math.max(...versions.map((version) => fits[version]!));
  return versions.find((version) => best - fits[version]! < .03) ?? "original";
}
export const minRecordingAdvanceMs = -120000;
export const maxRecordingAdvanceMs = 24 * 60 * 60 * 1000;
export type WarpPoint = { score: number; recording: number };
export type PitchShift = { time: number; cents: number };
export type WarpFit = { overall: number | null; local: (number | null)[] };
export type TapHints = Record<number, { advance: number; tolerance: number }>;
export type WarpHint = WarpPoint & { tolerance: number };
export function startWarpPins(automatic: WarpPoint[], targets: WarpPoint[], opening?: WarpPoint) {
  if (!automatic.length) return [];
  const pins = new Map<number, WarpPoint>();
  pins.set(automatic[0].score, automatic[0]);
  for (const target of targets) {
    if (!opening || Math.abs(target.score - opening.score) >= .0005) pins.set(target.score, target);
  }
  if (opening) {
    const openingTarget = targets.find((target) => Math.abs(target.score - opening.score) < .0005);
    pins.set(opening.score, openingTarget ?? opening);
  }
  pins.set(automatic.at(-1)!.score, automatic.at(-1)!);
  return [...pins.values()].sort((left, right) => left.score - right.score);
}
function interpolateTiming(points: WarpPoint[], time: number, reverse: boolean) {
  const input = (point: WarpPoint) => reverse ? point.recording : point.score;
  const output = (point: WarpPoint) => reverse ? point.score : point.recording;
  const next = points.findIndex((point) => input(point) > time);
  const right = next < 0 ? points.length - 1 : Math.max(1, next);
  const a = points[right - 1], b = points[right];
  return output(a) + (time - input(a)) * (output(b) - output(a)) / (input(b) - input(a));
}
export const sourceTimeAt = (map: WarpPoint[], time: number) => interpolateTiming(map, time, false);
export const scoreTimeAt = (map: WarpPoint[], time: number) => interpolateTiming(map, time, true);
export function localWarpRecording(automatic: WarpPoint[], opening: WarpPoint | null | undefined,
    score: number, advance: number) {
  const baseline = opening ? startWarpPins(automatic, [], opening) : automatic;
  return sourceTimeAt(baseline, score) + advance / 1000;
}

export function warpPreviewDelta(_automatic: WarpPoint[], _rendered: WarpPoint[], _score: number, advance: number,
    opening?: WarpPoint | null) {
  const target = opening
    ? localWarpRecording(_automatic, opening, _score, advance)
    : sourceTimeAt(_automatic, _score + advance / 1000);
  const delta = scoreTimeAt(_rendered, target) - _score;
  return Math.abs(delta) < .0005 ? 0 : delta;
}
export function recordingVoiceSet(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length > 128 ||
      value.some((index) => !Number.isInteger(index) || index < 0 || index > 4096)) return;
  return [...new Set<number>(value)].sort((a, b) => a - b);
}
export type WarpAnchor = WarpPoint & { index: number; automatic: number; fit: number | null; min: number; max: number; affectedFrom: number; affectedTo: number };
// Positive keys still refer to automatic knots in existing saved edits.
export const beatTimingKey = (seconds: number) => -1 - Math.round(seconds * 1000);
export const beatTimingSeconds = (key: number) => (-1 - key) / 1000;
export type TimingBeat = { measure: number; occurrence: number; beat: number; time: number; anchor: WarpAnchor };
export type LocalTimingPreview = {
  beats: TimingBeat[];
  confidence: WarpAnchor[];
  marks: { key: number; time: number }[];
  duration: number;
  initialBeat: number;
  automaticMap?: WarpPoint[];
  renderedMap?: WarpPoint[];
  tapKey?: string;
  beatsIn: (start: number, end: number) => { time: number; accent: boolean }[];
  shared: boolean;
  offsets: Record<number, number>;
  draft?: Record<number, number>;
  remember: (offsets: Record<number, number>) => void;
  tapHints?: TapHints;
  opening?: WarpPoint;
  openingDraft?: WarpPoint | null;
  rememberOpening: (opening: WarpPoint | null) => void;
  save: (offsets: Record<number, number>, hints: TapHints, opening?: WarpPoint | null) => void;
  previewOpening: (offsets: Record<number, number>, hints: TapHints, opening: WarpPoint | null,
    start: number, end: number, signal: AbortSignal) => Promise<ArrayBuffer>;
  preview: (offsets: Record<number, number>, hints: TapHints, index: number, start: number, end: number, signal: AbortSignal,
    opening?: WarpPoint | null) =>
    Promise<{ bytes: ArrayBuffer; map?: WarpPoint[]; fit?: [number, number][] }>;
};

export interface RecordingAlignment {
  revision?: string;
  preparing?: boolean;
  offsetMs: number | null;
  gain: number;
  fits: Record<RecordingVersion, number | null>;
  available: { speed: boolean; warp: boolean };
  preferred: RecordingVersion;
  anchors?: WarpAnchor[];
  offsets?: Record<number, number>;
  voices?: number[];
  warpDuration?: number;
  automaticMap?: WarpPoint[];
  renderedMap?: WarpPoint[];
  opening?: WarpPoint;
  baselineRevision?: string;
  tapHints?: TapHints;
  correctedFit?: WarpFit;
  pitchAvailable?: boolean;
  referenceUrl?: string;
}

export interface SharedScoreTiming {
  scoreAdvance: number | null;
  recordings: Record<string, number>;
  alignments?: Record<string, RecordingAlignment>;
  sliceAlignments?: Record<string, { recording: string; alignment: RecordingAlignment }>;
}

export function emptyScoreTiming(): SharedScoreTiming {
  return { scoreAdvance: null, recordings: {} };
}
