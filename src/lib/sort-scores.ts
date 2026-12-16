import type { Score } from "./types";

export function sortScores(scores: Score[]): Score[] {
  return [...scores].sort((a, b) => {
    const timestamp = (score: Score) => (score.modifiedAt && Date.parse(score.modifiedAt)) || 0;
    return timestamp(b) - timestamp(a) || a.path.localeCompare(b.path);
  });
}
