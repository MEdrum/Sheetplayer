import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { env } from "$env/dynamic/private";
import type { Score } from "$lib/types";
import { shareFile } from "./share-source";

const execute = promisify(execFile);
const audioMime: Record<string, string> = {
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac"
};
let encoding = Promise.resolve();

export function sharedAudioFile(score: Score, name: string, id: string) {
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  return shareFile(score, "audio", name, id, score.driveFile ? id : undefined, async (bytes) => {
    const type = audioMime[extension] ?? "application/octet-stream";
    if (extension !== "wav" && extension !== "m4a") return { bytes, type };
    const task = encoding.then(async () => {
      const directory = await mkdtemp(join(tmpdir(), "sheetplayer-audio-"));
      try {
        const input = join(directory, "input");
        const output = join(directory, extension === "wav" ? "audio.m4a" : "streamable.m4a");
        await writeFile(input, bytes, { mode: 0o600 });
        const codec = extension === "wav" ? ["-c:a", "aac", "-b:a", "128k", "-ac", "2"] : ["-c:a", "copy"];
        await execute(env.FFMPEG_BIN || "ffmpeg", [
          "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-format_whitelist", "wav,mov",
          "-threads", "1", "-i", input, "-map", "0:a:0", ...codec, "-movflags", "+faststart", output
        ], { timeout: 90000 });
        return { bytes: await readFile(output), type: "audio/mp4" };
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    encoding = task.then(() => undefined, () => undefined);
    // Keep an otherwise playable recording available when FFmpeg is unavailable or rejects the container.
    return task.catch(() => ({ bytes, type }));
  });
}

export function sharedPdfFile(score: Score) {
  const pdf = score.pdfSource;
  if (!pdf) throw new Error("PDF not found.");
  return shareFile(score, "pdf", pdf.path.split("/").at(-1) ?? pdf.path, pdf.path, pdf.driveId, async (bytes) => {
    if (bytes.subarray(0, 5).toString() !== "%PDF-") throw new Error("The score PDF is invalid.");
    return { bytes, type: "application/pdf" };
  });
}
