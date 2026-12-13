import { error, json } from "@sveltejs/kit";
import { emptyScoreTiming } from "$lib/score-timing";
import { accessStore } from "$lib/server/access-instance";
import { audioOptionId } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

const headers = { "cache-control": "private, no-store" };

async function requireScore(sessionId: string, scoreId: string) {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(sessionId, scoreId);
  if (!score) throw error(404, "Score not found.");
  const profile = settingsStore().profile(sessionId);
  const base = "/api/scores/" + score.id;
  const recordings = new Set([
    ...(score.audioOptions ?? []).map(({ url }) => base + "/audio/file-" + audioOptionId(url)),
    ...Object.values(score.audioTracks ?? {}).map((path) => base + "/audio/file-" + audioOptionId(path)),
    ...accessStore().accessibleAudio(profile, score.id).filter(({ shared }) => shared)
      .map(({ id }) => base + "/recordings?audio=" + id)
  ]);
  return { score, recordings };
}

export const GET: RequestHandler = async ({ params, locals }) => {
  const { score, recordings } = await requireScore(locals.sessionId, params.id);
  const timing = emptyScoreTiming();
  for (const { recording, advance } of accessStore().sharedTiming(score.id)) {
    if (!recording) timing.scoreAdvance = advance;
    else if (recordings.has(recording)) timing.recordings[recording] = advance;
  }
  return json(timing, { headers });
};

export const PATCH: RequestHandler = async ({ params, locals, request, url }) => {
  if (request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const { score, recordings } = await requireScore(locals.sessionId, params.id);
  const body = await request.json().catch(() => null);
  const { recording, advance, automatic = false } = body ?? {};
  if (typeof recording !== "string" || typeof automatic !== "boolean" ||
      !Number.isInteger(advance) || Math.abs(advance) > (recording ? (automatic ? 10250 : 10000) : 250) ||
      (!recording && automatic)) throw error(400, "Invalid timing offset.");
  if (recording && !recordings.has(recording)) throw error(404, "Shared recording not found.");
  return json({ advance: accessStore().saveSharedTiming(score.id, recording, advance, automatic) }, { headers });
};
