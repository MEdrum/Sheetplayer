import { redirect, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { settingsStore } from "$lib/server/settings-instance";

export const GET: RequestHandler = ({ cookies, locals, params, url, setHeaders }) => {
  setHeaders({ "cache-control": "no-store", "referrer-policy": "no-referrer" });
  const theme = accessStore().acceptInvitation(settingsStore().profile(locals.sessionId), params.token ?? "");
  cookies.set("sheetplayer_invite_result", JSON.stringify(theme ?? false), {
    httpOnly: true, secure: url.protocol === "https:", sameSite: "lax", path: "/", maxAge: 60
  });
  redirect(303, "/");
};
