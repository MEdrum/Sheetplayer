import type { Score } from "./types";

export function scoreAccessible(score: Score, memberGroups: Set<string>): boolean {
  return !score.groups?.length || score.groups.some((group) => memberGroups.has(group.id));
}
