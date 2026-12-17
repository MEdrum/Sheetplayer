import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { error, json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import workerSource from "virtual:recording-timing-worker";
import { alignmentRate } from "../client/alignment-features";
import { warpScoreSeconds, warpSearchSeconds, type WarpPoint } from "../client/alignment-warp";
import type { Score } from "../types";
import { voiceGroupOptions } from "../voice-groups";
import { accessStore } from "./access-instance";
import { serveAudioFile } from "./audio-range";
import { getMusicXml, scoreShareFile } from "./score-cache";
import { shareCache } from "./share-source";
import type { ShareFile } from "./share-file-cache";

const execute = promisify(execFile);
const running = new Map<string, Promise<void>>();
const allowedFormats = "wav,mp3,mov,ogg,flac";
const binary = () => env.FFMPEG_BIN || "ffmpeg";
const renderRate = 48000;
const pcmFormat = ["-f", "f32le", "-ar", String(renderRate), "-ac", "2"];
const ffmpeg = ["-v", "error", "-nostdin", "-threads", "1", "-filter_threads", "1"];

async function fit(path: string, xml: string, score: Score, name: string) {
  const maxSeconds = warpScoreSeconds + warpSearchSeconds;
  const { stdout } = await execute(binary(), [
    "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-format_whitelist", allowedFormats,
    "-threads", "1", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", String(alignmentRate),
    "-t", String(maxSeconds), "-f", "f32le", "pipe:1"
  ], { encoding: "buffer", timeout: 25000, maxBuffer: maxSeconds * alignmentRate * 4 + 65536 });
  const samples = new Float32Array(stdout.length / 4);
  for (let i = 0; i < samples.length; i++) samples[i] = stdout.readFloatLE(i * 4);
  const worker = new Worker(workerSource, {
    eval: true,
    workerData: {
      xml, name, channels: [samples], warp: true, groups: voiceGroupOptions(accessStore().getVoiceGroupConfig()),
      assignments: score.format === "midi" ? accessStore().getMidiVoices(score.id)?.assignments ?? {} : null
    },
    transferList: [samples.buffer]
  });
  const timer = setTimeout(() => void worker.terminate(), 45000);
  try {
    return await new Promise<WarpPoint[] | { tooLong: true } | null>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("message", resolve);
      worker.once("exit", () => reject(new Error("Time-warp analysis did not finish.")));
    });
  } finally {
    clearTimeout(timer);
    void worker.terminate();
  }
}

async function render(bytes: Buffer, score: Score, name: string) {
  const directory = await mkdtemp(join(tmpdir(), "sheetplayer-warp-"));
  try {
    const input = join(directory, "recording"), output = join(directory, "warp.m4a");
    await writeFile(input, bytes, { mode: 0o600 });
    const map = await fit(input, await getMusicXml(score, false), score, name);
    if (map && "tooLong" in map) throw error(422, "Time warp currently supports scores up to 4 minutes 20 seconds.");
    if (!map) throw error(422, "Time warp did not find a reliable improvement over a fixed offset.");
    await renderMappedAudio(input, output, directory, map);
    return { bytes: await readFile(output), type: "audio/mp4" };
  } finally {
    await rm(directory, { recursive: true, force: true });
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

type Original = { key: string; name: string; load: () => Promise<Buffer> };

export async function warpedRecording(score: Score, original: Original, request: Request, url: URL) {
  const cache = shareCache();
  const preparing = request.method === "POST";
  if (preparing && request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  // Resolve the original fingerprint before assigning the variant key on a cache miss.
  const source = preparing && !cache.fingerprint(original.key) ? await original.load() : undefined;
  const scoreHash = score.localPath ? score.id : cache.fingerprint(scoreShareFile(score).key);
  const keyFor = (version: number) => createHash("sha256").update(JSON.stringify([
    "time-warp-v" + version, score.id, score.modifiedAt, scoreHash, original.key, cache.fingerprint(original.key)
  ])).digest("hex");
  const requested = url.searchParams.get("warpRender");
  const version = preparing ? 3 : requested === "3" ? 3 : requested === "2" ? 2 : 1;
  const key = keyFor(version);
  const file: ShareFile = {
    key, name: original.name + " (time warped)", kind: "audio", modified: null, version: null,
    download: () => source ? Promise.resolve(source) : original.load(),
    prepare: (bytes) => render(bytes, score, original.name)
  };
  if (preparing) {
    if (!cache.has(file)) {
      let job = running.get(key);
      if (!job) {
        if (running.size >= 2) throw error(429, "Time warp is busy. Try again shortly.");
        job = cache.get(file).then(() => undefined).finally(() => running.delete(key));
        running.set(key, job);
      }
      await job.catch((cause) => {
        if (cause && typeof cause === "object" && "status" in cause) throw cause;
        throw error(502, "Could not prepare time-warped audio.");
      });
    }
    if (!cache.has(file)) throw error(507, "There is no cache space for the time-warped recording.");
    return json({ ready: true });
  }
  const local = await cache.locate(file) ?? (version === 1
    ? await cache.locate({ ...file, key: keyFor(3) }) ?? await cache.locate({ ...file, key: keyFor(2) })
    : undefined);
  if (!local) throw error(404, "The time-warped audio is no longer cached. Prepare it again in Score audio.");
  return serveAudioFile(local.path, local.type, request, local.tag);
}
