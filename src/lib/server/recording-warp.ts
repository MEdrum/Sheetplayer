import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
    const filters = map.slice(1).map((right, index) => {
      const left = map[index], duration = right.score - left.score;
      const rate = (right.recording - left.recording) / duration;
      return `[0:a]atrim=start=${left.recording.toFixed(3)}:end=${right.recording.toFixed(3)},asetpts=PTS-STARTPTS,atempo=${rate},` +
        `apad,atrim=duration=${duration.toFixed(3)},afade=t=in:d=0.005,afade=t=out:st=${(duration - .005).toFixed(3)}:d=0.005[s${index}]`;
    });
    const segments = filters.length;
    filters.push(Array.from({ length: segments }, (_, index) => `[s${index}]`).join("") + `concat=n=${segments}:v=0:a=1[out]`);
    await execute(binary(), [
      "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-format_whitelist", allowedFormats, "-threads", "1",
      "-i", input, "-filter_complex_threads", "1", "-filter_complex", filters.join(";"), "-map", "[out]",
      "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output
    ], { timeout: 90000 });
    return { bytes: await readFile(output), type: "audio/mp4" };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

type Original = { key: string; name: string; load: () => Promise<Buffer> };

export async function warpedRecording(score: Score, original: Original, request: Request, url: URL) {
  const cache = shareCache();
  const preparing = request.method === "POST";
  if (preparing && request.headers.get("origin") !== url.origin) throw error(403, "Invalid request origin.");
  // Resolve the original fingerprint before assigning the variant key on a cache miss.
  const source = preparing && !cache.fingerprint(original.key) ? await original.load() : undefined;
  const scoreHash = score.localPath ? score.id : cache.fingerprint(scoreShareFile(score).key);
  const key = createHash("sha256").update(JSON.stringify([
    "time-warp-v1", score.id, score.modifiedAt, scoreHash, original.key, cache.fingerprint(original.key)
  ])).digest("hex");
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
  const local = await cache.locate(file);
  if (!local) throw error(404, "The time-warped audio is no longer cached. Prepare it again in Score audio.");
  return serveAudioFile(local.path, local.type, request, local.tag);
}
