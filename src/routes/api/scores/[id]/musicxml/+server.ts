import { error, text } from "@sveltejs/kit";
import { getMusicXml } from "$lib/server/score-cache";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(locals.sessionId, params.id ?? "");
  if (!score) throw error(404, "Score not found.");
  if (score.format === "midi") throw error(415, "MIDI files can be downloaded but not displayed as sheet notation.");
  try {
    return text(await getMusicXml(score), { headers: { "content-type": "application/vnd.recordare.musicxml+xml" } });
  } catch (cause) {
    throw error(503, cause instanceof Error ? cause.message : "Score conversion is unavailable.");
  }
};
