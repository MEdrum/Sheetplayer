import { accessStore } from "./access-instance";
import { settingsStore } from "./settings-instance";
import type { Group } from "./access-store";
import type { Score } from "$lib/types";
import { scoreAccessible } from "$lib/score-access";

export function accessibleGroups(sessionId: string): Group[] {
  const profile = settingsStore().profile(sessionId);
  return accessStore().groupsForProfile(profile);
}

export function canAccessScore(sessionId: string, score: Score): boolean {
  return scoreAccessible(score, new Set(accessibleGroups(sessionId).map((group) => group.id)));
}

export function visibleScores(scores: Score[], memberGroups: Group[]): Score[] {
  const groups = new Set(memberGroups.map((group) => group.id));
  return scores.filter((score) => scoreAccessible(score, groups));
}
