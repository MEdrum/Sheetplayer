import { error, json } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { accessibleScore } from "$lib/server/score-access";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ locals, request }) => {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const change = await request.json().catch(() => null);
  const store = accessStore();
  const profile = settingsStore().profile(locals.sessionId);
  if (change?.action === "leave" && typeof change.groupId === "string") {
    store.leaveGroup(profile, change.groupId);
  } else if (change?.action === "create" && typeof change.groupId === "string" &&
      typeof change.name === "string" && change.name.trim() && change.name.trim().length <= 120 &&
      typeof change.date === "string" && (change.date === "" || /^\d{4}-\d{2}-\d{2}$/.test(change.date) &&
        Number.isFinite(Date.parse(change.date)) && new Date(change.date).toISOString().slice(0, 10) === change.date)) {
    if (!store.createConcert(profile, change.groupId, change.name.trim(), change.date)) throw error(404, "Choir not found.");
  } else if (["add", "remove"].includes(change?.action) &&
      typeof change.concertId === "string" && typeof change.scoreId === "string") {
    const concert = store.concertsForProfile(profile).find(({ id }) => id === change.concertId);
    if (!concert) throw error(404, "Concert not found.");
    if (change.action === "add") {
      if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
      const score = accessibleScore(locals.sessionId, change.scoreId);
      if (!score?.groups?.some(({ id }) => id === concert.groupId)) throw error(404, "Score not found in this choir.");
    }
    store.updateConcertScore(profile, concert.id, change.scoreId, change.action === "remove");
  } else {
    throw error(400, "Invalid choir action.");
  }
  return json({ concerts: store.concertsForProfile(profile) });
};
