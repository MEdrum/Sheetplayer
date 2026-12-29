import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { error } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import workerSource from "virtual:recording-timing-worker";
import { editableWarpAnchors, warpRecordingAt, type WarpComparison, type WarpPoint } from "../client/alignment-warp";
import type { AlignmentResult } from "../client/alignment-match";
import { beatTimingSeconds, bestRecordingVersion, localWarpRecording, scoreTimeAt, sourceTimeAt, startWarpPins, type PitchShift, type RecordingAlignment, type RecordingVersion, type TapHints, type WarpFit, type WarpHint } from "../score-timing";
import type { Score } from "../types";
import { voiceGroupOptions } from "../voice-groups";
import { accessStore } from "./access-instance";
import { serveAudioFile } from "./audio-range";
import { recordingPreview } from "./recording-preview";
import { RecordingAnalysisQueue } from "./recording-analysis-queue";
import { getMusicXml, scoreShareFile } from "./score-cache";
import { shareCache } from "./share-source";
import type { ShareFile } from "./share-file-cache";

const execute = promisify(execFile);
const running = new Map<string, Promise<void>>();
const attempts = new Map<string, number>();
const controllers = new Map<string, AbortController>();
const voiceRequests = new Map<string, { key: string; updated: number }>();
const queue = new RecordingAnalysisQueue();
const algorithm = 12; // Bump when offset, speed, or warp analysis changes.
const allowedFormats = "wav,mp3,mov,ogg,flac";
const binary = () => env.FFMPEG_BIN || "ffmpeg";
const renderRate = 48000;
const pcmFormat = ["-f", "f32le", "-ar", String(renderRate), "-ac", "2"];
const ffmpeg = ["-v", "error", "-nostdin", "-threads", "1", "-filter_threads", "1"];

type WarpMetrics = { fit?: WarpFit; correctedFit?: WarpFit; pitch?: PitchShift[] };
type WarpContext = { before: WarpPoint[]; after: WarpPoint[] };

async function fit(path: string, directory: string, xml: string, score: Score, source: RecordingSource,
    signal?: AbortSignal, pins?: WarpPoint[], hints?: WarpHint[], graph?: WarpPoint[], context?: WarpContext, measureMap?: WarpPoint[]) {
  signal?.throwIfAborted();
  const reference = !measureMap ? await source.reference?.load() : undefined;
  if (!measureMap && source.reference && !reference) throw error(404, "Alignment reference unavailable.");
  signal?.throwIfAborted();
  const referencePath = reference ? join(directory, "reference") : undefined;
  if (referencePath && reference) await writeFile(referencePath, reference, { signal, mode: 0o600 });
  const worker = new Worker(workerSource, {
    eval: true,
    workerData: {
      path, pcmPath: join(directory, "analysis.pcm"), ffmpeg: binary(), allowedFormats, xml,
      name: source.name, voices: source.voices, pins, hints, graph, context, referencePath, measureMap,
      groups: voiceGroupOptions(accessStore().getVoiceGroupConfig()),
      assignments: score.format === "midi" ? accessStore().getMidiVoices(score.id)?.assignments ?? {} : null
    }
  });
  const expire = () => void worker.terminate();
  const abort = () => {
    worker.postMessage("abort");
    setTimeout(expire, 100).unref();
  };
  signal?.addEventListener("abort", abort, { once: true });
  let timer = setTimeout(expire, 45000);
  try {
    return await new Promise<WarpMetrics & { timing: AlignmentResult | null; gain: number; comparison: WarpComparison | null; map?: WarpPoint[] | null }>((resolve, reject) => {
      worker.once("error", reject);
      worker.on("message", (message) => {
        if (typeof message.seconds === "number") {
          clearTimeout(timer);
          timer = setTimeout(expire, 45000 + message.seconds * 1000);
        } else resolve(message);
      });
      worker.once("exit", () => reject(new Error("Time-warp analysis did not finish.")));
    });
  } finally {
    signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
    await worker.terminate();
  }
}

function renderingTimeout(seconds: number) {
  return 30000 + Math.ceil(seconds * 200);
}

async function renderMappedAudio(input: string, output: string, directory: string, map: WarpPoint[], signal?: AbortSignal,
    fixed = new Set<number>(), leadIn = 0) {
  const pcm = join(directory, "decoded.pcm"), warped = join(directory, "warped.pcm");
  const first = map[0].recording, end = map.at(-1)!.recording;
  const sourceArgs = [
    ...ffmpeg, "-protocol_whitelist", "file,pipe", "-format_whitelist", allowedFormats, "-ss", String(Math.max(0, first)),
    "-i", input, "-map", "0:a:0"
  ];
  const encode = ["-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output];
  const delay = first < 0 ? `adelay=${-first * 1000}:all=1` : "";
  const lead = leadIn > 0 ? `adelay=${Math.round(leadIn * renderRate)}S:all=1` : "";
  if (map.length === 2) {
    const duration = map[1].score;
    await execute(binary(), [
      ...sourceArgs, "-af", `${delay ? delay + "," : ""}atempo=${(end - first) / duration},apad,atrim=duration=${duration}${lead ? "," + lead : ""}`,
      "-ar", String(renderRate), "-ac", "2", ...encode
    ], { signal, timeout: renderingTimeout(Math.max(duration, end - first)) });
    return;
  }
  // Avoid starting a new stretcher when consecutive anchors are effectively collinear.
  const segments = [map[0]];
  let start = 0;
  for (let next = 2; next < map.length; next++) {
    const left = map[start], right = map[next];
    const rate = (right.recording - left.recording) / (right.score - left.score);
    if (right.score - left.score <= 8 && map.slice(start + 1, next).every((point) =>
      !fixed.has(point.score) && Math.abs(left.recording + (point.score - left.score) * rate - point.recording) <= .015)) continue;
    start = next - 1;
    segments.push(map[start]);
  }
  segments.push(map.at(-1)!);
  await execute(binary(), [
    ...sourceArgs, ...(delay ? ["-af", delay] : []), "-t", String(end - first), ...pcmFormat, pcm
  ], { signal, timeout: renderingTimeout(end - first) });
  const source = await open(pcm, "r");
  try {
    const destination = await open(warped, "wx", 0o600);
    try {
      for (let i = 1; i < segments.length; i++) {
        const left = segments[i - 1], right = segments[i];
        const position = Math.round((left.recording - first) * renderRate) * 8;
        const size = Math.round((right.recording - first) * renderRate) * 8 - position;
        const duration = right.score - left.score;
        const frames = Math.round(right.score * renderRate) - Math.round(left.score * renderRate);
        const rate = (right.recording - left.recording) / duration;
        const segment = Buffer.alloc(size);
        // A short final frame from a decoder is zero-padded.
        let filled = 0;
        while (filled < size) {
          const { bytesRead } = await source.read(segment, filled, size - filled, position + filled);
          if (!bytesRead) break;
          filled += bytesRead;
        }
        const filter = `atempo=${rate},apad,atrim=end_sample=${frames},afade=t=in:d=0.005,afade=t=out:st=${duration - .005}:d=0.005`;
        const { stdout } = await processSegment(segment, filter, frames * 8, signal);
        await destination.writeFile(stdout);
      }
    } finally {
      await destination.close();
    }
  } finally {
    await source.close();
  }
  await execute(binary(), [
    ...ffmpeg, ...pcmFormat, "-i", warped, ...(lead ? ["-af", lead] : []), ...encode
  ], { signal, timeout: renderingTimeout(map.at(-1)!.score) });
}

function processSegment(input: Buffer, filter: string, size: number, signal?: AbortSignal) {
  const task = execute(binary(), [
    ...ffmpeg, ...pcmFormat, "-i", "pipe:0", "-af", filter, ...pcmFormat, "pipe:1"
  ], { signal, encoding: "buffer", timeout: 30000, maxBuffer: size + 65536 });
  task.child.stdin?.on("error", () => { /* FFmpeg's exit reports failures. */ });
  task.child.stdin?.end(input);
  return task;
}

export type RecordingSource = { key: string; name: string; voices?: number[]; load: () => Promise<Buffer | undefined>;
  reference?: Pick<RecordingSource, "key" | "load">; referenceUrl?: string };
type Processed = Exclude<RecordingVersion, "original">;
type SavedAnalysis = WarpMetrics & Pick<RecordingAlignment, "offsetMs" | "gain" | "fits" | "preferred"> & {
  maps: Record<Processed, WarpPoint[] | null>;
  localFits?: (number | null)[];
  preserveBaseline?: boolean;
  edited?: CachedWarpMap & { revision: string; offsets?: Record<number, number>; tapHints?: TapHints; opening?: WarpPoint };
};
type CachedWarpMap = WarpMetrics & { key: string; map: WarpPoint[] };
const processed = ["speed", "warp"] as const;

function fileKey(score: Score, source: RecordingSource) {
  const cache = shareCache();
  const scoreHash = score.localPath ? score.id : cache.fingerprint(scoreShareFile(score).key);
  const inputs = [
    score.id, score.modifiedAt, scoreHash, source.key, cache.fingerprint(source.key), source.name,
    accessStore().getVoiceGroupConfig(), score.format === "midi" ? accessStore().getMidiVoices(score.id)?.assignments : null,
    ...(source.voices ? [source.voices] : []),
    ...(source.reference ? [[source.reference.key, cache.fingerprint(source.reference.key)]] : [])
  ];
  const keyFor = (version: number) => createHash("sha256").update(JSON.stringify([version, ...inputs])).digest("hex");
  // Keep the baseline that the user's saved timing points refer to.
  for (const version of [11, 10, 9, 8, 7, 6, 5]) {
    const previous = keyFor(version);
    const legacy = cache.recordingAnalysis<SavedAnalysis>(previous);
    if (legacy?.edited || legacy?.preserveBaseline) return previous;
  }
  return keyFor(algorithm);
}

function rendition(key: string, source: RecordingSource, version: Processed, build?: () => Promise<Buffer>): ShareFile {
  return {
    key: key + "-" + version, name: source.name + (version === "speed" ? " (speed corrected)" : " (time warped)"),
    kind: "audio", processed: true, modified: null, version: null,
    download: build ?? (() => Promise.reject(new Error("Recording rendition unavailable."))),
    prepare: async (bytes) => ({ bytes, type: "audio/mp4" })
  };
}

async function renderCorrectedPitch(input: string, output: string, directory: string, map: WarpPoint[], pitch: PitchShift[],
    signal?: AbortSignal, leadIn = 0) {
  const commands: string[] = [];
  let previous = 0;
  const start = map[0].score - leadIn, duration = map.at(-1)!.score - start;
  for (const { time, cents } of pitch) {
    const changeAt = Math.max(0, scoreTimeAt(map, time) - start);
    if (changeAt >= duration || cents === previous) continue;
    for (let step = 0; step < 10; step++) {
      const position = Math.max(0, scoreTimeAt(map, time + step * .025) - start);
      if (position >= duration) break;
      const ratio = 2 ** ((previous + (cents - previous) * (step + 1) / 10) / 1200);
      commands.push(`${position.toFixed(5)} rubberband pitch ${ratio.toFixed(7)};`);
    }
    previous = cents;
  }
  if (!commands.length) return false;
  const control = join(directory, "pitch-commands");
  await writeFile(control, commands.join("\n"), { mode: 0o600, signal });
  await execute(binary(), [...ffmpeg, "-i", input, "-af",
    `asendcmd=f=pitch-commands,rubberband=formant=preserved:channels=together,apad,atrim=duration=${duration}`,
    "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output
  ], { cwd: directory, signal, timeout: renderingTimeout(duration) });
  return true;
}

async function cacheCorrectedPitch(key: string, source: RecordingSource, directory: string, map: WarpPoint[],
    pitch: PitchShift[] | undefined, signal: AbortSignal) {
  if (!pitch?.length) return;
  const cache = shareCache();
  const original = await cache.locate(rendition(key, source, "warp"));
  if (!original) return;
  await cache.get(rendition(key + "-pitch", source, "warp", async () => {
    const output = join(directory, "corrected.m4a");
    if (!await renderCorrectedPitch(original.path, output, directory, map, pitch, signal, map[0].score)) throw new Error("No pitch changes.");
    return readFile(output);
  }), false).catch((cause) => { if (!signal.aborted) console.warn("Could not prepare gentle pitch correction", cause); });
}

function legacyOffsets(automatic: WarpPoint[] | null, edited?: SavedAnalysis["edited"]) {
  if (!automatic || !edited) return;
  const inverse = automatic.map(({ score, recording }) => ({ score: recording, recording: score }));
  return Object.fromEntries(automatic.slice(1, -1).map(({ score }, index) => {
    const before = warpRecordingAt(inverse, warpRecordingAt(edited.map, score));
    return [index + 1, Math.max(-1600, Math.min(1600, Math.round(1000 * (before - score))))];
  }));
}

export function recordingAlignment(score: Score, source: RecordingSource): RecordingAlignment | undefined {
  const cache = shareCache();
  const key = fileKey(score, source);
  const saved = cache.recordingAnalysis<SavedAnalysis>(key);
  if (!saved) return;
  const available = {
    speed: Boolean(saved.maps.speed && cache.has(rendition(key, source, "speed"))),
    warp: Boolean(saved.maps.warp && cache.has(rendition(saved.edited?.revision ?? key, source, "warp")))
  };
  const current = saved.edited ?? saved;
  const pitchAvailable = available.warp && cache.has(rendition((saved.edited?.revision ?? key) + "-pitch", source, "warp"));
  const fits = { ...saved.fits, warp: current.fit?.overall ?? (saved.edited ? null : saved.fits.warp) };
  return { offsetMs: saved.offsetMs, gain: saved.gain, fits, available,
    anchors: saved.maps.warp ? editableWarpAnchors(saved.maps.warp, saved.maps.warp, current.fit?.local ?? (saved.edited ? undefined : saved.localFits))
      .map((point) => ({ ...point, recording: saved.edited ? warpRecordingAt(saved.edited.map, point.score) : point.recording })) : undefined,
    offsets: saved.edited?.offsets ?? legacyOffsets(saved.maps.warp, saved.edited),
    tapHints: saved.edited?.tapHints,
    opening: saved.edited?.opening,
    warpDuration: saved.maps.warp?.at(-1)?.score,
    automaticMap: saved.maps.warp ?? undefined,
    renderedMap: saved.edited?.map,
    baselineRevision: key,
    correctedFit: pitchAvailable ? current.correctedFit : undefined,
    pitchAvailable, referenceUrl: source.referenceUrl,
    voices: source.voices,
    revision: saved.edited?.revision ?? key, preparing: running.has(key),
    preferred: bestRecordingVersion({ ...fits, original: saved.offsetMs === null ? null : fits.original }, available, Boolean(saved.edited)) };
}

export function queueRecordingAlignment(score: Score, source: RecordingSource, requester?: string): Promise<void> {
  const requestKey = fileKey(score, source);
  const identity = requester ? JSON.stringify([requester, score.id, source.key]) : undefined;
  if (identity) {
    const previous = voiceRequests.get(identity);
    voiceRequests.set(identity, { key: requestKey, updated: Date.now() });
    if (previous && previous.key !== requestKey && ![...voiceRequests.values()].some(({ key, updated }) =>
      key === previous.key && updated > Date.now() - 30000)) controllers.get(previous.key)?.abort();
    if (voiceRequests.size > 4096) voiceRequests.delete(voiceRequests.keys().next().value!);
  }
  const existing = running.get(requestKey);
  if (existing) {
    if (identity && controllers.get(requestKey)?.signal.aborted) {
      return existing.then(() => {
        if (voiceRequests.get(identity)?.key === requestKey) return queueRecordingAlignment(score, source, requester);
      });
    }
    if (requester) queue.prioritize(requestKey);
    return existing;
  }
  const ready = recordingAlignment(score, source);
  const previous = shareCache().recordingAnalysis<SavedAnalysis>(requestKey);
  if ((ready && previous && (!previous.maps.warp || (previous.edited ?? previous).fit) &&
      (!(previous.edited ?? previous).pitch?.length || ready.pitchAvailable) &&
      processed.every((version) => !previous.maps[version] || ready.available[version])) ||
      (attempts.get(requestKey) ?? 0) > Date.now() || (!requester && running.size >= 24)) return Promise.resolve();

  const controller = new AbortController();
  controllers.set(requestKey, controller);
  const task = queue.enqueue(requestKey, Boolean(requester), controller.signal, async (signal) => {
    signal.throwIfAborted();
    const bytes = await source.load();
    if (!bytes) return;
    signal.throwIfAborted();
    const referenceBytes = await source.reference?.load();
    const prepared = source.reference ? { ...source, reference: { ...source.reference, load: async () => referenceBytes } } : source;
    const xml = await getMusicXml(score, false);
    signal.throwIfAborted();
    const key = fileKey(score, source);
    const cache = shareCache();
    let saved = cache.recordingAnalysis<SavedAnalysis>(key);
    const directory = await mkdtemp(join(tmpdir(), "sheetplayer-align-"));
    try {
      const input = join(directory, "recording");
      await writeFile(input, bytes, { mode: 0o600 });
      if (!saved) {
        const { timing, comparison, gain, fit: measured, correctedFit, pitch } = await fit(input, directory, xml, score, prepared, signal);
        signal.throwIfAborted();
        saved = {
          offsetMs: timing?.offsetMs ?? null,
          gain,
          fits: { original: comparison?.originalFit ?? null, speed: comparison?.speedFit ?? null, warp: comparison?.warpFit ?? null },
          preferred: comparison?.preferred ?? "original",
          fit: measured, correctedFit, pitch,
          localFits: comparison?.localFits,
          maps: { speed: comparison?.speed ?? null, warp: comparison?.warp ?? null }
        };
        cache.saveRecordingAnalysis(key, saved);
      }
      if (saved.maps.warp && !(saved.edited ?? saved).fit) {
        const map = saved.edited?.map ?? saved.maps.warp;
        const { fit: measured, correctedFit, pitch } = await fit(input, directory, xml, score, prepared, signal,
          undefined, undefined, saved.maps.warp, undefined, map);
        const metrics = { fit: measured ?? { overall: null, local: [] }, correctedFit, pitch };
        saved = saved.edited ? { ...saved, edited: { ...saved.edited, ...metrics } } : { ...saved, ...metrics };
        cache.saveRecordingAnalysis(key, saved);
      }
      for (const version of processed) {
        const edit = version === "warp" ? saved.edited : undefined;
        const map = edit?.map ?? saved.maps[version];
        if (!map) continue;
        await cache.get(rendition(edit?.revision ?? key, source, version, async () => {
          const output = join(directory, version + ".m4a");
          await renderMappedAudio(input, output, directory, map, signal);
          return readFile(output);
        }), false);
        if (version === "warp") await cacheCorrectedPitch(edit?.revision ?? key, source, directory, map, (edit ?? saved).pitch, signal);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }).catch((cause) => { if (!controller.signal.aborted) console.warn("Could not prepare recording alignment", { score: score.id, cause }); })
    .finally(() => {
      running.delete(requestKey);
      controllers.delete(requestKey);
      if (controller.signal.aborted) return;
      if (attempts.size >= 4096) attempts.delete(attempts.keys().next().value!);
      attempts.set(requestKey, Date.now() + 5 * 60_000);
    });
  running.set(requestKey, task);
  return task;
}

function savedWarp(score: Score, source: RecordingSource, revision: string) {
  const key = fileKey(score, source);
  const saved = shareCache().recordingAnalysis<SavedAnalysis>(key);
  if (!saved?.maps.warp || revision !== (saved.edited?.revision ?? key)) {
    throw error(409, "Recording timing changed. Reopen the editor and try again.");
  }
  return { key, saved, automatic: saved.maps.warp };
}

function pointTime(automatic: WarpPoint[], key: number) {
  if (!Number.isSafeInteger(key) || key === 0 || key >= automatic.length - 1) throw error(400, "Invalid timing point.");
  const time = key < 0 ? beatTimingSeconds(key) : automatic[key].score;
  if (time >= automatic.at(-1)!.score) throw error(400, "Invalid timing point.");
  return time;
}

function timingPins(automatic: WarpPoint[], offsets: Record<number, number>, opening?: WarpPoint | null) {
  const pins: WarpPoint[] = [];
  for (const [id, advance] of Object.entries(offsets)) {
    if (!Number.isInteger(advance) || Math.abs(advance) > 1600) throw error(400, "Invalid timing point.");
    const time = pointTime(automatic, Number(id));
    if (!advance) continue;
    pins.push({
      score: time,
      recording: opening
        ? localWarpRecording(automatic, opening, time, advance)
        : sourceTimeAt(automatic, time + advance / 1000)
    });
  }
  return pins.sort((left, right) => left.score - right.score);
}

function timingHints(automatic: WarpPoint[], hints: TapHints, opening?: WarpPoint | null): WarpHint[] {
  return Object.entries(hints).map(([key, hint]) => {
    if (!hint || !Number.isInteger(hint.advance) || Math.abs(hint.advance) > 1600 ||
        !Number.isInteger(hint.tolerance) || hint.tolerance < 70 || hint.tolerance > 500) throw error(400, "Invalid tap suggestion.");
    const score = pointTime(automatic, Number(key));
    const center = opening
      ? localWarpRecording(automatic, opening, score, hint.advance)
      : sourceTimeAt(automatic, score + hint.advance / 1000);
    const range = hint.tolerance / 1000;
    const baseline = opening ? startWarpPins(automatic, [], opening) : automatic;
    const tolerance = (sourceTimeAt(baseline, score + range) - sourceTimeAt(baseline, score - range)) / 2;
    return { score, recording: center, tolerance };
  }).sort((a, b) => a.score - b.score || a.recording - b.recording);
}

function startPins(automatic: WarpPoint[], targets: WarpPoint[], opening?: WarpPoint) {
  const end = automatic.at(-1)!;
  if (opening && (!Number.isFinite(opening.score) || !Number.isFinite(opening.recording) ||
      opening.score < 0 || opening.score >= end.score || opening.recording < 0 || opening.recording >= end.recording)) {
    throw error(400, "Choose a start within the score and recording.");
  }
  return startWarpPins(automatic, targets, opening);
}

async function renderConstrained(score: Score, source: RecordingSource, pins: WarpPoint[], signal?: AbortSignal,
    context?: WarpContext, hints?: WarpHint[], graph?: WarpPoint[], correctPitch = false,
    clip?: { start: number; end: number; reuseMap?: WarpPoint[]; pitch?: PitchShift[] }) {
  signal?.throwIfAborted();
  const bytes = await source.load();
  if (!bytes) throw error(404, "Recording unavailable.");
  const xml = await getMusicXml(score, false);
  const directory = await mkdtemp(join(tmpdir(), "sheetplayer-warp-edit-"));
  try {
    const input = join(directory, "recording"), output = join(directory, "warp.m4a");
    await writeFile(input, bytes, { mode: 0o600 });
    const { map, fit: measured, correctedFit, pitch } = clip?.reuseMap
      ? { map: clip.reuseMap, fit: undefined, correctedFit: undefined, pitch: clip.pitch }
      : await fit(input, directory, xml, score, source, signal, pins, hints, graph, context);
    if (!map) throw error(400, "These timing points are too close together or require too much stretching.");
    const start = Math.max(map[0].score, clip?.start ?? map[0].score);
    const end = Math.min(map.at(-1)!.score, clip?.end ?? map.at(-1)!.score);
    const at = (score: number) => ({ score, recording: warpRecordingAt(map, score) });
    const audible = [at(start), ...map.filter((point) => point.score > start && point.score < end), at(end)];
    const leadIn = start - (clip?.start ?? start);
    const relative = audible.map((point) => ({ ...point, score: point.score - start }));
    await renderMappedAudio(input, output, directory, relative, signal, new Set(pins.map((point) => point.score - start)), leadIn);
    const corrected = join(directory, "corrected.m4a");
    const shifted = correctPitch && pitch?.length && await renderCorrectedPitch(output, corrected, directory, audible, pitch, signal, leadIn);
    return { bytes: await readFile(shifted ? corrected : output), map, fit: measured, correctedFit, pitch, activeFit: shifted ? correctedFit : measured };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

let activePreviews = 0;
export async function previewRecordingOpening(score: Score, source: RecordingSource, revision: string,
    offsets: Record<number, number>, start: number, end: number, signal: AbortSignal, tapHints: TapHints,
    opening: WarpPoint | null, correctPitch: boolean) {
  const { automatic, saved } = savedWarp(score, source, revision);
  const to = Math.min(end, automatic.at(-1)!.score);
  if (to - start < .25 || to - start > 40 || (opening && opening.score >= to)) throw error(400, "Invalid start preview range.");
  const targets = timingPins(automatic, offsets, opening ?? undefined);
  const hints = timingHints(automatic, tapHints, opening ?? undefined);
  const pins = startPins(automatic, targets, opening ?? undefined);
  if (activePreviews >= 3) throw error(429, "Timing preview is busy. Try again shortly.");
  activePreviews++;
  try {
    return await renderConstrained(score, source, pins, signal, undefined, hints, automatic, correctPitch,
      { start, end: to, reuseMap: !opening && !targets.length && !hints.length ? automatic : undefined, pitch: saved.pitch });
  } finally {
    activePreviews--;
  }
}

export async function previewRecordingAnchors(score: Score, source: RecordingSource, revision: string,
    offsets: Record<number, number>, index: number, start: number, end: number, signal: AbortSignal, tapHints: TapHints = {},
    correctPitch = false, requestedOpening?: WarpPoint | null) {
  const { saved, automatic } = savedWarp(score, source, revision);
  const current = saved.edited?.map ?? automatic;
  const opening = requestedOpening === undefined ? saved.edited?.opening : requestedOpening ?? undefined;
  const from = Math.max(0, Math.min(start, automatic.at(-1)!.score));
  const to = Math.min(end, automatic.at(-1)!.score);
  if (to - from < .25 || to - from > 40) throw error(400, "Invalid preview range.");
  const time = pointTime(automatic, index);
  if (time < from || time >= to) {
    throw error(400, "Invalid preview timing point.");
  }
  const left = Math.max(from, automatic.findLast((point) => point.score <= time - 2)?.score ?? from);
  const right = Math.min(to, automatic.find((point) => point.score >= time + 2)?.score ?? to);
  const at = (score: number) => ({ score, recording: warpRecordingAt(current, score) });
  const constrainedPins = startPins(automatic, timingPins(automatic, offsets, opening), opening);
  const pins = constrainedPins.filter((point) => point.score >= left && point.score <= right);
  if (!pins.some((point) => Math.abs(point.score - time) < .0005) &&
      (saved.edited?.offsets?.[index] || !Object.keys(tapHints).length)) {
    pins.push(at(time));
  }
  if (!pins.some((point) => point.score === left)) pins.push(at(left));
  if (!pins.some((point) => point.score === right)) pins.push(at(right));
  const bounds = pins.sort((a, b) => a.score - b.score);
  const openingPin = opening && constrainedPins.find((point) => Math.abs(point.score - opening.score) < .0005);
  const contextual = (start: number, end: number) => [
    ...current.filter(({ score }) => score > start && score < end &&
      (!openingPin || Math.abs(score - openingPin.score) >= .0005)),
    ...(openingPin && openingPin.score > start && openingPin.score < end ? [openingPin] : [])
  ].sort((a, b) => a.score - b.score);
  const before = from < left ? [at(from), ...contextual(from, left)] : [];
  const after = right < to ? [...contextual(right, to), at(to)] : [];
  if (activePreviews >= 3) throw error(429, "Timing preview is busy. Try again shortly.");
  activePreviews++;
  try {
    const hints = timingHints(automatic, tapHints, opening).filter((point) => point.score >= left && point.score <= right);
    return await renderConstrained(score, source, bounds, signal, { before, after }, hints, automatic, correctPitch,
      { start: from, end: to });
  } finally {
    activePreviews--;
  }
}

export async function editRecordingAnchors(score: Score, source: RecordingSource,
    revision: string, offsets: Record<number, number>, tapHints: TapHints = {}, requestedOpening?: WarpPoint | null) {
  const { key, saved, automatic } = savedWarp(score, source, revision);
  if (running.has(key) || running.size >= 24) throw error(409, "Recording timing is busy. Try again shortly.");
  const opening = requestedOpening === undefined ? saved.edited?.opening : requestedOpening ?? undefined;
  const targets = timingPins(automatic, offsets, opening);
  const pins = startPins(automatic, targets, opening);
  const hints = timingHints(automatic, tapHints, opening);
  const constrained = Boolean(opening) || targets.length > 0 || hints.length > 0;
  const cache = shareCache();
  const next = constrained ? createHash("sha256").update(JSON.stringify([key, "constrained-v8", targets, hints,
    ...(opening ? [opening] : [])])).digest("hex") : key;
  if (next === revision) return recordingAlignment(score, source);
  const controller = new AbortController();
  controllers.set(key, controller);
  const task = queue.enqueue(key, true, controller.signal, async () => {
    controller.signal.throwIfAborted();
    await cache.get(rendition(next, source, "warp", async () => {
      if (constrained) {
        const rendered = await renderConstrained(score, source, pins, controller.signal, undefined, hints, automatic, false,
          opening ? { start: 0, end: automatic.at(-1)!.score } : undefined);
        cache.saveRecordingAnalysis(next + "-map", { key, map: rendered.map,
          fit: rendered.fit, correctedFit: rendered.correctedFit, pitch: rendered.pitch });
        return rendered.bytes;
      }
      const bytes = await source.load();
      if (!bytes) throw error(404, "Recording unavailable.");
      const directory = await mkdtemp(join(tmpdir(), "sheetplayer-warp-reset-"));
      try {
        const input = join(directory, "recording"), output = join(directory, "warp.m4a");
        await writeFile(input, bytes, { mode: 0o600 });
        await renderMappedAudio(input, output, directory, automatic, controller.signal);
        return await readFile(output);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }), false);
    controller.signal.throwIfAborted();
    if (fileKey(score, source) !== key) throw error(409, "Recording changed. Reopen the editor and try again.");
    const fitted = constrained ? cache.recordingAnalysis<CachedWarpMap>(next + "-map") : undefined;
    if (constrained && !fitted) throw error(500, "Could not load the updated timing map.");
    const edited = fitted ? { ...fitted, revision: next, offsets, tapHints, opening } : undefined;
    const directory = await mkdtemp(join(tmpdir(), "sheetplayer-pitch-"));
    try {
      await cacheCorrectedPitch(next, source, directory, fitted?.map ?? automatic, (fitted ?? saved).pitch, controller.signal);
    } finally { await rm(directory, { recursive: true, force: true }); }
    cache.saveRecordingAnalysis(key, { ...saved, edited, preserveBaseline: true });
  });
  const settled = task.catch(() => undefined).finally(() => {
    running.delete(key);
    controllers.delete(key);
  });
  running.set(key, settled);
  await task;
  await settled;
  return recordingAlignment(score, source);
}

export async function serveRecordingRendition(score: Score, source: RecordingSource, request: Request, version: Processed) {
  const cache = shareCache();
  const url = new URL(request.url);
  const key = fileKey(score, source);
  const saved = cache.recordingAnalysis<SavedAnalysis>(key);
  const requested = url.searchParams.get("analysis");
  let revision = version === "warp" ? saved?.edited?.revision ?? key : key;
  if (version === "warp" && requested && requested !== revision &&
      (requested === key || cache.recordingAnalysis<CachedWarpMap>(requested + "-map")?.key === key)) revision = requested;
  const pitch = version === "warp" && url.searchParams.get("pitch") === "1";
  const local = await cache.locate(rendition(revision + (pitch ? "-pitch" : ""), source, version));
  if (!local) throw error(404, "The processed recording is unavailable.");
  cache.touchKey(source.key);
  for (const candidate of processed) if (version !== candidate) cache.touchKey(rendition(key, source, candidate).key);
  return await recordingPreview(url, request, local.path) ?? serveAudioFile(local.path, local.type, request, local.tag);
}
