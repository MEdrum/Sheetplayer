import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { requireAdmin } from "$lib/server/admin";
import { refreshCatalog } from "$lib/server/catalog-state";

export const PATCH: RequestHandler = async ({ cookies, params, request, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  let body: { groupIds?: unknown; name?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ message: "Invalid request body." }, { status: 400 });
  }
  if (body && Object.hasOwn(body, "name")) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 80) return json({ message: "Share names must contain 1–80 characters." }, { status: 400 });
    if (!accessStore().renameShare(params.id ?? "", name)) return json({ message: "Share not found." }, { status: 404 });
    void refreshCatalog(true);
    return json({ updated: true });
  }
  if (!Array.isArray(body?.groupIds) || !body.groupIds.length || !body.groupIds.every((group) => typeof group === "string")) {
    return json({ message: "Select one or more groups." }, { status: 400 });
  }
  try {
    if (!accessStore().updateShareGroups(params.id ?? "", body.groupIds as string[])) {
      return json({ message: "Share not found." }, { status: 404 });
    }
    void refreshCatalog(true);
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
  requireAdmin(cookies);
  if (!accessStore().deleteShare(params.id ?? "")) return json({ message: "Share not found." }, { status: 404 });
  void refreshCatalog(true);
  return json({ deleted: true });
};
