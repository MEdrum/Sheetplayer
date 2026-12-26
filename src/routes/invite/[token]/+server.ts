import type { RequestHandler } from "@sveltejs/kit";
import { redeemInvitation } from "$lib/server/redeem-invitation";

export const GET: RequestHandler = (event) => {
  event.setHeaders({ "cache-control": "no-store", "referrer-policy": "no-referrer" });
  redeemInvitation(event, event.params.token ?? "");
};
