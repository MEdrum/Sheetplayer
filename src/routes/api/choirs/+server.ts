import { error, json } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { accessibleGroups, accessibleScore, uploadsForProfile, visibleConcerts, visibleScores } from "$lib/server/score-access";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

function scoreIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 1000 && value.every((id) => typeof id === "string" && id.length <= 160);
}

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const change = await request.json().catch(() => null);
  const store = accessStore();
  const profile = settingsStore().profile(locals.sessionId);
  let createdId: string | false = false;
  const time = change?.time ?? "";
  if (change?.action === "leave" && typeof change.groupId === "string") {
    store.leaveGroup(profile, change.groupId);
  } else if (["create", "edit", "duplicate"].includes(change?.action) &&
      typeof time === "string" && (time === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(time)) &&
      typeof change.name === "string" && change.name.trim() && change.name.trim().length <= 120 &&
      typeof change.date === "string" && (change.date === "" || /^\d{4}-\d{2}-\d{2}$/.test(change.date) &&
        Number.isFinite(Date.parse(change.date)) && new Date(change.date).toISOString().slice(0, 10) === change.date)) {
    const add = change.add ?? [];
    const remove = change.remove ?? [];
    if (!scoreIds(add) || !scoreIds(remove)) throw error(400, "Invalid concert scores.");
    const existing = store.concertsForProfile(profile).find(({ id }) => id === change.concertId);
    const members = accessibleGroups(locals.sessionId);
    const memberIds = new Set(members.map(({ id }) => id));
    const extraChoirs = change.groupIds ?? [];
    if (!scoreIds(extraChoirs) || extraChoirs.some((id) => !memberIds.has(id))) throw error(403, "Choir access required.");
    const choirs = new Set([...(change.action === "edit" ? existing?.groupIds ?? [] : [change.groupId]), ...extraChoirs]
      .filter((id) => memberIds.has(id)));
    if (change.action === "duplicate" && !existing?.groupIds.every((id) => memberIds.has(id))) {
      throw error(403, "Access to every choir is required to duplicate a joint concert.");
    }
    if ((add.length || remove.length) && !getCatalogSnapshot().refreshedAt) await refreshCatalog();
    for (const id of [...add, ...remove]) {
      if (!accessibleScore(locals.sessionId, id)?.groups?.some((group) => choirs.has(group.id))) {
        throw error(404, "Score not found in the participating choirs.");
      }
    }
    if (change.action === "edit" && typeof change.concertId === "string") {
      if (!store.editConcert(profile, change.concertId, change.name.trim(), change.date, time, add, remove, extraChoirs)) throw error(404, "Concert not found.");
    } else if (typeof change.groupId === "string" && (change.action === "create" ||
        (change.action === "duplicate" && typeof change.concertId === "string" && change.concertId))) {
      createdId = store.createConcert(profile, change.groupId, change.name.trim(), change.date, time,
        change.action === "duplicate" ? change.concertId : "", add, remove, extraChoirs);
      if (!createdId) throw error(404, "Choir or concert not found.");
    } else throw error(400, "Invalid concert details.");
  } else if (["add", "remove"].includes(change?.action) &&
      typeof change.concertId === "string" && typeof change.scoreId === "string") {
    const concert = store.concertsForProfile(profile).find(({ id }) => id === change.concertId);
    if (!concert) throw error(404, "Concert not found.");
    if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
    const members = new Set(accessibleGroups(locals.sessionId).map(({ id }) => id));
    const score = accessibleScore(locals.sessionId, change.scoreId);
    if (!score?.groups?.some(({ id }) => members.has(id) && concert.groupIds.includes(id))) {
      throw error(404, "Score not found in the participating choirs.");
    }
    store.updateConcertScore(profile, concert.id, change.scoreId, change.action === "remove");
  } else {
    throw error(400, "Invalid choir action.");
  }
  const groups = accessibleGroups(locals.sessionId);
  const library = [...visibleScores(getCatalogSnapshot().scores, groups), ...uploadsForProfile(profile)];
  return json({ createdId, concerts: visibleConcerts(profile, library) });
};
