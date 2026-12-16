import { audioRange } from "./audio-range";

// Revalidate private audio on every new request so score access changes take effect.
export const recordingCacheControl = "private, no-cache";

/** Serve bytes from a fresh cache miss, including a file immediately evicted by the size limit. */
export function serveRecording(recording: { bytes: Buffer; type: string; tag: string }, request: Request) {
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
