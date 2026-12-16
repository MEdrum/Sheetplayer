import { error, json } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { audioOptionId } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleGroups, accessibleScore, uploadsForProfile, visibleScores } from "$lib/server/score-access";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

const headers = { "cache-control": "private, no-store" };

function visibility(session: string, profile: string) {
  const members = accessibleGroups(session);
  const library = new Map([...visibleScores(getCatalogSnapshot().scores, members), ...uploadsForProfile(profile)]
    .map((score) => [score.id, score]));
  return json(accessStore().choirVisibility(profile)
    .filter(({ scoreId, groupId }) => library.get(scoreId)?.groups?.some(({ id }) => id === groupId)), { headers });
}

export const GET: RequestHandler = async ({ locals }) => {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  return visibility(locals.sessionId, settingsStore().profile(locals.sessionId));
};

export const PATCH: RequestHandler = async ({ locals, request, url }) => {
  if (request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const { scoreId, recording, enabled, groupId } = await request.json().catch(() => null) ?? {};
  if (typeof scoreId !== "string" || typeof recording !== "string" || typeof enabled !== "boolean" || (groupId !== undefined && typeof groupId !== "string")) {
    throw error(400, "Invalid choir visibility.");
  }
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(locals.sessionId, scoreId);
  const profile = settingsStore().profile(locals.sessionId);
  const members = new Set(accessibleGroups(locals.sessionId).map(({ id }) => id));
  const groupIds = score?.groups?.filter(({ id }) => members.has(id) && (groupId === undefined || groupId === id)).map(({ id }) => id);
  if (!score || !groupIds?.length) throw error(404, "Choir score not found.");
  if (recording) {
    const base = "/api/scores/" + score.id;
    const folder = [...(score.audioOptions ?? []).map(({ url }) => url), ...Object.values(score.audioTracks ?? {})];
    const isShared = folder.some((source) => recording === base + "/audio/file-" + audioOptionId(source))
      || accessStore().accessibleAudio(profile, score.id).some(({ id, shared }) =>
        shared && recording === base + "/recordings?audio=" + id);
    if (!isShared) throw error(404, "Shared recording not found.");
  }
  accessStore().updateChoirVisibility(profile, groupIds, scoreId, recording, enabled);
  return visibility(locals.sessionId, profile);
};
