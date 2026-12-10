import { error, json } from "@sveltejs/kit";
import { isSettings, isSettingsPatch } from "$lib/server/settings";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

const headers = { "cache-control": "no-store" };

export const GET: RequestHandler = async ({ locals }) =>
  json(await settingsStore().get(locals.sessionId), { headers });

export const PATCH: RequestHandler = async ({ request, locals }) => {
  if (!/^application\/json(?:$|;)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const value: unknown = await request.json().catch(() => undefined);
  if (!isSettingsPatch(value)) throw error(400, "Invalid settings changes.");
  return json(await settingsStore().update(locals.sessionId, value), { headers });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  if (!/^application\/json(?:$|;)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const value: unknown = await request.json().catch(() => undefined);
  if (!isSettings(value)) throw error(400, "Invalid settings.");
  return json(await settingsStore().replace(locals.sessionId, value), { headers });
};

export const DELETE: RequestHandler = async ({ cookies, locals }) => {
  await settingsStore().clear(locals.sessionId);
  cookies.delete("sheetplayer_session", { path: "/" });
  return json({ cleared: true }, { headers });
};
