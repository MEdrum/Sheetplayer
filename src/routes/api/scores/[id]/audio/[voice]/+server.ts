import { error } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { audioOptionId, davFileUrl } from "$lib/server/catalog";
import { audioRange } from "$lib/server/audio-range";
import { fetchDriveFile } from "$lib/server/google-drive";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { canAccessScore } from "$lib/server/score-access";
import type { RequestHandler } from "./$types";

const audioMime: Record<string, string> = {
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac"
};
const driveDownloads = new Map<string, { bytes: Promise<Buffer>; expires: number }>();

function downloadDriveAudio(id: string) {
  const cached = driveDownloads.get(id);
  if (cached && cached.expires > Date.now()) return cached.bytes;
  for (const [key, entry] of driveDownloads) if (entry.expires <= Date.now()) driveDownloads.delete(key);
  const bytes = fetchDriveFile(id, env.GDOWN_BIN || "gdown", Number(env.GOOGLE_DRIVE_TIMEOUT_MS || 60_000), 32 * 1024 * 1024)
    .catch(() => {
      driveDownloads.delete(id);
      throw error(502, "Google Drive could not load this recording.");
    });
  const entry = { bytes, expires: Infinity };
  driveDownloads.set(id, entry);
  void bytes.then(() => {
    entry.expires = Date.now() + 30_000;
    const complete = [...driveDownloads].filter(([, download]) => Number.isFinite(download.expires));
    for (const [key] of complete.slice(0, Math.max(0, complete.length - 4))) driveDownloads.delete(key);
    setTimeout(() => { if (driveDownloads.get(id) === entry) driveDownloads.delete(id); }, 30_000).unref();
  }, () => {});
  return bytes;
}

export const GET: RequestHandler = async ({ params, fetch, request, locals }) => {
  if (!/^[a-z0-9-]+$/.test(params.voice)) throw error(400, "Invalid voice name.");
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = getCatalogSnapshot().scores.find((item) => item.id === params.id);
  if (!score || !canAccessScore(locals.sessionId, score)) throw error(404, "TeachMe track not found.");
  const option = score.audioOptions?.find(({ url }) => "file-" + audioOptionId(url) === params.voice);
  const range = request.headers.get("range");
  if (score.driveFile && option) {
    const bytes = await downloadDriveAudio(option.url);
    const extension = option.name.split(".").at(-1)?.toLowerCase() ?? "";
    const headers = new Headers({
      "content-type": audioMime[extension] ?? "application/octet-stream",
      "cache-control": "private, no-store", "x-content-type-options": "nosniff"
    });
    const slice = audioRange(range, bytes.length, headers);
    return slice
      ? new Response(new Uint8Array(bytes.subarray(slice.start, slice.end + 1)), { status: slice.status, headers })
      : new Response(null, { status: 416, headers });
  }
  const tracks = score.audioTracks ?? {};
  const path = Object.hasOwn(tracks, params.voice) ? tracks[params.voice] :
    option?.url;
  const share = score.shareUrl ?? env.NEXTCLOUD_SHARE_URL;
  if (!path || !share) throw error(404, "TeachMe track not found.");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw error(400, "Invalid audio byte range.");
  const response = await fetch(davFileUrl(share, path), {
    headers: range ? { range, "accept-encoding": "identity" } : { "accept-encoding": "identity" },
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(Number(env.NEXTCLOUD_TIMEOUT_MS ?? 15000))])
  }).catch(() => { throw error(502, "Nextcloud could not be reached for the TeachMe track."); });
  if (!response.ok && response.status !== 416) {
    await response.body?.cancel();
    throw error(502, `Nextcloud returned HTTP ${response.status} for the TeachMe track.`);
  }
  const headers = new Headers({
    "content-type": audioMime[path.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff"
  });
  for (const name of ["accept-ranges", "content-range", "etag", "last-modified"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  const length = response.headers.get("content-length");
  if (length && !response.headers.get("content-encoding")) headers.set("content-length", length);
  return new Response(response.body, { status: response.status, headers });
};
