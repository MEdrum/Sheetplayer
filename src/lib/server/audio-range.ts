import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { error } from "@sveltejs/kit";

export function audioRange(range: string | null, size: number, headers: Headers) {
  headers.set("accept-ranges", "bytes");
  let start = 0;
  let end = size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) throw error(400, "Invalid audio byte range.");
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
    if (start > end) {
      headers.set("content-range", `bytes */${size}`);
      return null;
    }
    headers.set("content-range", `bytes ${start}-${end}/${size}`);
  }
  headers.set("content-length", String(end - start + 1));
  return { start, end, status: range ? 206 : 200 };
}

export async function serveAudioFile(path: string, type: string, request: Request) {
  const file = await open(path, "r");
  try {
    const { size, mtimeMs } = await file.stat();
    const tag = `"${size}-${mtimeMs}"`;
    const headers = new Headers({
      "content-type": type, "cache-control": "private, no-cache",
      "x-content-type-options": "nosniff", "etag": tag
    });
    const ifRange = request.headers.get("if-range");
    const range = !ifRange || ifRange === tag ? request.headers.get("range") : null;
    if (!range && request.headers.get("if-none-match") === tag) {
      await file.close();
      return new Response(null, { status: 304, headers });
    }
    const slice = audioRange(range, size, headers);
    if (!slice) {
      await file.close();
      return new Response(null, { status: 416, headers });
    }
    const body = Readable.toWeb(file.createReadStream({ start: slice.start, end: slice.end })) as ReadableStream<Uint8Array>;
    return new Response(body, { status: slice.status, headers });
  } catch (error) {
    await file.close();
    throw error;
  }
}
