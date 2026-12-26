import { redirect, type RequestEvent } from "@sveltejs/kit";
import { inviteCodePattern } from "$lib/invite-code";
import { accessStore } from "./access-instance";
import { settingsStore } from "./settings-instance";

export function invitationTokenFromInput(input: string): string {
  const value = input.trim();
  if (inviteCodePattern.test(value)) return value;
  try {
    const link = new URL(value);
    if (link.protocol !== "https:" && link.protocol !== "http:") return "";
    const segment = /^\/invite\/([^/]+)\/?$/.exec(link.pathname)?.[1];
    const token = segment ? decodeURIComponent(segment) : "";
    return inviteCodePattern.test(token) ? token : "";
  } catch {
    return "";
  }
}

export function redeemInvitation({ cookies, locals, url }: RequestEvent, token: string): never {
  const theme = token
    ? accessStore().acceptInvitation(settingsStore().profile(locals.sessionId), token)
    : null;
  cookies.set("sheetplayer_invite_result", JSON.stringify(theme ?? false), {
    httpOnly: true, secure: url.protocol === "https:", sameSite: "lax", path: "/", maxAge: 60
  });
  redirect(303, "/");
}
