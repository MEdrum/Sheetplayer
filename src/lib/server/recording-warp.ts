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
import { alignmentRate } from "../client/alignment-features";
import { warpScoreSeconds, warpSearchSeconds, type WarpComparison, type WarpPoint } from "../client/alignment-warp";
import type { AlignmentResult } from "../client/alignment-match";
import type { RecordingAlignment, RecordingVersion } from "../score-timing";
import type { Score } from "../types";
import { voiceGroupOptions } from "../voice-groups";
import { accessStore } from "./access-instance";
import { serveAudioFile } from "./audio-range";
import { getMusicXml, scoreShareFile } from "./score-cache";
import { shareCache } from "./share-source";
import type { ShareFile } from "./share-file-cache";

const execute = promisify(execFile);
const running = new Map<string, Promise<void>>();
const attempts = new Map<string, number>();
let queue = Promise.resolve();
const algorithm = 1; // Bump when offset, speed, or warp analysis changes.
const allowedFormats = "wav,mp3,mov,ogg,flac";
const binary = () => env.FFMPEG_BIN || "ffmpeg";
const renderRate = 48000;
const pcmFormat = ["-f", "f32le", "-ar", String(renderRate), "-ac", "2"];
const ffmpeg = ["-v", "error", "-nostdin", "-threads", "1", "-filter_threads", "1"];

async function fit(path: string, xml: string, score: Score, name: string) {
  const maxSeconds = warpScoreSeconds + warpSearchSeconds;
  const { stdout } = await execute(binary(), [
    "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-format_whitelist", allowedFormats,
    "-threads", "1", "-i", path, "-map", "0:a:0", "-ac", "2", "-ar", String(alignmentRate),
    "-t", String(maxSeconds), "-f", "f32le", "pipe:1"
  ], { encoding: "buffer", timeout: 25000, maxBuffer: maxSeconds * alignmentRate * 8 + 65536 });
  const channels = [new Float32Array(stdout.length / 8), new Float32Array(stdout.length / 8)];
  for (let i = 0; i < channels[0].length; i++) {
    channels[0][i] = stdout.readFloatLE(i * 8);
    channels[1][i] = stdout.readFloatLE(i * 8 + 4);
  }
  const worker = new Worker(workerSource, {
    eval: true,
    workerData: {
      xml, name, channels, groups: voiceGroupOptions(accessStore().getVoiceGroupConfig()),
      assignments: score.format === "midi" ? accessStore().getMidiVoices(score.id)?.assignments ?? {} : null
    },
    transferList: channels.map(({ buffer }) => buffer)
  });
  const timer = setTimeout(() => void worker.terminate(), 45000);
  try {
    return await new Promise<{ timing: AlignmentResult | null; gain: number; comparison: WarpComparison | null }>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("message", resolve);
      worker.once("exit", () => reject(new Error("Time-warp analysis did not finish.")));
    });
  } finally {
    clearTimeout(timer);
    void worker.terminate();
  }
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
    ], { timeout: 30000 });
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
  ], { timeout: 30000 });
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
  ], { timeout: 30000 });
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
type SavedAnalysis = Pick<RecordingAlignment, "offsetMs" | "gain" | "fits"> & {
  maps: Record<Processed, WarpPoint[] | null>;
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
    warp: Boolean(saved.maps.warp && cache.has(rendition(key, source, "warp")))
  };
  return { offsetMs: saved.offsetMs, gain: saved.gain, fits: saved.fits, available,
    revision: key, preparing: running.has(key),
    preferred: available.warp ? "warp" : available.speed ? "speed" : "original" };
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
    if (saved && processed.every((version) => !saved!.maps[version] || cache.has(rendition(key, source, version)))) return;
    const directory = await mkdtemp(join(tmpdir(), "sheetplayer-align-"));
    try {
      const input = join(directory, "recording");
      await writeFile(input, bytes, { mode: 0o600 });
      if (!saved) {
        const { timing, comparison, gain } = await fit(input, xml, score, source.name);
        saved = {
          offsetMs: timing?.offsetMs !== null && timing?.offsetMs !== undefined && Math.abs(timing.offsetMs) <= 10250
            ? timing.offsetMs : null,
          gain,
          fits: { original: comparison?.originalFit ?? null, speed: comparison?.speedFit ?? null, warp: comparison?.warpFit ?? null },
          maps: { speed: comparison?.speed ?? null, warp: comparison?.warp ?? null }
        };
        cache.saveRecordingAnalysis(key, saved);
      }
      for (const version of processed) {
        const map = saved.maps[version];
        if (!map) continue;
        await cache.get(rendition(key, source, version, async () => {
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

export async function serveRecordingRendition(score: Score, source: RecordingSource, request: Request, version: Processed) {
  const cache = shareCache();
  const key = fileKey(score, source);
  const local = await cache.locate(rendition(key, source, version));
  if (!local) throw error(404, "The processed recording is unavailable.");
  cache.touchKey(source.key);
  for (const candidate of processed) if (version !== candidate) cache.touchKey(rendition(key, source, candidate).key);
  return serveAudioFile(local.path, local.type, request, local.tag);
}
