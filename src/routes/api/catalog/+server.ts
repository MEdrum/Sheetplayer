import { json } from "@sveltejs/kit";
import { audioOptionId, catalogRelativePath, webDavUrl } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleGroups, uploadsForProfile, visibleScores } from "$lib/server/score-access";
import { settingsStore } from "$lib/server/settings-instance";
import { accessStore } from "$lib/server/access-instance";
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
    concerts: accessStore().concertsForProfile(profile),
    scores: scores.map((score) => {
      const { shareUrl, sourceId: _sourceId, localPath: _localPath, driveFile: _driveFile, pdfSource, ...publicScore } = score;
      return {
        ...publicScore,
        ...(pdfSource ? { pdfUrl: `/api/scores/${score.id}/pdf` } : {}),
        groups: (score.groups ?? []).filter((group) => accessibleGroupIds.has(group.id)),
        path: shareUrl ? catalogRelativePath(webDavUrl(shareUrl), score.path) : score.path,
        audioOptions: (score.audioOptions ?? []).map(({ name, url }) => ({
          name, url: `/api/scores/${score.id}/audio/file-${audioOptionId(url)}`
        })),
        audioTracks: Object.fromEntries(Object.entries(score.audioTracks ?? {}).map(
          ([voice, path]) => [voice, `/api/scores/${score.id}/audio/file-${audioOptionId(path)}`]
        ))
      };
    })
  });
};
