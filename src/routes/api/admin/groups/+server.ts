import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { adminCookie, requireAdmin } from "$lib/server/admin";
import { refreshCatalog } from "$lib/server/catalog-state";

export const GET: RequestHandler = ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies.get(adminCookie));
  return json({ groups: accessStore().listGroups() });
};

export const POST: RequestHandler = async ({ cookies, request, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies.get(adminCookie));
  let body: { name?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ message: "Invalid request body." }, { status: 400 });
  }
  if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 80) {
    return json({ message: "Group names must contain 1–80 characters." }, { status: 400 });
  }
  try {
    return json({ group: accessStore().createGroup(body.name) }, { status: 201 });
  } catch (cause) {
    if (cause instanceof Error && cause.message.includes("UNIQUE constraint failed")) {
      return json({ message: "A group with that name already exists." }, { status: 409 });
    }
    throw cause;
  }
};

export const DELETE: RequestHandler = ({ cookies, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies.get(adminCookie));
  const groupId = url.searchParams.get("id");
  if (!groupId) return json({ message: "A group ID is required." }, { status: 400 });
  if (!accessStore().deleteGroup(groupId)) return json({ message: "Group not found." }, { status: 404 });
  void refreshCatalog();
  return json({ deleted: true });
};
