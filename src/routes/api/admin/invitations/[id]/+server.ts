import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { requireAdmin } from "$lib/server/admin";

export const GET: RequestHandler = ({ cookies, params, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  const link = accessStore().invitationLink(params.id ?? "");
  if (!link.exists) return json({ message: "Invitation not found." }, { status: 404 });
  if (!link.token) return json({ replace: true }, { status: 409 });
  return json({ url: new URL("/invite/" + link.token, url).toString() });
};

export const DELETE: RequestHandler = ({ cookies, params, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  if (!accessStore().revokeInvitation(params.id ?? "")) return json({ message: "Invitation not found." }, { status: 404 });
  return json({ revoked: true });
};

export const POST: RequestHandler = ({ cookies, params, request, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  if (request.headers.get("origin") !== url.origin) return json({ message: "Invalid request origin." }, { status: 403 });
  if (!accessStore().revokeInvitationAccess(params.id ?? "")) return json({ message: "Invitation access already revoked or not found." }, { status: 404 });
  return json({ revoked: true });
};

export const PATCH: RequestHandler = async ({ cookies, params, request, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  if (request.headers.get("origin") !== url.origin) return json({ message: "Invalid request origin." }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (body?.reactivate === true) {
    if (!accessStore().reactivateInvitation(params.id ?? "")) return json({ message: "Inactive invitation not found." }, { status: 404 });
    return json({ updated: true });
  }
  if (body?.replaceLink === true) {
    const token = accessStore().replaceInvitationLink(params.id ?? "");
    if (!token) return json({ message: "Invitation not found." }, { status: 404 });
    return json({ url: new URL("/invite/" + token, url).toString() });
  }
  const days: unknown = body?.sessionDays;
  if (days !== null && (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650)) {
    return json({ message: "Choose an access duration from 1 to 3650 days, or leave it blank." }, { status: 400 });
  }
  if (!accessStore().setInvitationSessionDays(params.id ?? "", days)) return json({ message: "Active invitation not found." }, { status: 404 });
  return json({ updated: true });
};
