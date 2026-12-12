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
