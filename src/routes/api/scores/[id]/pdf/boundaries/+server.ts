import { error, json } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import type { RequestHandler } from "./$types";

const headers = { "cache-control": "private, no-store" };
const validIndex = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const validPage = (value: unknown) => validIndex(value) && Number(value) <= 10000;

async function requirePdf(sessionId: string, scoreId: string) {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(sessionId, scoreId);
  if (!score?.pdfSource) throw error(404, "PDF not found.");
  return score.pdfSource.driveId ?? score.pdfSource.path;
}

export const GET: RequestHandler = async ({ params, locals }) => {
  const pdf = await requirePdf(locals.sessionId, params.id);
  return json(accessStore().pdfBoundaries(params.id, pdf), { headers });
};

export const PATCH: RequestHandler = async ({ params, locals, request, url }) => {
  if (request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const pdf = await requirePdf(locals.sessionId, params.id);
  const body = await request.json().catch(() => null);
  if (body && validPage(body.page) && (body.measure === null || validIndex(body.measure))) {
    return json(accessStore().updatePdfBoundaries(params.id, pdf, { page: body.page, measure: body.measure }), { headers });
  }
  if (body?.initial && typeof body.initial === "object" && !Array.isArray(body.initial)) {
    const entries = Object.entries(body.initial);
    if (entries.length > 0 && entries.every(([page, measure]) =>
      String(Number(page)) === page && validPage(Number(page)) && validIndex(measure)
    ) && new Set(entries.map(([, measure]) => measure)).size === entries.length) {
      return json(accessStore().updatePdfBoundaries(params.id, pdf, { initial: body.initial }), { headers });
    }
  }
  throw error(400, "Invalid PDF page boundary.");
};
