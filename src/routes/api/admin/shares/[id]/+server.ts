import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { adminCookie, requireAdmin } from "$lib/server/admin";
import { refreshCatalog } from "$lib/server/catalog-state";

export const PATCH: RequestHandler = async ({ cookies, params, request, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies.get(adminCookie));
  let body: { groupIds?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ message: "Invalid request body." }, { status: 400 });
  }
  if (!Array.isArray(body.groupIds) || !body.groupIds.length || !body.groupIds.every((group) => typeof group === "string")) {
    return json({ message: "Select one or more groups." }, { status: 400 });
  }
  try {
    if (!accessStore().updateShareGroups(params.id ?? "", body.groupIds as string[])) {
      return json({ message: "Share not found." }, { status: 404 });
    }
    void refreshCatalog();
    return json({ updated: true });
  } catch (cause) {
    if (cause instanceof Error && cause.message === "Choose one or more existing groups.") {
      return json({ message: cause.message }, { status: 400 });
    }
    throw cause;
  }
};

export const DELETE: RequestHandler = ({ cookies, params, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies.get(adminCookie));
  if (!accessStore().deleteShare(params.id ?? "")) return json({ message: "Share not found." }, { status: 404 });
  void refreshCatalog();
  return json({ deleted: true });
};
