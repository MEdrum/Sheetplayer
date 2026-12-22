import { error, json } from "@sveltejs/kit";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { env } from "$env/dynamic/private";
import { emptyScoreTiming, maxRecordingAdvanceMs, minRecordingAdvanceMs, recordingVoiceSet } from "$lib/score-timing";
import { accessStore } from "$lib/server/access-instance";
import { audioOptionId } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import { settingsStore } from "$lib/server/settings-instance";
import { editRecordingAnchors, previewRecordingAnchors, queueRecordingAlignment, recordingAlignment, type RecordingSource } from "$lib/server/recording-warp";
import type { Score } from "$lib/types";
import { sharedAudioFile } from "$lib/server/share-media";
import { shareCache } from "$lib/server/share-source";
import type { RequestHandler } from "./$types";

const headers = { "cache-control": "private, no-store" };

async function requireScore(sessionId: string, scoreId: string) {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(sessionId, scoreId);
  if (!score) throw error(404, "Score not found.");
  const profile = settingsStore().profile(sessionId);
  const base = "/api/scores/" + score.id;
  const recordings = new Set([
    ...(score.audioOptions ?? []).map(({ url }) => base + "/audio/file-" + audioOptionId(url)),
    ...Object.values(score.audioTracks ?? {}).map((path) => base + "/audio/file-" + audioOptionId(path)),
    ...accessStore().accessibleAudio(profile, score.id).filter(({ shared }) => shared)
      .map(({ id }) => base + "/recordings?audio=" + id)
  ]);
  return { score, recordings, profile };
}

export const GET: RequestHandler = async ({ params, locals, url }) => {
  const { score, recordings, profile } = await requireScore(locals.sessionId, params.id);
  const timing = emptyScoreTiming();
  for (const { recording, advance } of accessStore().sharedTiming(score.id)) {
    if (!recording) timing.scoreAdvance = advance;
    else if (recordings.has(recording)) timing.recordings[recording] = advance;
  }
  timing.alignments = {};
  const choices = new Map<string, number[]>();
  for (const entry of url.searchParams.getAll("voices").slice(0, 256)) {
    try {
      const [recording, value] = JSON.parse(entry);
      const voices = recordingVoiceSet(value);
      if (typeof recording === "string" && voices) choices.set(recording, voices);
    } catch { /* Invalid selection. */ }
  }
  for (const [recording, source] of recordingSources(score, profile)) {
    source.voices = choices.get(recording);
    const result = recordingAlignment(score, source);
    if (result) timing.alignments[recording] = result;
    void queueRecordingAlignment(score, source, locals.sessionId);
  }
  return json(timing, { headers });
};

function recordingSources(score: Score, profile: string) {
  const sources = new Map<string, RecordingSource>();
  const options = new Map((score.audioOptions ?? []).map(({ url, name }) => [url, name]));
  for (const url of Object.values(score.audioTracks ?? {})) if (!options.has(url)) options.set(url, url);
  for (const [url, name] of options) {
    const file = sharedAudioFile(score, name, url);
    sources.set("/api/scores/" + score.id + "/audio/file-" + audioOptionId(url),
      { key: file.key, name, load: async () => (await shareCache().get(file, false)).bytes });
  }
  for (const { id, name } of accessStore().accessibleAudio(profile, score.id)) {
    sources.set("/api/scores/" + score.id + "/recordings?audio=" + id,
      { key: id, name, load: () => readFile(join(env.DATA_DIR ?? "./data", "recordings", id)) });
  }
  return sources;
}

export const PATCH: RequestHandler = async ({ params, locals, request, url }) => {
  if (request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const { score, recordings, profile } = await requireScore(locals.sessionId, params.id);
  const body = await request.json().catch(() => null);
  const { recording, advance, automatic = false } = body ?? {};
  if (body && Object.hasOwn(body, "offsets")) {
    const { offsets, revision, preview, tapHints = {} } = body;
    const voices = recordingVoiceSet(body.voices);
    if (typeof recording !== "string" || typeof revision !== "string" ||
        (body.voices !== undefined && !voices) || !offsets || typeof offsets !== "object" || Array.isArray(offsets) ||
        Object.keys(offsets).length > 4096 || !tapHints || typeof tapHints !== "object" || Array.isArray(tapHints) ||
        Object.keys(tapHints).length > 4096) {
      throw error(400, "Invalid local timing adjustment.");
    }
    const source = recordingSources(score, profile).get(recording);
    if (!source) throw error(404, "Recording not found.");
    source.voices = voices;
    if (preview) {
      const { start, end, index } = preview;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || !Number.isInteger(index)) {
        throw error(400, "Invalid preview range.");
      }
      const result = await previewRecordingAnchors(score, source, revision, offsets, index, start, end, request.signal, tapHints);
      return new Response(new Uint8Array(result.bytes), { headers: {
        ...headers, "content-type": "audio/mp4", "x-sheetplayer-preview-map": JSON.stringify(result.map)
      } });
    }
    return json(await editRecordingAnchors(score, source, revision, offsets, tapHints), { headers });
  }
  if (typeof recording === "string" && recording && advance === null && automatic === false) {
    if (!recordings.has(recording)) throw error(404, "Shared recording not found.");
    accessStore().clearSharedTiming(score.id, recording);
    return json({ advance: null }, { headers });
  }
  const min = recording ? (automatic ? -10250 : minRecordingAdvanceMs) : -250;
  const max = recording ? (automatic ? 10250 : maxRecordingAdvanceMs) : 250;
  if (typeof recording !== "string" || typeof automatic !== "boolean" ||
      !Number.isInteger(advance) || advance < min || advance > max ||
      (!recording && automatic)) throw error(400, "Invalid timing offset.");
  if (recording && !recordings.has(recording)) throw error(404, "Shared recording not found.");
  return json({ advance: accessStore().saveSharedTiming(score.id, recording, advance, automatic) }, { headers });
};
