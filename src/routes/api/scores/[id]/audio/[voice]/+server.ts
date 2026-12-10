import { error } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { davFileUrl } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, fetch }) => {
  if (!/^[a-z0-9-]+$/.test(params.voice)) throw error(400, "Invalid voice name.");
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = getCatalogSnapshot().scores.find((item) => item.id === params.id);
  const path = score?.audioTracks?.[params.voice];
  if (!path || !env.NEXTCLOUD_SHARE_URL) throw error(404, "TeachMe track not found.");
  const response = await fetch(davFileUrl(env.NEXTCLOUD_SHARE_URL, path), {
    signal: AbortSignal.timeout(Number(env.NEXTCLOUD_TIMEOUT_MS ?? 15000))
  }).catch(() => { throw error(502, "Nextcloud could not be reached for the TeachMe track."); });
  if (!response.ok) throw error(502, `Nextcloud returned HTTP ${response.status} for the TeachMe track.`);
  return new Response(response.body, {
    headers: {
      "content-type": response.headers.get("content-type") ?? "application/octet-stream",
      "cache-control": "private, max-age=3600"
    }
  });
};
