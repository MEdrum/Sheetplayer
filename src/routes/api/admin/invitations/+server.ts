import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { adminCookie, requireAdmin } from "$lib/server/admin";

const color = /^#[\da-f]{6}$/i;
const expiry = { day: 1, week: 7, month: 30 } as const;

export const GET: RequestHandler = ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies.get(adminCookie));
  return json({ invitations: accessStore().listInvitations() });
};

export const POST: RequestHandler = async ({ cookies, request, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies.get(adminCookie));
  let body: {
    name?: unknown; groupIds?: unknown; accent?: unknown;
    secondaryAccent?: unknown; expiresIn?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return json({ message: "Invalid request body." }, { status: 400 });
  }
  if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 80) {
    return json({ message: "Invitation names must contain 1–80 characters." }, { status: 400 });
  }
  if (!Array.isArray(body.groupIds) || body.groupIds.length === 0 || !body.groupIds.every((group) => typeof group === "string")) {
    return json({ message: "Select one or more groups." }, { status: 400 });
  }
  if (typeof body.accent !== "string" || !color.test(body.accent) ||
      typeof body.secondaryAccent !== "string" || !color.test(body.secondaryAccent)) {
    return json({ message: "Choose valid theme colors." }, { status: 400 });
  }
  if (body.expiresIn !== "never" && !(typeof body.expiresIn === "string" && body.expiresIn in expiry)) {
    return json({ message: "Choose a valid invitation expiry." }, { status: 400 });
  }
  const expiresAt = body.expiresIn === "never" ? null :
    Date.now() + expiry[body.expiresIn as keyof typeof expiry] * 24 * 60 * 60 * 1000;
  try {
    const result = accessStore().createInvitation({
      name: body.name, groupIds: body.groupIds as string[], accent: body.accent,
      secondaryAccent: body.secondaryAccent, expiresAt
    });
    return json({
      invitation: result.invitation,
      url: new URL(`/invite/${result.token}`, url).toString()
    }, { status: 201 });
  } catch (cause) {
    if (cause instanceof Error && cause.message === "Choose one or more existing groups.") {
      return json({ message: cause.message }, { status: 400 });
    }
    throw cause;
  }
};
