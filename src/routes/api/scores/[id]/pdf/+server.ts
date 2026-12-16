import { error } from "@sveltejs/kit";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import { sharedPdfFile } from "$lib/server/share-media";
import { shareCache } from "$lib/server/share-source";
import { serveRecording } from "$lib/server/recording-cache";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals, request }) => {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(locals.sessionId, params.id);
  if (!score?.pdfSource) throw error(404, "PDF not found.");
  const cached = await shareCache().get(sharedPdfFile(score)).catch(() => { throw error(502, "The score PDF could not be downloaded."); });
  return serveRecording(cached, request);
};
