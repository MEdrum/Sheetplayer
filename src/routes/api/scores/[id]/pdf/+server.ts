import { error } from "@sveltejs/kit";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import { downloadSource } from "$lib/server/score-cache";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals }) => {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(locals.sessionId, params.id);
  if (!score?.pdfSource) throw error(404, "PDF not found.");
  const { path, driveId } = score.pdfSource;
  let bytes: Buffer;
  try {
    bytes = await downloadSource({
      ...score, path, localPath: undefined, size: null, driveFile: driveId ? { id: driveId } : undefined
    });
  } catch {
    throw error(502, "The score PDF could not be downloaded.");
  }
  if (bytes.subarray(0, 5).toString() !== "%PDF-") throw error(502, "The score PDF is invalid.");
  return new Response(new Uint8Array(bytes), {
    headers: { "content-type": "application/pdf", "cache-control": "private, no-store", "x-content-type-options": "nosniff" }
  });
};
