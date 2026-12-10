import { json } from "@sveltejs/kit";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async () => {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const snapshot = getCatalogSnapshot();
  return json({
    ...snapshot,
    scores: snapshot.scores.map((score) => ({
      ...score,
      path: score.path.split("/").slice(5).join("/"),
      audioTracks: Object.fromEntries(Object.keys(score.audioTracks ?? {}).map(
        (voice) => [voice, `/api/scores/${score.id}/audio/${voice}`]
      ))
    }))
  });
};
