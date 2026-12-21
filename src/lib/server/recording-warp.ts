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
import type { RecordingAlignment, RecordingVersion } from "../score-timing";
import type { Score } from "../types";
import { voiceGroupOptions } from "../voice-groups";
import { accessStore } from "./access-instance";
import { serveAudioFile } from "./audio-range";
import { recordingPreview } from "./recording-preview";
import { getMusicXml, scoreShareFile } from "./score-cache";
import { shareCache } from "./share-source";
import type { ShareFile } from "./share-file-cache";

const execute = promisify(execFile);
const running = new Map<string, Promise<void>>();
const attempts = new Map<string, number>();
let queue = Promise.resolve();
const algorithm = 5; // Bump when offset, speed, or warp analysis changes.
const allowedFormats = "wav,mp3,mov,ogg,flac";
const binary = () => env.FFMPEG_BIN || "ffmpeg";
const renderRate = 48000;
const pcmFormat = ["-f", "f32le", "-ar", String(renderRate), "-ac", "2"];
const ffmpeg = ["-v", "error", "-nostdin", "-threads", "1", "-filter_threads", "1"];

async function fit(path: string, directory: string, xml: string, score: Score, name: string) {
  const worker = new Worker(workerSource, {
    eval: true,
    workerData: {
      path, pcmPath: join(directory, "analysis.pcm"), ffmpeg: binary(), allowedFormats, xml, name,
      groups: voiceGroupOptions(accessStore().getVoiceGroupConfig()),
      assignments: score.format === "midi" ? accessStore().getMidiVoices(score.id)?.assignments ?? {} : null
    }
  });
  const expire = () => void worker.terminate();
  let timer = setTimeout(expire, 45000);
  try {
    return await new Promise<{ timing: AlignmentResult | null; gain: number; comparison: WarpComparison | null }>((resolve, reject) => {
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
    clearTimeout(timer);
    await worker.terminate();
  }
}

function renderingTimeout(seconds: number) {
  return 30000 + Math.ceil(seconds * 200);
}

async function renderMappedAudio(input: string, output: string, directory: string, map: WarpPoint[]) {
  const pcm = join(directory, "decoded.pcm"), warped = join(directory, "warped.pcm");
  const first = map[0].recording, end = map.at(-1)!.recording;
  const sourceArgs = [
    ...ffmpeg, "-protocol_whitelist", "file,pipe", "-format_whitelist", allowedFormats, "-ss", String(first),
    "-i", input, "-map", "0:a:0"
  ];
  const encode = ["-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output];
  if (map.length === 2) {
    const duration = map[1].score;
    await execute(binary(), [
      ...sourceArgs, "-af", `atempo=${(end - first) / duration},apad,atrim=duration=${duration}`,
      "-ar", String(renderRate), "-ac", "2", ...encode
    ], { timeout: renderingTimeout(Math.max(duration, end - first)) });
    return;
  }
  // Avoid starting a new stretcher when consecutive anchors are effectively collinear.
  const segments = [map[0]];
  let start = 0;
  for (let next = 2; next < map.length; next++) {
    const left = map[start], right = map[next];
    const rate = (right.recording - left.recording) / (right.score - left.score);
    if (right.score - left.score <= 8 && map.slice(start + 1, next).every((point) =>
      Math.abs(left.recording + (point.score - left.score) * rate - point.recording) <= .015)) continue;
    start = next - 1;
    segments.push(map[start]);
  }
  segments.push(map.at(-1)!);
  await execute(binary(), [
    ...sourceArgs, "-t", String(end - first), ...pcmFormat, pcm
  ], { timeout: renderingTimeout(end - first) });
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
        const { stdout } = await processSegment(segment, filter, frames * 8);
        await destination.writeFile(stdout);
      }
    } finally {
      await destination.close();
    }
  } finally {
    await source.close();
  }
  await execute(binary(), [
    ...ffmpeg, ...pcmFormat, "-i", warped, ...encode
  ], { timeout: renderingTimeout(map.at(-1)!.score) });
}

function processSegment(input: Buffer, filter: string, size: number) {
  const task = execute(binary(), [
    ...ffmpeg, ...pcmFormat, "-i", "pipe:0", "-af", filter, ...pcmFormat, "pipe:1"
  ], { encoding: "buffer", timeout: 30000, maxBuffer: size + 65536 });
  task.child.stdin?.on("error", () => { /* FFmpeg's exit reports failures. */ });
  task.child.stdin?.end(input);
  return task;
}

export type RecordingSource = { key: string; name: string; load: () => Promise<Buffer | undefined> };
type Processed = Exclude<RecordingVersion, "original">;
type SavedAnalysis = Pick<RecordingAlignment, "offsetMs" | "gain" | "fits" | "preferred"> & {
  maps: Record<Processed, WarpPoint[] | null>;
  localFits?: (number | null)[];
  edited?: { revision: string; map: WarpPoint[] };
};
const processed = ["speed", "warp"] as const;

function fileKey(score: Score, source: RecordingSource) {
  const cache = shareCache();
  const scoreHash = score.localPath ? score.id : cache.fingerprint(scoreShareFile(score).key);
  return createHash("sha256").update(JSON.stringify([
    algorithm, score.id, score.modifiedAt, scoreHash, source.key, cache.fingerprint(source.key), source.name,
    accessStore().getVoiceGroupConfig(), score.format === "midi" ? accessStore().getMidiVoices(score.id)?.assignments : null
  ])).digest("hex");
}

function rendition(key: string, source: RecordingSource, version: Processed, build?: () => Promise<Buffer>): ShareFile {
  return {
    key: key + "-" + version, name: source.name + (version === "speed" ? " (speed corrected)" : " (time warped)"),
    kind: "audio", processed: true, modified: null, version: null,
    download: build ?? (() => Promise.reject(new Error("Recording rendition unavailable."))),
    prepare: async (bytes) => ({ bytes, type: "audio/mp4" })
  };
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
  return { offsetMs: saved.offsetMs, gain: saved.gain, fits: { ...saved.fits, warp: saved.edited ? null : saved.fits.warp }, available,
    anchors: saved.maps.warp ? editableWarpAnchors(saved.maps.warp, saved.edited?.map ?? saved.maps.warp, saved.localFits) : undefined,
    revision: saved.edited?.revision ?? key, preparing: running.has(key),
    preferred: saved.preferred === "warp" && available.warp ? "warp" : available.speed ? "speed" : "original" };
}

export function queueRecordingAlignment(score: Score, source: RecordingSource): Promise<void> {
  const requestKey = fileKey(score, source);
  const existing = running.get(requestKey);
  if (existing) return existing;
  const ready = recordingAlignment(score, source);
  const previous = shareCache().recordingAnalysis<SavedAnalysis>(requestKey);
  if ((ready && previous && processed.every((version) => !previous.maps[version] || ready.available[version])) ||
      (attempts.get(requestKey) ?? 0) > Date.now() || running.size >= 24) return Promise.resolve();

  const task = queue.then(async () => {
    const bytes = await source.load();
    if (!bytes) return;
    const xml = await getMusicXml(score, false);
    const key = fileKey(score, source);
    const cache = shareCache();
    let saved = cache.recordingAnalysis<SavedAnalysis>(key);
    if (saved && processed.every((version) => !saved!.maps[version] ||
      cache.has(rendition(version === "warp" ? saved!.edited?.revision ?? key : key, source, version)))) return;
    const directory = await mkdtemp(join(tmpdir(), "sheetplayer-align-"));
    try {
      const input = join(directory, "recording");
      await writeFile(input, bytes, { mode: 0o600 });
      if (!saved) {
        const { timing, comparison, gain } = await fit(input, directory, xml, score, source.name);
        saved = {
          offsetMs: timing?.offsetMs !== null && timing?.offsetMs !== undefined && Math.abs(timing.offsetMs) <= 10250
            ? timing.offsetMs : null,
          gain,
          fits: { original: comparison?.originalFit ?? null, speed: comparison?.speedFit ?? null, warp: comparison?.warpFit ?? null },
          preferred: comparison?.preferred ?? "original",
          localFits: comparison?.localFits,
          maps: { speed: comparison?.speed ?? null, warp: comparison?.warp ?? null }
        };
        cache.saveRecordingAnalysis(key, saved);
      }
      for (const version of processed) {
        const edit = version === "warp" ? saved.edited : undefined;
        const map = edit?.map ?? saved.maps[version];
        if (!map) continue;
        await cache.get(rendition(edit?.revision ?? key, source, version, async () => {
          const output = join(directory, version + ".m4a");
          await renderMappedAudio(input, output, directory, map);
          return readFile(output);
        }), false);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }).catch((cause) => console.warn("Could not prepare recording alignment", { score: score.id, cause }))
    .finally(() => {
      running.delete(requestKey);
      if (attempts.size >= 4096) attempts.delete(attempts.keys().next().value!);
      attempts.set(requestKey, Date.now() + 5 * 60_000);
    });
  running.set(requestKey, task);
  queue = task;
  return task;
}

export async function editRecordingAnchor(score: Score, source: RecordingSource,
    revision: string, index: number, advance: number | null) {
  const key = fileKey(score, source);
  if (running.has(key) || running.size >= 24) throw error(409, "Recording timing is busy. Try again shortly.");
  const cache = shareCache();
  const saved = cache.recordingAnalysis<SavedAnalysis>(key);
  const automatic = saved?.maps.warp;
  if (!saved || !automatic || revision !== (saved.edited?.revision ?? key)) {
    throw error(409, "Recording timing changed. Reopen the editor and try again.");
  }
  const current = saved.edited?.map ?? automatic;
  const anchor = editableWarpAnchors(automatic, current).find((point) => point.index === index);
  if (!anchor) throw error(400, "Invalid timing point.");
  const recording = advance === null ? anchor.automatic : warpRecordingAt(current, anchor.score + advance / 1000);
  if (Math.abs(recording - anchor.automatic) > 5 || recording < anchor.min - 1e-8 || recording > anchor.max + 1e-8) {
    throw error(400, "This change would stretch the nearby audio too far. Adjust an adjacent point first.");
  }
  const map = current.map((point, position) => position === index ? { ...point, recording } : point);
  const edited = map.some((point, position) => point.recording !== automatic[position].recording);
  const next = edited ? createHash("sha256").update(JSON.stringify([key, map])).digest("hex") : key;
  const task = queue.then(async () => {
    await cache.get(rendition(next, source, "warp", async () => {
      const bytes = await source.load();
      if (!bytes) throw error(404, "Recording unavailable.");
      const directory = await mkdtemp(join(tmpdir(), "sheetplayer-warp-edit-"));
      try {
        const input = join(directory, "recording"), output = join(directory, "warp.m4a");
        await writeFile(input, bytes, { mode: 0o600 });
        await renderMappedAudio(input, output, directory, map);
        return await readFile(output);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }), false);
    if (fileKey(score, source) !== key) throw error(409, "Recording changed. Reopen the editor and try again.");
    cache.saveRecordingAnalysis(key, { ...saved, edited: edited ? { revision: next, map } : undefined });
  });
  const settled = task.catch(() => undefined).finally(() => running.delete(key));
  running.set(key, settled);
  queue = settled;
  await task;
  await settled;
  return recordingAlignment(score, source);
}

export async function serveRecordingRendition(score: Score, source: RecordingSource, request: Request, version: Processed) {
  const cache = shareCache();
  const key = fileKey(score, source);
  const saved = cache.recordingAnalysis<SavedAnalysis>(key);
  const local = await cache.locate(rendition(version === "warp" ? saved?.edited?.revision ?? key : key, source, version));
  if (!local) throw error(404, "The processed recording is unavailable.");
  cache.touchKey(source.key);
  for (const candidate of processed) if (version !== candidate) cache.touchKey(rendition(key, source, candidate).key);
  return await recordingPreview(new URL(request.url), request, local.path) ?? serveAudioFile(local.path, local.type, request, local.tag);
}
