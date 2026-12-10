import { error } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { accessStore } from "./access-instance";

export const adminCookie = "sheetplayer_admin";

export function adminEnabled(): boolean {
  return Boolean(env.ADMIN_TOKEN);
}

export function requireAdmin(session: string | undefined): void {
  if (!accessStore().isAdminSession(session)) throw error(401, "Admin access is required.");
}
