export type RecordingVersion = "original" | "speed" | "warp";
export type WarpPoint = { score: number; recording: number };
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
  beatsIn: (start: number, end: number) => { time: number; accent: boolean }[];
  shared: boolean;
  offsets: Record<number, number>;
  draft?: Record<number, number>;
  remember: (offsets: Record<number, number>) => void;
  save: (offsets: Record<number, number>) => void;
  preview: (offsets: Record<number, number>, index: number, start: number, end: number, signal: AbortSignal) => Promise<ArrayBuffer>;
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
}

export interface SharedScoreTiming {
  scoreAdvance: number | null;
  recordings: Record<string, number>;
  alignments?: Record<string, RecordingAlignment>;
}

export function emptyScoreTiming(): SharedScoreTiming {
  return { scoreAdvance: null, recordings: {} };
}
