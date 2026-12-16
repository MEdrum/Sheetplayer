import { error } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { audioOptionId, davFileUrl } from "$lib/server/catalog";
import { cachedRecording, cacheCompleteStream, recordingCacheControl, recordingLimit, rememberRecording, serveRecording } from "$lib/server/recording-cache";
import { driveCache } from "$lib/server/drive-cache-instance";
import { serveAudioFile } from "$lib/server/audio-range";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { canAccessScore } from "$lib/server/score-access";
import { queueRecordingTiming } from "$lib/server/recording-timing";
import { recordingPreview, recordingPreviewWindow } from "$lib/server/recording-preview";
import type { RequestHandler } from "./$types";

const audioMime: Record<string, string> = {
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac"
};
export const GET: RequestHandler = async ({ params, fetch, request, locals, url }) => {
  if (!/^[a-z0-9-]+$/.test(params.voice)) throw error(400, "Invalid voice name.");
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = getCatalogSnapshot().scores.find((item) => item.id === params.id);
  if (!score || !canAccessScore(locals.sessionId, score)) throw error(404, "TeachMe track not found.");
  const option = score.audioOptions?.find(({ url }) => "file-" + audioOptionId(url) === params.voice);
  const range = request.headers.get("range");
  if (score.driveFile && option) {
    const type = audioMime[option.name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";
    const path = await driveCache().file(option.url).catch((cause) => {
      throw error(502, cause instanceof Error ? cause.message : "Google Drive recording unavailable.");
    });
    void queueRecordingTiming(score, option.name, option.url, { path });
    return await recordingPreview(url, request, path) ?? serveAudioFile(path, type, request);
  }
  const tracks = score.audioTracks ?? {};
  const path = Object.hasOwn(tracks, params.voice) ? tracks[params.voice] :
    option?.url;
  const share = score.shareUrl ?? env.NEXTCLOUD_SHARE_URL;
  if (!path || !share) throw error(404, "TeachMe track not found.");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw error(400, "Invalid audio byte range.");
  const source = davFileUrl(share, path);
  const key = "nextcloud:" + source.href;
  const cached = cachedRecording(key);
  const analyze = () => { void queueRecordingTiming(score, option?.name ?? path, path, { key }, params.voice); };
  if (cached) {
    analyze();
    return await recordingPreview(url, request, cached.bytes) ?? serveRecording(cached, request);
  }
  const upstreamHeaders = new Headers({ "accept-encoding": "identity" });
  for (const name of ["range", "if-range", "if-none-match"]) {
    const value = request.headers.get(name);
    if (value) upstreamHeaders.set(name, value);
  }
  const response = await fetch(source, {
    headers: upstreamHeaders,
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(Number(env.NEXTCLOUD_TIMEOUT_MS ?? 15000))])
  }).catch(() => { throw error(502, "Nextcloud could not be reached for the TeachMe track."); });
  if (!response.ok && response.status !== 416 && response.status !== 304) {
    await response.body?.cancel();
    throw error(502, `Nextcloud returned HTTP ${response.status} for the TeachMe track.`);
  }
  const headers = new Headers({
    "content-type": audioMime[path.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream",
    "cache-control": recordingCacheControl,
    "x-content-type-options": "nosniff"
  });
  for (const name of ["accept-ranges", "content-range", "etag", "last-modified"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  const length = response.headers.get("content-length");
  if (length && !response.headers.get("content-encoding")) headers.set("content-length", length);
  if (recordingPreviewWindow(url) && response.status === 200 && !response.headers.get("content-encoding") &&
      Number(length) > 0 && Number(length) <= recordingLimit) {
    // Keep the cloud download on the server even when this is the first request for the file.
    const bytes = Buffer.from(await response.arrayBuffer());
    const stored = rememberRecording(key, bytes, headers.get("content-type")!);
    const preview = await recordingPreview(url, request, bytes);
    analyze();
    return preview ?? serveRecording(stored, request);
  }
  return new Response(cacheCompleteStream(key, response, headers.get("content-type")!, analyze), { status: response.status, headers });
};
