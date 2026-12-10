import { error, json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import {
  adminStatus, clearAdminPasswordSession, readAdminBody, requireAdmin,
  setAdminDevice, setAdminPasswordSession
} from "$lib/server/admin";

const headers = { "cache-control": "private, no-store" };

export const GET: RequestHandler = ({ cookies }) => json(adminStatus(cookies), { headers });

export const POST: RequestHandler = async ({ request, cookies, url }) => {
  const { password } = await readAdminBody(request, url);
  const store = accessStore();
  if (password === undefined) {
    const device = store.bootstrapAdminDevice();
    if (device) setAdminDevice(cookies, url, device);
  } else {
    if (typeof password !== "string" || !password || password.length > 1024) throw error(400, "Enter the admin password.");
    const session = store.createAdminSession(password);
    if (!session) throw error(401, "The admin password is incorrect.");
    // Installations migrating from ADMIN_TOKEN get a linked device on their first successful sign-in.
    const device = store.bootstrapAdminDevice(true);
    if (device) setAdminDevice(cookies, url, device);
    setAdminPasswordSession(cookies, url, session);
  }
  return json(adminStatus(cookies), { headers });
};

export const PATCH: RequestHandler = async ({ request, cookies, url }) => {
  const { password } = await readAdminBody(request, url);
  requireAdmin(cookies);
  if (typeof password !== "string" || password.length > 1024) throw error(400, "Enter a password of up to 1024 characters.");
  const session = accessStore().updateAdminPassword(password);
  if (session) setAdminPasswordSession(cookies, url, session);
  else clearAdminPasswordSession(cookies);
  return json(adminStatus(cookies), { headers });
};

export const DELETE: RequestHandler = ({ request, cookies, url }) => {
  if (request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  clearAdminPasswordSession(cookies);
  return json(adminStatus(cookies), { headers });
};
