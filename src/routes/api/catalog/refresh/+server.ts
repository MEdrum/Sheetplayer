import { error, json } from "@sveltejs/kit";
import { getCatalogSnapshot, requestShareRefresh } from "$lib/server/catalog-state";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request, url }) => {
  if (request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  const started = await requestShareRefresh();
  return json({ started, error: started ? getCatalogSnapshot().error : null }, { headers: { "cache-control": "private, no-store" } });
};
