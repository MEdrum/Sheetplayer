import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { env } from "$env/dynamic/private";
import { recordingCacheControl } from "./recording-cache";

const execute = promisify(execFile);
let active = 0;

export function recordingPreviewWindow(url: URL) {
  const range = /^(\d+),(\d+)$/.exec(url.searchParams.get("preview") ?? "");
  if (!range) return;
  const start = Number(range[1]);
  const duration = Number(range[2]);
  if (!Number.isSafeInteger(start) || duration < 1 || duration > 45) return;
  return { start, duration };
}

/** Slice an authorized local recording. Returning undefined lets the caller serve the original. */
export async function recordingPreview(url: URL, request: Request, source: string | Buffer) {
  const window = recordingPreviewWindow(url);
  if (!window || active >= 4) return;
  const { start, duration } = window;
  const opus = url.searchParams.get("codec") === "opus";
  active++;
  let temporary: string | undefined;
  try {
    let path: string;
    if (typeof source === "string") path = source;
    else {
      temporary = await mkdtemp(join(tmpdir(), "sheetplayer-preview-"));
      path = join(temporary, "recording");
      await writeFile(path, source, { mode: 0o600 });
    }
    const { stdout } = await execute(env.FFMPEG_BIN || "ffmpeg", [
      "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-format_whitelist", "wav,mp3,mov,ogg,flac",
      "-threads", "1", "-ss", String(start), "-i", path, "-map", "0:a:0", "-t", String(duration),
      "-ac", "2", "-ar", "16000", "-threads", "1",
      ...(opus ? ["-c:a", "libopus", "-b:a", "32k", "-f", "ogg"] : ["-f", "flac"]), "pipe:1"
    ], { encoding: "buffer", timeout: 5000, signal: request.signal, maxBuffer: 3 * 1024 * 1024 });
    return new Response(new Uint8Array(stdout), { headers: {
      "content-type": opus ? "audio/ogg" : "audio/flac",
      "cache-control": recordingCacheControl, "x-sheetplayer-preview-start": String(start)
    } });
  } catch {
    request.signal.throwIfAborted();
  } finally {
    active--;
    if (temporary) await rm(temporary, { recursive: true, force: true });
  }
}
