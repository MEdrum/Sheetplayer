import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { unzipSync, strFromU8, strToU8, zipSync } from "fflate";
import { env } from "$env/dynamic/private";
import { shareCache, shareFile } from "./share-source";
import { validateUploadBytes } from "./upload-validation";
import type { Score } from "$lib/types";

const execFileAsync = promisify(execFile);
const expiryMs = 92 * 24 * 60 * 60 * 1000;
const inputLimit = 32 * 1024 * 1024;
const xmlLimit = 48 * 1024 * 1024;
const conversions = new Map<string, Promise<string>>();
let conversionQueue: Promise<void> = Promise.resolve();

function cacheRoot(): string {
  return join(env.DATA_DIR ?? "./data", "scores");
}

function checkedMusicXml(xml: string): string {
  if (!/<score-partwise(?:\s|>)/.test(xml.slice(0, 16384))) {
    throw new Error("The score does not contain supported partwise MusicXML.");
  }
  return xml;
}

export async function downloadSource(score: Score): Promise<Buffer> {
  if (score.localPath) {
    const source = await readFile(score.localPath);
    if (source.length > inputLimit) throw new Error("The score exceeds the 32 MiB download limit.");
    return source;
  }
  const file = scoreShareFile(score);
  const source = await file.download();
  shareCache().touch(file);
  return source;
}

async function convertScore(source: Buffer, format: "mscz" | "midi", output?: string): Promise<string> {
  const root = cacheRoot();
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "conversion-"));
  const input = join(directory, format === "midi" ? "score.mid" : "score.mscz");
  const temporary = join(directory, "score.musicxml");
  try {
    if (format === "midi") {
      const problem = validateUploadBytes("midi", source);
      if (problem) throw new Error(problem);
    } else {
      let expanded = 0;
      unzipSync(source, { filter: (entry) => {
        expanded += entry.originalSize;
        if (expanded > xmlLimit) throw new Error("The MuseScore archive exceeds the expanded size limit.");
        return false;
      } });
    }
    await writeFile(input, source, { mode: 0o600 });
    const command = env.MUSESCORE_BIN || "musescore";
    try {
      await execFileAsync(command, ["-o", temporary, input], {
        timeout: 90000,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        env: { ...process.env, QT_QPA_PLATFORM: process.env.QT_QPA_PLATFORM ?? "offscreen" }
      });
    } catch (error) {
      console.error("MuseScore conversion failed", { code: (error as NodeJS.ErrnoException).code });
      throw new Error("MuseScore conversion failed. Verify that MuseScore Studio can open this file and that MUSESCORE_BIN points to its executable.");
    }
    if ((await stat(temporary)).size > xmlLimit) throw new Error("The converted score exceeds the output size limit.");
    const xml = checkedMusicXml(await readFile(temporary, "utf8"));
    if (output) await rename(temporary, output);
    return xml;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function versionKey(score: Score): string {
  return createHash("sha256").update(JSON.stringify([
    score.shareUrl ?? env.NEXTCLOUD_SHARE_URL, score.localPath, env.MUSESCORE_BIN,
    score.path, score.modifiedAt, score.size, ...(score.driveFile ? [score.driveFile.id] : [])
  ])).digest("hex");
}

async function cachedConversion(score: Score, format: "mscz" | "midi", key: string): Promise<string> {
  const source = score.modifiedAt ? undefined : await downloadSource(score);
  const fingerprint = source ? createHash("sha256").update(source).digest("hex") : key;
  const output = join(cacheRoot(), `v2-${fingerprint}.musicxml`);
  try {
    const xml = await readFile(output, "utf8");
    const now = new Date();
    await utimes(output, now, now);
    return xml;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return convertScore(source ?? await downloadSource(score), format, output);
}

function getConversion(score: Score, format: "mscz" | "midi"): Promise<string> {
  const key = versionKey(score);
  const existing = conversions.get(key);
  if (existing) return existing;
  if (conversions.size >= 8) throw new Error("The score converter is busy. Try opening the score again shortly.");
  const result = conversionQueue.then(() => cachedConversion(score, format, key));
  conversionQueue = result.then(() => undefined, () => undefined);
  conversions.set(key, result);
  void result.then(() => conversions.delete(key), () => conversions.delete(key));
  return result;
}

export function scoreShareFile(score: Score) {
  return shareFile(score, "score", score.name, score.path, score.driveFile?.id, async (source) => {
    if (score.format === "mscz" || score.format === "midi") {
      const format = score.format;
      const task = conversionQueue.then(() => convertScore(source, format));
      conversionQueue = task.then(() => undefined, () => undefined);
      const xml = await task;
      const archive = zipSync({
        mimetype: [strToU8("application/vnd.recordare.musicxml"), { level: 0 }],
        "META-INF/container.xml": strToU8('<?xml version="1.0"?><container><rootfiles><rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>'),
        "score.musicxml": strToU8(xml)
      });
      return { bytes: Buffer.from(archive), type: "application/vnd.recordare.musicxml" };
    }
    decodeMusicXml(source, score.format === "musicxml");
    return { bytes: source, type: score.format === "musicxml" ? "application/vnd.recordare.musicxml+xml" : "application/vnd.recordare.musicxml" };
  });
}

export async function getMusicXml(score: Score, trackUsage = true): Promise<string> {
  if (!score.localPath) {
    const cached = await shareCache().get(scoreShareFile(score), trackUsage);
    const correction = score.driveFile && await readLyricCorrection(score.id, cached.sourceHash);
    return correction || decodeMusicXml(cached.bytes, cached.type.endsWith("+xml"));
  }
  if (score.format === "mscz" || score.format === "midi") return getConversion(score, score.format);
  return decodeMusicXml(await downloadSource(score), score.format === "musicxml");
}

async function readLyricCorrection(scoreId: string, sourceHash: string | null): Promise<string | undefined> {
  if (!/^[a-f0-9]{20}$/.test(scoreId) || !sourceHash || !/^[a-f0-9]{64}$/.test(sourceHash)) return;
  const path = join(env.DATA_DIR ?? "./data", "score-corrections", scoreId, sourceHash + ".mxl");
  try {
    const file = await open(path, "r");
    try {
      if ((await file.stat()).size > xmlLimit) throw new Error("The score correction exceeds the size limit.");
      return decodeMusicXml(await file.readFile(), false);
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("Could not read lyric correction", { scoreId });
    }
  }
}

function decodeMusicXml(source: Buffer, plain: boolean) {
  if (plain) return checkedMusicXml(source.toString("utf8"));
  let expanded = 0;
  const archive = unzipSync(source, {
    filter: ({ name, originalSize }) => {
      if (!/\.(musicxml|xml)$/i.test(name)) return false;
      expanded += originalSize;
      if (expanded > xmlLimit) throw new Error("The MXL archive exceeds the expanded size limit.");
      return true;
    }
  });
  const container = archive["META-INF/container.xml"];
  const rootFile = container && /full-path=["']([^"']+)["']/.exec(strFromU8(container))?.[1];
  const musicXml = rootFile ? archive[rootFile] : Object.entries(archive).find(([name]) => !name.startsWith("META-INF/"))?.[1];
  if (!musicXml) throw new Error("The MXL archive does not contain a MusicXML document.");
  return checkedMusicXml(strFromU8(musicXml));
}

export async function cleanupScoreCache(): Promise<void> {
  const root = cacheRoot();
  const files = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const cutoff = Date.now() - expiryMs;
  for (const file of files) {
    if (!/^v2-[a-f0-9]{64}\.musicxml$/.test(file)) continue;
    const path = join(root, file);
    try {
      if ((await stat(path)).mtimeMs < cutoff) await rm(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
