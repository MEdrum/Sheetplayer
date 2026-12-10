import { error, json } from "@sveltejs/kit";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

const headers = { "cache-control": "no-store" };
const token = /^[a-zA-Z0-9_-]{22}$/;

export const GET: RequestHandler = ({ locals }) =>
  json({ devices: settingsStore().list(locals.sessionId) }, { headers });

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!/^application\/json(?:$|;)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const value = await request.json().catch(() => undefined);
  const store = settingsStore();
  if (value?.action === "issue") return json(await store.issue(locals.sessionId), { headers });
  if (value?.action === "redeem" && typeof value.code === "string" && token.test(value.code)) {
    const settings = await store.redeem(locals.sessionId, value.code);
    if (!settings) throw error(404, "This pairing code is invalid, expired or already used.");
    return json({ settings, devices: store.list(locals.sessionId) }, { headers });
  }
  if (value?.action === "revoke" && typeof value.id === "string" && token.test(value.id)) {
    if (!store.revoke(locals.sessionId, value.id)) throw error(404, "Linked device was not found.");
    return json({ devices: store.list(locals.sessionId) }, { headers });
  }
  throw error(400, "Invalid pairing request.");
};
