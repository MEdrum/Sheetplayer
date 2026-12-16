import { error } from "@sveltejs/kit";
import { audioOptionId } from "$lib/server/catalog";
import { serveRecording } from "$lib/server/recording-cache";
import { serveAudioFile } from "$lib/server/audio-range";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { canAccessScore } from "$lib/server/score-access";
import { queueRecordingTiming } from "$lib/server/recording-timing";
import { recordingPreview } from "$lib/server/recording-preview";
import { sharedAudioFile } from "$lib/server/share-media";
import { shareCache } from "$lib/server/share-source";
import { warpedRecording } from "$lib/server/recording-warp";
import type { RequestHandler } from "./$types";

const handleAudio: RequestHandler = async ({ params, request, locals, url }) => {
  if (!/^[a-z0-9-]+$/.test(params.voice)) throw error(400, "Invalid voice name.");
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = getCatalogSnapshot().scores.find((item) => item.id === params.id);
  if (!score || !canAccessScore(locals.sessionId, score)) throw error(404, "TeachMe track not found.");
  const option = score.audioOptions?.find(({ url }) => "file-" + audioOptionId(url) === params.voice);
  const tracks = score.audioTracks ?? {};
  const path = option?.url ?? (Object.hasOwn(tracks, params.voice) ? tracks[params.voice] : undefined);
  if (!path) throw error(404, "TeachMe track not found.");
  const range = request.headers.get("range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw error(400, "Invalid audio byte range.");
  const name = option?.name ?? path;
  const file = sharedAudioFile(score, name, path);
  const cache = shareCache();
  if (url.searchParams.get("warp") === "1") {
    return warpedRecording(score, { key: file.key, name, load: async () => (await cache.get(file)).bytes }, request, url);
  }
  if (request.method !== "GET") throw error(405, "This action requires a time-warp request.");
  const analyze = () => { void queueRecordingTiming(score, name, path, { load: () => cache.peek(file) }, params.voice); };
  const local = await cache.locate(file);
  if (local) {
    try {
      const response = await recordingPreview(url, request, local.path) ?? await serveAudioFile(local.path, local.type, request, local.tag);
      analyze();
      return response;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
  }
  const cached = await cache.get(file).catch(() => { throw error(502, "The share recording could not be downloaded."); });
  analyze();
  return await recordingPreview(url, request, cached.bytes) ?? serveRecording(cached, request);
};

export const GET = handleAudio;
export const POST = handleAudio;
