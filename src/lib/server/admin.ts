import { error, type Cookies } from "@sveltejs/kit";
import { accessStore } from "./access-instance";

const deviceCookie = "sheetplayer_admin_device";
// Use a new name so sessions issued by the previous token flow cannot bypass the password.
const passwordCookie = "sheetplayer_admin_password_session";

export function adminStatus(cookies: Cookies) {
  const store = accessStore();
  const passwordRequired = store.adminPasswordRequired();
  const linked = store.isAdminDevice(cookies.get(deviceCookie));
  const authenticated = passwordRequired ? store.isAdminSession(cookies.get(passwordCookie)) : linked;
  return { passwordRequired, linked, authenticated };
}

export function requireAdmin(cookies: Cookies): void {
  if (!adminStatus(cookies).authenticated) throw error(401, "Admin access is required.");
}

export function setAdminDevice(cookies: Cookies, url: URL, device: string) {
  cookies.set(deviceCookie, device, {
    path: "/", httpOnly: true, secure: url.protocol === "https:", sameSite: "strict", maxAge: 365 * 24 * 60 * 60
  });
}

export function setAdminPasswordSession(cookies: Cookies, url: URL, session: string) {
  cookies.set(passwordCookie, session, {
    path: "/", httpOnly: true, secure: url.protocol === "https:", sameSite: "strict", maxAge: 8 * 60 * 60
  });
}

export function clearAdminPasswordSession(cookies: Cookies) {
  accessStore().revokeAdminSession(cookies.get(passwordCookie));
  cookies.delete(passwordCookie, { path: "/" });
}

export async function readAdminBody(request: Request, url: URL): Promise<Record<string, unknown>> {
  if (request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw error(415, "Expected a JSON request.");
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw error(400, "Invalid request body.");
  return body as Record<string, unknown>;
}
