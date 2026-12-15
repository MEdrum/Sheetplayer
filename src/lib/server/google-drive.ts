import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { Score } from "$lib/types";
import { audioExtension, companionPdfKey, scoreFromDavEntry, sortScores } from "./catalog";

const execFileAsync = promisify(execFile);
const driveId = /^[a-zA-Z0-9_-]+$/;
const driveOrigin = "https://drive.google.com";
const listingLimit = 4 * 1024 * 1024;

export function googleDriveLink(url: URL): URL | null {
  if (url.hostname !== "drive.google.com") return null;
  const folder = /^\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)\/?$/.exec(url.pathname);
  const file = /^\/file\/d\/([\w-]+)(?:\/(?:view|edit|preview))?\/?$/.exec(url.pathname);
  const resourceKey = url.searchParams.get("resourcekey");
  if (url.origin !== driveOrigin || url.username || url.password || (!folder && !file) ||
      (resourceKey !== null && !driveId.test(resourceKey))) {
    throw new Error("Enter a valid Google Drive folder or file share URL.");
  }
  const link = new URL(folder ? `/drive/folders/${folder[1]}` : `/file/d/${file![1]}/view`, driveOrigin);
  if (resourceKey) link.searchParams.set("resourcekey", resourceKey);
  return link;
}

async function runGdown(binary: string, args: string[], url: URL, timeout: number, maxBuffer: number): Promise<Buffer> {
  try {
    const { stdout } = await execFileAsync(binary, ["--quiet", "--no-cookies", ...args, url.href], {
      encoding: "buffer", timeout, maxBuffer, killSignal: "SIGKILL"
    });
    return stdout;
  } catch (cause) {
    const { code, killed } = cause as NodeJS.ErrnoException & { killed?: boolean };
    if (code === "ENOENT") throw new Error("Install gdown or set GDOWN_BIN to its executable.");
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("The Google Drive response exceeds the size limit.");
    if (killed) throw new Error("The Google Drive request timed out.");
    throw new Error("gdown could not read the public Google Drive share.");
  }
}

export function fetchDriveFile(id: string, binary: string, timeout: number, maxBuffer: number): Promise<Buffer> {
  if (!driveId.test(id)) throw new Error("Invalid Google Drive file ID.");
  return runGdown(binary, ["--output", "-"], new URL(`/uc?id=${id}`, driveOrigin), timeout, maxBuffer);
}

function listedFileId(value: unknown): string | null {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (!url || url.origin !== driveOrigin || url.pathname !== "/uc") return null;
  const id = url.searchParams.get("id");
  return id && driveId.test(id) ? id : null;
}

export async function fetchDriveCatalog(link: URL, binary: string, timeout: number, sourceId: string): Promise<Score[]> {
  const output = await runGdown(binary, ["--json"], link, timeout, listingLimit);
  const entries: unknown = JSON.parse(output.toString("utf8"));
  if (!Array.isArray(entries)) throw new Error("gdown returned an invalid Google Drive listing.");

  const scores = new Map<string, Score>();
  const recordings: { path: string; id: string }[] = [];
  const pdfs = new Map<string, { path: string; driveId: string }>();
  for (const entry of entries) {
    const id = listedFileId(entry?.url);
    if (!id || typeof entry.path !== "string") continue;
    const path = entry.path.replace(/[\\\u0000-\u001f\u007f]/g, "_");
    if (/\.pdf$/i.test(path)) pdfs.set(companionPdfKey(path), { path, driveId: id });
    if (audioExtension.test(path)) recordings.push({ path, id });
    const score = scoreFromDavEntry(path, null, null, sourceId);
    if (!score) continue;
    score.id = createHash("sha256").update(`${sourceId}\0${id}`).digest("hex").slice(0, 20);
    score.driveFile = { id };
    scores.set(id, score);
  }
  return sortScores([...scores.values()].map((score) => {
    const directory = score.path.slice(0, score.path.lastIndexOf("/") + 1);
    const pdfSource = pdfs.get(companionPdfKey(score.path));
    return {
      ...score,
      ...(pdfSource ? { pdfSource } : {}),
      audioOptions: recordings.filter(({ path }) => path.startsWith(directory)).map(({ path, id }) => ({
        name: path.slice(directory.length), url: id
      }))
    };
  }));
}
