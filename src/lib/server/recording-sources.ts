import { error } from "@sveltejs/kit";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { env } from "$env/dynamic/private";
import type { Score } from "../types";
import { accessStore } from "./access-instance";
import { audioOptionId } from "./catalog";
import type { RecordingSource } from "./recording-warp";
import { sharedAudioFile } from "./share-media";
import { shareCache } from "./share-source";

export function recordingSources(score: Score, profile: string) {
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

export function recordingSourceWithReference(source: RecordingSource, sources: Map<string, RecordingSource>, url: string | null) {
  if (!url) return source;
  const reference = sources.get(url);
  if (!reference || reference.key === source.key) throw error(404, "Alignment reference not found.");
  return { ...source, reference, referenceUrl: url };
}
