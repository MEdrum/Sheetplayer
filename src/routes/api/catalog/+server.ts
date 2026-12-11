import { json } from "@sveltejs/kit";
import { catalogRelativePath, webDavUrl } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleGroups, uploadsForProfile, visibleScores } from "$lib/server/score-access";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const snapshot = getCatalogSnapshot();
  const memberGroups = accessibleGroups(locals.sessionId);
  const profile = settingsStore().profile(locals.sessionId);
  const accessibleGroupIds = new Set(memberGroups.map((group) => group.id));
  const scores = [
    ...visibleScores(snapshot.scores, memberGroups),
    ...uploadsForProfile(profile)
  ];
  return json({
    ...snapshot,
    groups: memberGroups,
    scores: scores.map((score) => {
      const { shareUrl, sourceId: _sourceId, localPath: _localPath, driveFile: _driveFile, ...publicScore } = score;
      return {
        ...publicScore,
        groups: (score.groups ?? []).filter((group) => accessibleGroupIds.has(group.id)),
        path: shareUrl ? catalogRelativePath(webDavUrl(shareUrl), score.path) : score.path,
        audioTracks: Object.fromEntries(Object.keys(score.audioTracks ?? {}).map(
          (voice) => [voice, `/api/scores/${score.id}/audio/${voice}`]
        ))
      };
    })
  });
};
