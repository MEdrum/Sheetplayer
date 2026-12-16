import { env } from "$env/dynamic/private";
import { join } from "node:path";
import { accessStore } from "./access-instance";
import { settingsStore } from "./settings-instance";
import type { Group, UploadRecord } from "./access-store";
import { getCatalogSnapshot } from "./catalog-state";
import type { Score } from "$lib/types";
import { scoreAccessible } from "$lib/score-access";

export function accessibleGroups(sessionId: string): Group[] {
  const profile = settingsStore().profile(sessionId);
  return accessStore().groupsForProfile(profile);
}

export function canAccessScore(sessionId: string, score: Score): boolean {
  return visibleScores([score], accessibleGroups(sessionId)).length > 0;
}

export function visibleScores(scores: Score[], memberGroups: Group[]): Score[] {
  const groups = new Set(memberGroups.map((group) => group.id));
  const shares = new Map(accessStore().listShares().map((share) => [share.id, share.groups]));
  return scores.flatMap((score) => {
    if (!score.sourceId || score.sourceId === "legacy-public") return scoreAccessible(score, groups) ? [score] : [];
    // Apply current share permissions even while a catalog refresh is in flight.
    const assigned = shares.get(score.sourceId);
    return assigned?.some((group) => groups.has(group.id)) ? [{ ...score, groups: assigned }] : [];
  });
}

export function scoreFromUpload(upload: UploadRecord & { groups: Group[] }): Score {
  return {
    id: `upload-${upload.id}`,
    name: upload.name,
    path: upload.name,
    format: upload.format,
    modifiedAt: new Date(upload.createdAt).toISOString(),
    size: upload.size,
    ready: true,
    groups: upload.groups,
    localPath: join(env.DATA_DIR ?? "./data", "uploads", `${upload.id}${upload.extension}`),
    ...(upload.groupIds.length ? {} : { visibility: "private" as const })
  };
}

export function uploadsForProfile(profile: string): Score[] {
  return accessStore().listUploadsForProfile(profile).map(scoreFromUpload);
}

export function accessibleScore(sessionId: string, scoreId: string): Score | null {
  const shared = getCatalogSnapshot().scores.find((score) => score.id === scoreId);
  if (shared) return visibleScores([shared], accessibleGroups(sessionId))[0] ?? null;
  if (!scoreId.startsWith("upload-")) return null;
  const profile = settingsStore().profile(sessionId);
  const upload = accessStore().getUploadForProfile(profile, scoreId.slice("upload-".length));
  return upload ? scoreFromUpload(upload) : null;
}


export function visibleConcerts(profile: string, library: Score[]) {
  const members = new Set(accessStore().groupsForProfile(profile).map(({ id }) => id));
  const scores = new Map(library.map((score) => [score.id, score]));
  return accessStore().concertsForProfile(profile).map((concert) => ({
    ...concert,
    scoreIds: concert.scoreIds.filter((id) => scores.get(id)?.groups?.some((group) =>
      members.has(group.id) && concert.groupIds.includes(group.id)))
  }));
}
