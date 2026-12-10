import { json } from "@sveltejs/kit";
import { catalogRelativePath, webDavUrl } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleGroups, visibleScores } from "$lib/server/score-access";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const snapshot = getCatalogSnapshot();
  const memberGroups = accessibleGroups(locals.sessionId);
  const accessibleGroupIds = new Set(memberGroups.map((group) => group.id));
  return json({
    ...snapshot,
    scores: visibleScores(snapshot.scores, memberGroups).map((score) => {
      const { shareUrl, sourceId: _sourceId, ...publicScore } = score;
      return {
        ...publicScore,
        groups: (score.groups ?? []).filter((group) => accessibleGroupIds.has(group.id)),
        path: catalogRelativePath(shareUrl ? webDavUrl(shareUrl) : null, score.path),
        audioTracks: Object.fromEntries(Object.keys(score.audioTracks ?? {}).map(
          (voice) => [voice, `/api/scores/${score.id}/audio/${voice}`]
        ))
      };
    })
  });
};
