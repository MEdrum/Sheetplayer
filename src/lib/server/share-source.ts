import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { env } from "$env/dynamic/private";
import type { Score } from "$lib/types";
import { davFileUrl } from "./catalog";
import { fetchDriveFile } from "./google-drive";
import { ShareFileCache, type ShareFile } from "./share-file-cache";

let cache: ShareFileCache | undefined;
export const shareCacheRoot = () => join(env.DATA_DIR ?? "./data", "share-cache");
export const shareCache = () => cache ??= new ShareFileCache(shareCacheRoot());

export function shareFile(
  score: Score, kind: ShareFile["kind"], name: string, path: string, driveId: string | undefined, prepare: ShareFile["prepare"]
): ShareFile {
  const share = score.shareUrl ?? env.NEXTCLOUD_SHARE_URL;
  const source = driveId ?? (share ? davFileUrl(share, path).href : null);
  if (!source) throw new Error("The score share is not configured.");
  const meta = score.shareFiles?.[driveId ?? path];
  const checkedDate = (date: string | null | undefined) => date ? Date.parse(date) || null : null;
  const modified = checkedDate(meta?.modified ?? (kind === "score" ? score.modifiedAt : null));
  const created = checkedDate(meta?.created);
  const size = meta?.size ?? (kind === "score" ? score.size : null);
  const sourceLimit = (kind === "audio" ? 128 : 32) * 1024 * 1024;
  const key = createHash("sha256").update(JSON.stringify([kind, driveId ? "drive" : "nextcloud", source])).digest("hex");
  const legacy = driveId && /^[a-zA-Z0-9_-]+$/.test(driveId)
    ? join(env.DATA_DIR ?? "./data", "google-drive", "file-" + driveId) : undefined;
  return {
    key, name, kind, modified, created,
    version: modified === null && !meta?.etag ? null : JSON.stringify([modified, size, meta?.etag]),
    async download() {
      if ((size ?? 0) > sourceLimit) throw new Error(`The share file exceeds the ${sourceLimit / 1024 ** 2} MiB download limit.`);
      if (driveId) {
        return fetchDriveFile(driveId, env.GDOWN_BIN || "gdown", Number(env.GOOGLE_DRIVE_TIMEOUT_MS || 60000), sourceLimit)
          .catch(async (error) => {
            if (!legacy) throw error;
            return readFile(legacy).catch(() => { throw error; });
          });
      }
      const response = await fetch(source, { signal: AbortSignal.timeout(Number(env.NEXTCLOUD_TIMEOUT_MS || 15000)) });
      if (!response.ok || !response.body) throw new Error(`The share download returned HTTP ${response.status}.`);
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return Buffer.concat(chunks, length);
          length += value.length;
          if (length > sourceLimit) throw new Error(`The share file exceeds the ${sourceLimit / 1024 ** 2} MiB download limit.`);
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    },
    prepare,
    discardLegacy: legacy ? () => rm(legacy, { force: true }).catch(() => undefined) : undefined
  };
}
