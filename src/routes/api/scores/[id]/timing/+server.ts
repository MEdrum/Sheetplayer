import { error, json } from "@sveltejs/kit";
import { emptyScoreTiming, maxRecordingAdvanceMs, minRecordingAdvanceMs, recordingVoiceSet } from "$lib/score-timing";
import { accessStore } from "$lib/server/access-instance";
import { audioOptionId } from "$lib/server/catalog";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import { settingsStore } from "$lib/server/settings-instance";
import { editRecordingAnchors, previewRecordingAnchors, previewRecordingOpening, queueRecordingAlignment, recordingAlignment } from "$lib/server/recording-warp";
import { recordingSources, recordingSourceWithReference } from "$lib/server/recording-sources";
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
  const references = new Map<string, string>();
  const sources = recordingSources(score, profile);
  for (const entry of url.searchParams.getAll("reference").slice(0, 256)) {
    try {
      const [recording, reference] = JSON.parse(entry);
      if (typeof recording === "string" && recording !== reference && sources.has(reference)) references.set(recording, reference);
    } catch { /* Invalid selection. */ }
  }
  for (const [recording, take] of sources) {
    const baseline = { ...take, voices: choices.get(recording) };
    const source = recordingSourceWithReference(baseline, sources, references.get(recording) ?? null);
    const result = recordingAlignment(score, source);
    if (result) timing.alignments[recording] = result;
    else if (source.reference) {
      const current = recordingAlignment(score, baseline);
      if (current) timing.alignments[recording] = { ...current, preparing: true };
    }
    void queueRecordingAlignment(score, source, locals.sessionId);
  }
  timing.sliceAlignments = {};
  for (const entry of url.searchParams.getAll("sliceReference").slice(0, 64)) {
    let slice: unknown, recording: unknown, reference: unknown;
    try { [slice, recording, reference] = JSON.parse(entry); } catch { continue; }
    if (typeof slice !== "string" || !/^extra-[a-z0-9-]{1,60}$/.test(slice) ||
        typeof recording !== "string" || typeof reference !== "string" || recording === reference ||
        (reference && !sources.has(reference))) continue;
    const take = sources.get(recording);
    if (!take) continue;
    const source = recordingSourceWithReference({ ...take, voices: choices.get(recording) }, sources, reference);
    const alignment = recordingAlignment(score, source);
    if (alignment) timing.sliceAlignments[slice] = { recording, alignment };
    void queueRecordingAlignment(score, source, locals.sessionId + ":" + slice);
  }
  return json(timing, { headers });
};

export const PATCH: RequestHandler = async ({ params, locals, request, url }) => {
  if (request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw error(415, "Expected JSON.");
  const { score, recordings, profile } = await requireScore(locals.sessionId, params.id);
  const body = await request.json().catch(() => null);
  const { recording, advance, automatic = false } = body ?? {};
  if (body && Object.hasOwn(body, "offsets")) {
    const { offsets, revision, preview, reference, opening, correctPitch = false, tapHints = {} } = body;
    const voices = recordingVoiceSet(body.voices);
    if (typeof recording !== "string" || typeof revision !== "string" ||
        (body.voices !== undefined && !voices) || (reference !== undefined && typeof reference !== "string") ||
        typeof correctPitch !== "boolean" ||
        (opening != null && (!Number.isFinite(opening.score) || !Number.isFinite(opening.recording))) ||
        !offsets || typeof offsets !== "object" || Array.isArray(offsets) ||
        Object.keys(offsets).length > 4096 || !tapHints || typeof tapHints !== "object" || Array.isArray(tapHints) ||
        Object.keys(tapHints).length > 4096) {
      throw error(400, "Invalid local timing adjustment.");
    }
    const sources = recordingSources(score, profile);
    const take = sources.get(recording);
    if (!take) throw error(404, "Recording not found.");
    const source = recordingSourceWithReference(take, sources, reference ?? null);
    source.voices = voices;
    if (preview) {
      const { start, end, index } = preview;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0) {
        throw error(400, "Invalid preview range.");
      }
      if (preview.opening === true && opening !== undefined) {
        const result = await previewRecordingOpening(score, source, revision, offsets, start, end, request.signal, tapHints, opening, correctPitch);
        return new Response(new Uint8Array(result.bytes), { headers: { ...headers, "content-type": "audio/mp4" } });
      }
      if (!Number.isInteger(index)) throw error(400, "Invalid preview timing point.");
      const result = await previewRecordingAnchors(score, source, revision, offsets, index, start, end, request.signal, tapHints, correctPitch, opening);
      return new Response(new Uint8Array(result.bytes), { headers: {
        ...headers, "content-type": "audio/mp4", "x-sheetplayer-preview-map": JSON.stringify(result.map),
        "x-sheetplayer-preview-fit": JSON.stringify(result.activeFit?.local.flatMap((fit, index) =>
          fit === null ? [] : [[index, Math.round(fit * 100)]]) ?? [])
      } });
    }
    return json(await editRecordingAnchors(score, source, revision, offsets, tapHints, opening), { headers });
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
