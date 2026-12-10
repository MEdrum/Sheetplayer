import { error } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { davFileUrl } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, fetch, request }) => {
  if (!/^[a-z0-9-]+$/.test(params.voice)) throw error(400, "Invalid voice name.");
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = getCatalogSnapshot().scores.find((item) => item.id === params.id);
  const tracks = score?.audioTracks ?? {};
  const path = Object.hasOwn(tracks, params.voice) ? tracks[params.voice] : undefined;
  if (!path || !env.NEXTCLOUD_SHARE_URL) throw error(404, "TeachMe track not found.");
  const range = request.headers.get("range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw error(400, "Invalid audio byte range.");
  const response = await fetch(davFileUrl(env.NEXTCLOUD_SHARE_URL, path), {
    headers: range ? { range, "accept-encoding": "identity" } : { "accept-encoding": "identity" },
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(Number(env.NEXTCLOUD_TIMEOUT_MS ?? 15000))])
  }).catch(() => { throw error(502, "Nextcloud could not be reached for the TeachMe track."); });
  if (!response.ok && response.status !== 416) {
    await response.body?.cancel();
    throw error(502, `Nextcloud returned HTTP ${response.status} for the TeachMe track.`);
  }
  const headers = new Headers({
    "content-type": response.headers.get("content-type") ?? "application/octet-stream",
    "cache-control": "private, max-age=3600"
  });
  for (const name of ["accept-ranges", "content-range", "etag", "last-modified"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  const length = response.headers.get("content-length");
  if (length && !response.headers.get("content-encoding")) headers.set("content-length", length);
  return new Response(response.body, { status: response.status, headers });
};
