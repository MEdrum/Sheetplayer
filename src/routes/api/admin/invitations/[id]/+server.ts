import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { adminCookie, requireAdmin } from "$lib/server/admin";

export const DELETE: RequestHandler = ({ cookies, params, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies.get(adminCookie));
  if (!accessStore().revokeInvitation(params.id ?? "")) return json({ message: "Invitation not found." }, { status: 404 });
  return json({ revoked: true });
};
