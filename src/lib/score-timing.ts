export type RecordingVersion = "original" | "speed" | "warp";
export type WarpPoint = { score: number; recording: number };
export type WarpAnchor = WarpPoint & { index: number; automatic: number; fit: number | null; min: number; max: number; affectedFrom: number; affectedTo: number };
export type LocalTimingPreview = {
  anchors: WarpAnchor[];
  shared: boolean;
  save: (index: number, advance: number | null) => Promise<void>;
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
}

export interface SharedScoreTiming {
  scoreAdvance: number | null;
  recordings: Record<string, number>;
  alignments?: Record<string, RecordingAlignment>;
}

export function emptyScoreTiming(): SharedScoreTiming {
  return { scoreAdvance: null, recordings: {} };
}
