import { json, type RequestHandler } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { accessStore } from "$lib/server/access-instance";
import { requireAdmin } from "$lib/server/admin";
import { webDavUrl } from "$lib/server/catalog";
import { googleDriveLink } from "$lib/server/google-drive";
import { refreshCatalog } from "$lib/server/catalog-state";

export const GET: RequestHandler = ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  return json({ shares: accessStore().listShares() });
};

export const POST: RequestHandler = async ({ cookies, request, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  let body: { name?: unknown; url?: unknown; groupIds?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ message: "Invalid request body." }, { status: 400 });
  }
  if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 80) {
    return json({ message: "Share names must contain 1–80 characters." }, { status: 400 });
  }
  if (typeof body.url !== "string" || body.url.length > 2048) {
    return json({ message: "Enter a valid Nextcloud or Google Drive share URL." }, { status: 400 });
  }
  if (!Array.isArray(body.groupIds) || body.groupIds.length === 0 || !body.groupIds.every((group) => typeof group === "string")) {
    return json({ message: "Select one or more groups." }, { status: 400 });
  }
  try {
    const url = new URL(body.url);
    if (url.username || url.password) return json({ message: "Share URLs must not contain credentials." }, { status: 400 });
    if (googleDriveLink(url)) {
      if (!env.GOOGLE_DRIVE_API_KEY) {
        return json({ message: "Set GOOGLE_DRIVE_API_KEY on the server to add Google Drive shares." }, { status: 503 });
      }
    } else {
      webDavUrl(body.url);
    }
    const share = accessStore().createShare(body.name, body.url, body.groupIds as string[]);
    void refreshCatalog();
    return json({ share }, { status: 201 });
  } catch (cause) {
    if (cause instanceof Error && (cause.message === "Choose one or more existing groups." ||
        cause.message.includes("Invalid URL") || cause.message.includes("share URL") || cause.message.includes("end in /s/"))) {
      return json({ message: cause.message }, { status: 400 });
    }
    throw cause;
  }
};
