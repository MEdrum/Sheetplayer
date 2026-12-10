import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { catalogRelativePath, webDavUrl } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async () => {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const snapshot = getCatalogSnapshot();
  const root = snapshot.scores.length && env.NEXTCLOUD_SHARE_URL ? webDavUrl(env.NEXTCLOUD_SHARE_URL) : null;
  return json({
    ...snapshot,
    scores: snapshot.scores.map((score) => ({
      ...score,
      path: catalogRelativePath(root, score.path),
      audioTracks: Object.fromEntries(Object.keys(score.audioTracks ?? {}).map(
        (voice) => [voice, `/api/scores/${score.id}/audio/${voice}`]
      ))
    }))
  });
};
