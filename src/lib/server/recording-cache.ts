import { createHash } from "node:crypto";
import { audioRange } from "./audio-range";

export const recordingLimit = 32 * 1024 * 1024;
const budget = 128 * 1024 * 1024;
const lifetime = 15 * 60 * 1000;

type CachedRecording = { bytes: Buffer; type: string; tag: string; expires: number };
const recordings = new Map<string, CachedRecording>();
let size = 0;
let buffering = 0;

export function rememberRecording(key: string, bytes: Buffer, type: string): CachedRecording {
  const recording = { bytes, type, tag: '"' + createHash("sha256").update(bytes).digest("hex") + '"', expires: Date.now() + lifetime };
  forget(key);
  for (const oldKey of recordings.keys()) {
    if (size + bytes.length <= budget) break;
    forget(oldKey);
  }
  recordings.set(key, recording);
  size += bytes.length;
  return recording;
}

function forget(key: string) {
  size -= recordings.get(key)?.bytes.length ?? 0;
  recordings.delete(key);
}

export function cachedRecording(key: string) {
  const recording = recordings.get(key);
  if (!recording) return;
  if (recording.expires <= Date.now()) {
    forget(key);
    return;
  }
  recordings.delete(key);
  recordings.set(key, recording);
  return recording;
}

export function cacheCompleteStream(key: string, response: Response, type: string, onCached?: () => void) {
  const length = Number(response.headers.get("content-length"));
  const range = response.headers.get("content-range");
  if (!response.body || response.headers.get("content-encoding") || !Number.isSafeInteger(length) || length <= 0 ||
      length > recordingLimit || buffering + length > recordingLimit * 2 ||
      (response.status !== 200 && (response.status !== 206 || range !== `bytes 0-${length - 1}/${length}`))) {
    return response.body;
  }
  const [stream, copy] = response.body.tee();
  buffering += length;
  void (async () => {
    const reader = copy.getReader();
    const bytes = Buffer.alloc(length);
    let read = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (read + value.length > length) {
          void reader.cancel().catch(() => undefined);
          return;
        }
        bytes.set(value, read);
        read += value.length;
      }
      if (read === length) {
        rememberRecording(key, bytes, type);
        onCached?.();
      }
    } catch { /* An interrupted stream is never cached. */ }
    finally { buffering -= length; }
  })();
  return stream;
}

// Revalidate private audio on every new request so score access changes take effect.
export const recordingCacheControl = "private, no-cache";

export function serveRecording(recording: CachedRecording, request: Request) {
  const headers = new Headers({
    "content-type": recording.type,
    "cache-control": recordingCacheControl,
    "x-content-type-options": "nosniff",
    "etag": recording.tag
  });
  const ifRange = request.headers.get("if-range");
  const range = !ifRange || ifRange === recording.tag ? request.headers.get("range") : null;
  if (!range && request.headers.get("if-none-match") === recording.tag) return new Response(null, { status: 304, headers });
  const slice = audioRange(range, recording.bytes.length, headers);
  return slice
    ? new Response(new Uint8Array(recording.bytes.subarray(slice.start, slice.end + 1)), { status: slice.status, headers })
    : new Response(null, { status: 416, headers });
}
