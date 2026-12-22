import { recordingVoiceSet } from "$lib/score-timing";
import { error } from "@sveltejs/kit";
import { audioOptionId } from "$lib/server/catalog";
import { serveRecording } from "$lib/server/recording-cache";
import { serveAudioFile } from "$lib/server/audio-range";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { canAccessScore } from "$lib/server/score-access";
import { recordingPreview } from "$lib/server/recording-preview";
import { sharedAudioFile } from "$lib/server/share-media";
import { shareCache } from "$lib/server/share-source";
import { serveRecordingRendition } from "$lib/server/recording-warp";
import { recordingSources, recordingSourceWithReference } from "$lib/server/recording-sources";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

const handleAudio: RequestHandler = async ({ params, request, locals, url }) => {
  if (!/^[a-z0-9-]+$/.test(params.voice)) throw error(400, "Invalid voice name.");
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = getCatalogSnapshot().scores.find((item) => item.id === params.id);
  if (!score || !canAccessScore(locals.sessionId, score)) throw error(404, "TeachMe track not found.");
  const option = score.audioOptions?.find(({ url }) => "file-" + audioOptionId(url) === params.voice);
  const tracks = score.audioTracks ?? {};
  const path = option?.url ?? (Object.hasOwn(tracks, params.voice) ? tracks[params.voice]
    : Object.values(tracks).find((url) => "file-" + audioOptionId(url) === params.voice));
  if (!path) throw error(404, "TeachMe track not found.");
  const range = request.headers.get("range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw error(400, "Invalid audio byte range.");
  const name = option?.name ?? path;
  const file = sharedAudioFile(score, name, path);
  const cache = shareCache();
  const source = { key: file.key, name, load: () => cache.peek(file) };
  const version = url.searchParams.get("processed");
  if (version === "speed" || version === "warp" || url.searchParams.get("warp") === "1") {
    const take = { ...source, voices: recordingVoiceSet(url.searchParams.get("voices")?.split(",").filter(Boolean).map(Number)) };
    const reference = url.searchParams.get("reference");
    const selected = reference ? recordingSourceWithReference(take, recordingSources(score, settingsStore().profile(locals.sessionId)), reference) : take;
    return serveRecordingRendition(score, selected, request, version === "speed" ? "speed" : "warp");
  }
  const local = await cache.locate(file);
  if (local) {
    try {
      return await recordingPreview(url, request, local.path) ?? await serveAudioFile(local.path, local.type, request, local.tag);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
  }
  const cached = await cache.get(file).catch(() => { throw error(502, "The share recording could not be downloaded."); });
  return await recordingPreview(url, request, cached.bytes) ?? serveRecording(cached, request);
};

export const GET = handleAudio;
