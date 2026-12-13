import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import workerSource from "virtual:recording-timing-worker";
import { env } from "$env/dynamic/private";
import { alignmentRate, alignmentSeconds } from "../client/alignment-features";
import type { AlignmentResult } from "../client/alignment-match";
import { recordingHasVoiceName } from "../client/recording-voices";
import { voiceGroupOptions } from "../voice-groups";
import type { Score } from "../types";
import { accessStore } from "./access-instance";
import { audioOptionId } from "./catalog";
import { cachedRecording, recordingLimit } from "./recording-cache";
import { getMusicXml } from "./score-cache";

const execute = promisify(execFile);
const running = new Map<string, Promise<void>>();
const attempted = new Map<string, number>();
let queue = Promise.resolve();

async function match(path: string, xml: string, name: string, score: Score, groups: ReturnType<typeof voiceGroupOptions>) {
  const { stdout } = await execute(env.FFMPEG_BIN || "ffmpeg", [
    "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-format_whitelist",
    "wav,mp3,mov,ogg,flac", "-threads", "1", "-i", path, "-map", "0:a:0", "-ac", "2",
    "-ar", String(alignmentRate), "-t", String(alignmentSeconds), "-f", "f32le", "pipe:1"
  ], { encoding: "buffer", timeout: 25000, maxBuffer: alignmentRate * alignmentSeconds * 8 + 65536 });
  const channels = [new Float32Array(stdout.length / 8), new Float32Array(stdout.length / 8)];
  for (let i = 0; i < channels[0].length; i++) {
    channels[0][i] = stdout.readFloatLE(i * 8);
    channels[1][i] = stdout.readFloatLE(i * 8 + 4);
  }
  const worker = new Worker(workerSource, {
    eval: true,
    workerData: { xml, name, channels, groups, assignments: score.format === "midi" ? accessStore().getMidiVoices(score.id)?.assignments ?? {} : null },
    transferList: channels.map(({ buffer }) => buffer)
  });
  const timeout = setTimeout(() => void worker.terminate(), 30000);
  try {
    return await new Promise<AlignmentResult | null>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("message", resolve);
      worker.once("exit", () => reject(new Error("Recording timing worker exited without a result.")));
    });
  } finally {
    clearTimeout(timeout);
    void worker.terminate();
  }
}

export function queueRecordingTiming(
  score: Score, name: string, sourceId: string, cached: { path: string } | { key: string }
): Promise<void> {
  const groups = voiceGroupOptions(accessStore().getVoiceGroupConfig());
  if (!recordingHasVoiceName(name, groups)) return Promise.resolve();
  const recording = `/api/scores/${score.id}/audio/file-${audioOptionId(sourceId)}`;
  const existing = running.get(recording);
  if (existing) return existing;
  if (running.size >= 16 || (attempted.get(recording) ?? 0) > Date.now()) return Promise.resolve();
  const task = queue.then(async () => {
    if (accessStore().sharedTiming(score.id).some((entry) => entry.recording === recording)) return;
    let temporary: string | undefined;
    try {
      let path: string;
      if ("path" in cached) {
        path = cached.path;
        if ((await stat(path)).size > recordingLimit) return;
      } else {
        const recording = cachedRecording(cached.key);
        if (!recording) return;
        temporary = await mkdtemp(join(tmpdir(), "sheetplayer-timing-"));
        path = join(temporary, "recording");
        await writeFile(path, recording.bytes, { mode: 0o600 });
      }
      const result = await match(path, await getMusicXml(score), name, score, groups);
      if (result?.offsetMs != null && result.reliability >= 0.6 && Math.abs(result.offsetMs) <= 10250) {
        accessStore().saveSharedTiming(score.id, recording, result.offsetMs, true);
      }
    } finally {
      if (temporary) await rm(temporary, { recursive: true, force: true });
    }
  }).catch((error) => console.warn("Could not precalculate recording timing", { score: score.id, error }))
    .finally(() => {
      running.delete(recording);
      if (attempted.size >= 4096) attempted.delete(attempted.keys().next().value!);
      attempted.set(recording, Date.now() + 15 * 60 * 1000);
    });
  running.set(recording, task);
  queue = task;
  return task;
}
