import { env } from "$env/dynamic/private";
import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { adminCookie } from "$lib/server/admin";

const lifetimeSeconds = 8 * 60 * 60;

export const GET: RequestHandler = ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  return json({ enabled: Boolean(env.ADMIN_TOKEN), authenticated: accessStore().isAdminSession(cookies.get(adminCookie)) });
};

export const POST: RequestHandler = async ({ request, cookies, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  if (!env.ADMIN_TOKEN) return json({ message: "Admin access is not configured on this server." }, { status: 503 });
  let body: { token?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ message: "Invalid request body." }, { status: 400 });
  }
  if (typeof body.token !== "string") return json({ message: "Enter the admin token." }, { status: 400 });
  const session = accessStore().createAdminSession(env.ADMIN_TOKEN, body.token);
  if (!session) return json({ message: "The admin token is incorrect." }, { status: 401 });
  cookies.set(adminCookie, session, {
    httpOnly: true, secure: url.protocol === "https:", sameSite: "strict", path: "/", maxAge: lifetimeSeconds
  });
  return json({ authenticated: true });
};

export const DELETE: RequestHandler = ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  accessStore().revokeAdminSession(cookies.get(adminCookie));
  cookies.delete(adminCookie, { path: "/" });
  return json({ authenticated: false });
};
