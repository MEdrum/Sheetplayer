import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { requireAdmin } from "$lib/server/admin";

export const GET: RequestHandler = ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  return json({ themes: accessStore().invitationThemes() });
};

export const POST: RequestHandler = async ({ cookies, request, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  if (request.headers.get("origin") !== url.origin) return json({ message: "Invalid request origin." }, { status: 403 });
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const color = /^#[\da-f]{6}$/i;
  if (!name || name.length > 80 || typeof body.accent !== "string" || !color.test(body.accent) ||
      typeof body.secondaryAccent !== "string" || !color.test(body.secondaryAccent)) {
    return json({ message: "Enter a theme name and choose two valid colors." }, { status: 400 });
  }
  accessStore().saveInvitationTheme({ name, accent: body.accent, secondaryAccent: body.secondaryAccent });
  return json({ themes: accessStore().invitationThemes() });
};
