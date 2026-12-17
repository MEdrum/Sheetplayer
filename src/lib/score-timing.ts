export type RecordingVersion = "original" | "speed" | "warp";

export interface RecordingAlignment {
  revision?: string;
  preparing?: boolean;
  offsetMs: number | null;
  gain: number;
  fits: Record<RecordingVersion, number | null>;
  available: { speed: boolean; warp: boolean };
  preferred: RecordingVersion;
}

export interface SharedScoreTiming {
  scoreAdvance: number | null;
  recordings: Record<string, number>;
  alignments?: Record<string, RecordingAlignment>;
}

export function emptyScoreTiming(): SharedScoreTiming {
  return { scoreAdvance: null, recordings: {} };
}
