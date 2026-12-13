export interface SharedScoreTiming {
  scoreAdvance: number | null;
  recordings: Record<string, number>;
}

export function emptyScoreTiming(): SharedScoreTiming {
  return { scoreAdvance: null, recordings: {} };
}
