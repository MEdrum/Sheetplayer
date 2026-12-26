import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { requireAdmin } from "$lib/server/admin";
import { inviteCodePattern } from "$lib/invite-code";

const color = /^#[\da-f]{6}$/i;
const expiry = { day: 1, week: 7, month: 30 } as const;

export const GET: RequestHandler = ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  return json({ invitations: accessStore().listInvitations() });
};

export const POST: RequestHandler = async ({ cookies, request, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  let body: {
    name?: unknown; groupIds?: unknown; accent?: unknown;
    secondaryAccent?: unknown; expiresIn?: unknown; sessionDays?: unknown; customToken?: unknown;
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
  if (body.expiresIn !== "never" && !(typeof body.expiresIn === "string" && Object.hasOwn(expiry, body.expiresIn))) {
    return json({ message: "Choose a valid invitation expiry." }, { status: 400 });
  }
  const sessionDays = body.sessionDays ?? null;
  if (sessionDays !== null && (typeof sessionDays !== "number" || !Number.isInteger(sessionDays) || sessionDays < 1 || sessionDays > 3650)) {
    return json({ message: "Choose an access duration from 1 to 3650 days, or leave it blank." }, { status: 400 });
  }
  const customToken = typeof body.customToken === "string" ? body.customToken.trim() : body.customToken;
  if (customToken !== undefined && (typeof customToken !== "string" || (customToken && !inviteCodePattern.test(customToken)))) {
    return json({ message: "Use 1–128 letters, numbers, hyphens, or underscores for the invite code." }, { status: 400 });
  }
  const expiresAt = body.expiresIn === "never" ? null :
    Date.now() + expiry[body.expiresIn as keyof typeof expiry] * 24 * 60 * 60 * 1000;
  try {
    const result = accessStore().createInvitation({
      name: body.name, groupIds: body.groupIds as string[], accent: body.accent,
      secondaryAccent: body.secondaryAccent, expiresAt, sessionDays, customToken: customToken || undefined
    });
    return json({
      invitation: result.invitation,
      url: new URL(`/invite/${result.token}`, url).toString()
    }, { status: 201 });
  } catch (cause) {
    if (cause instanceof Error && cause.message === "That invite code is already in use.") {
      return json({ message: cause.message }, { status: 409 });
    }
    if (cause instanceof Error && cause.message === "Choose one or more existing groups.") {
      return json({ message: cause.message }, { status: 400 });
    }
    throw cause;
  }
};
