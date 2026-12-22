import { recordingVoiceSet } from "$lib/score-timing";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { chmod, mkdir, mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { env } from "$env/dynamic/private";
import { error, json } from "@sveltejs/kit";
import { recordingCacheControl } from "$lib/server/recording-cache";
import { recordingPreview } from "$lib/server/recording-preview";
import { queueRecordingAlignment, serveRecordingRendition } from "$lib/server/recording-warp";
import { recordingSources, recordingSourceWithReference } from "$lib/server/recording-sources";
import { audioRange } from "$lib/server/audio-range";
import { accessStore } from "$lib/server/access-instance";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import { settingsStore } from "$lib/server/settings-instance";
import type { RequestHandler } from "./$types";

const uploadLimit = 256 * 1024 * 1024;
const execute = promisify(execFile);
const directory = () => join(env.DATA_DIR ?? "./data", "recordings");
const audioPath = (id: string) => join(directory(), id);
const mimeTypes: Record<string, string> = {
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac"
};

async function requireScore(sessionId: string, scoreId: string) {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  if (!accessibleScore(sessionId, scoreId)) throw error(404, "Score not found.");
  return settingsStore().profile(sessionId);
}

function audioMatches(extension: string, bytes: Buffer) {
  if (bytes.length < 12) return false;
  const start = bytes.toString("ascii", 0, 4);
  switch (extension) {
    case "mp3": return start.startsWith("ID3") || (bytes[0] === 255 && (bytes[1] & 224) === 224);
    case "wav": return start === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE";
    case "ogg": return start === "OggS";
    case "opus": {
      const packet = 27 + (bytes[26] ?? 0);
      return start === "OggS" && bytes.toString("ascii", packet, packet + 8) === "OpusHead";
    }
    case "m4a": return bytes.toString("ascii", 4, 8) === "ftyp";
    case "flac": return start === "fLaC";
    default: return false;
  }
}

export const PUT: RequestHandler = async ({ locals, params, url, request }) => {
  const profile = await requireScore(locals.sessionId, params.id);
  const name = url.searchParams.get("name") ?? "";
  const shared = url.searchParams.get("shared") === "true";
  const part = Number(url.searchParams.get("part") ?? NaN);
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  if (name.length > 180 || !Object.hasOwn(mimeTypes, extension) || !request.body ||
      !Number.isInteger(part) || part < 0 || part > 255) throw error(400, "Choose an MP3, WAV, Ogg, Opus, M4A, or FLAC audio file.");
  const id = randomUUID();
  await mkdir(directory(), { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(directory(), ".upload-"));
  const reader = request.body.getReader();
  const input = join(temporary, "recording"), encoded = join(temporary, "recording.m4a");
  let previous: string | undefined;
  try {
    await pipeline(Readable.from((async function* () {
      let length = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > uploadLimit) throw error(413, "Audio uploads are limited to 256 MiB.");
        yield value;
      }
    })()), createWriteStream(input, { flags: "wx", mode: 0o600 }), { signal: request.signal });
    const headerFile = await open(input, "r");
    try {
      const { buffer, bytesRead } = await headerFile.read(Buffer.alloc(300), 0, 300, 0);
      if (!audioMatches(extension, buffer.subarray(0, bytesRead))) {
        throw error(400, "The file contents do not match the selected audio format.");
      }
    } finally { await headerFile.close(); }
    try {
      await execute(env.FFMPEG_BIN || "ffmpeg", ["-v", "error", "-nostdin", "-threads", "1",
        "-protocol_whitelist", "file,pipe", "-format_whitelist", "wav,mp3,mov,ogg,flac",
        "-i", input, "-map", "0:a:0", "-ac", "2", "-threads", "1", "-c:a", "aac",
        "-b:a", "128k", "-movflags", "+faststart", encoded], { signal: request.signal, timeout: 15 * 60_000 });
    } catch {
      request.signal.throwIfAborted();
      throw error(422, "The server could not convert this audio recording.");
    }
    await chmod(encoded, 0o600);
    await rename(encoded, audioPath(id));
    if (!accessibleScore(locals.sessionId, params.id)) throw error(404, "Score not found.");
    previous = accessStore().savePersonalAudio(profile, params.id, part, { id, name, mime: "audio/mp4", shared }, url.searchParams.get("append") === "true");
  } catch (cause) {
    await rm(audioPath(id), { force: true });
    throw cause;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    await rm(temporary, { recursive: true, force: true });
  }
  if (previous) await rm(audioPath(previous), { force: true }).catch(console.error);
  const score = accessibleScore(locals.sessionId, params.id);
  if (score) void queueRecordingAlignment(score, { key: id, name, load: () => readFile(audioPath(id)) });
  return json({ id, name, part, shared, owned: true }, { headers: { "cache-control": "private, no-store" } });
};

const handleAudio: RequestHandler = async ({ locals, params, url, request, setHeaders }) => {
  const profile = await requireScore(locals.sessionId, params.id);
  const recordings = accessStore().accessibleAudio(profile, params.id);
  const id = url.searchParams.get("audio");
  if (id === null) {
    setHeaders({ "cache-control": "private, no-store" });
    return json(recordings.map(({ part, id, name, shared, owned }) => ({ part, id, name, shared: Boolean(shared), owned: Boolean(owned) })));
  }
  const recording = recordings.find((item) => item.id === id);
  if (!recording) throw error(404, "Recording not found.");
  const path = audioPath(recording.id);
  const { size } = await stat(path).catch(() => { throw error(404, "Recording not found."); });
  const version = url.searchParams.get("processed");
  if (version === "speed" || version === "warp" || url.searchParams.get("warp") === "1") {
    const score = accessibleScore(locals.sessionId, params.id);
    if (!score) throw error(404, "Score not found.");
    const take = { key: recording.id, name: recording.name,
      voices: recordingVoiceSet(url.searchParams.get("voices")?.split(",").filter(Boolean).map(Number)), load: () => readFile(path) };
    const reference = url.searchParams.get("reference");
    const selected = reference ? recordingSourceWithReference(take, recordingSources(score, profile), reference) : take;
    return serveRecordingRendition(score, selected, request, version === "speed" ? "speed" : "warp");
  }
  const preview = await recordingPreview(url, request, path);
  if (preview) return preview;
  const tag = '"' + recording.id + '"';
  const headers = new Headers({
    "content-type": recording.mime, "cache-control": recordingCacheControl,
    "x-content-type-options": "nosniff", "etag": tag
  });
  const ifRange = request.headers.get("if-range");
  const requested = !ifRange || ifRange === tag ? request.headers.get("range") : null;
  if (!requested && request.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers });
  const range = audioRange(requested, size, headers);
  if (!range) return new Response(null, { status: 416, headers });
  const { start, end, status } = range;
  const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>;
  return new Response(body, { status, headers });
};

export const GET = handleAudio;

export const DELETE: RequestHandler = async ({ locals, params, url }) => {
  const profile = await requireScore(locals.sessionId, params.id);
  const id = url.searchParams.get("audio");
  if (!id || !accessStore().removePersonalAudio(profile, params.id, id)) throw error(404, "Recording not found.");
  await rm(audioPath(id), { force: true }).catch(console.error);
  return new Response(null, { status: 204 });
};
