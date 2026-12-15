import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchDriveCatalog, fetchDriveFile } from "./google-drive";
import type { Score } from "$lib/types";

export const dailyDriveRefresh = 24 * 60 * 60 * 1000;
const fileLimit = 32 * 1024 * 1024;

type Listing = { checkedAt: number; scores: Score[] | null; stale: boolean };

async function exists(path: string) {
  try {
    return await stat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export class DriveCache {
  private listings = new Map<string, Promise<Listing>>();
  private downloads = new Map<string, Promise<string>>();
  private warmed = new Map<string, number>();
  private queue = Promise.resolve();
  private analysisQueue = Promise.resolve();

  constructor(
    private directory: string,
    private binary: string,
    private timeout: number,
    private interval = dailyDriveRefresh,
    private onCached?: (score: Score, option: { name: string; url: string }, path: string) => Promise<void>
  ) {}

  async catalog(link: URL, sourceId: string): Promise<Listing> {
    const key = createHash("sha256").update(sourceId + "\0" + link.href).digest("hex");
    const path = join(this.directory, "catalog-" + key + ".json");
    let listing: Listing | undefined;
    if (await exists(path)) listing = JSON.parse(await readFile(path, "utf8"));
    if (!listing || Date.now() - listing.checkedAt >= this.interval) {
      let pending = this.listings.get(key);
      if (!pending) {
        pending = this.refreshListing(link, sourceId, path, listing).then((updated) => {
          this.warmFiles(key, sourceId, updated);
          return updated;
        }).finally(() => this.listings.delete(key));
        this.listings.set(key, pending);
      }
      if (!listing?.scores) return pending;
      void pending.catch((error) => console.error("Could not save the Google Drive listing", { sourceId, error }));
      return listing;
    }
    this.warmFiles(key, sourceId, listing);
    return listing;
  }

  private async refreshListing(link: URL, sourceId: string, path: string, previous?: Listing) {
    const checkedAt = Date.now();
    let listing: Listing;
    try {
      listing = { checkedAt, scores: await fetchDriveCatalog(link, this.binary, this.timeout, sourceId), stale: false };
    } catch (error) {
      console.error("Google Drive listing failed", { sourceId, error });
      listing = { checkedAt, scores: previous?.scores ?? null, stale: true };
    }
    await this.write(path, JSON.stringify(listing));
    return listing;
  }

  private warmFiles(key: string, sourceId: string, listing: Listing) {
    if (!listing.stale && listing.scores && this.warmed.get(key) !== listing.checkedAt) {
      this.warmed.set(key, listing.checkedAt);
      const scores = listing.scores;
      const ids = new Set([
        ...scores.flatMap((score) => score.driveFile ? [score.driveFile.id] : []),
        ...scores.flatMap((score) => score.pdfSource?.driveId ? [score.pdfSource.driveId] : []),
        ...scores.flatMap((score) => (score.audioOptions ?? []).map(({ url }) => url))
      ]);
      this.queue = this.queue.then(async () => {
        for (const id of ids) {
          try {
            await this.file(id, true);
          } catch (error) {
            console.error("Google Drive file cache could not be filled", { sourceId, error });
          }
        }
      });
      if (this.onCached) {
        this.analysisQueue = Promise.all([this.queue, this.analysisQueue]).then(async () => {
          for (const score of scores) {
            for (const option of score.audioOptions ?? []) {
              const path = join(this.directory, "file-" + option.url);
              if (await exists(path)) await this.onCached?.(score, option, path);
            }
          }
        }).catch((error) => console.error("Could not analyze cached Google Drive recordings", { sourceId, error }));
      }
    }
  }

  async file(id: string, refresh = false): Promise<string> {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid Google Drive file ID.");
    const path = join(this.directory, "file-" + id);
    const current = await exists(path);
    if (current && (!refresh || Date.now() - current.mtimeMs < this.interval * 0.9)) return path;
    const pending = this.downloads.get(id);
    if (pending) return pending;
    const attempt = this.download(id, path).finally(() => this.downloads.delete(id));
    this.downloads.set(id, attempt);
    return attempt;
  }

  private async download(id: string, path: string): Promise<string> {
    const previousAttempt = await exists(path + ".attempt");
    if (previousAttempt && Date.now() - previousAttempt.mtimeMs < this.interval * 0.9) {
      if (await exists(path)) return path;
      throw new Error("Google Drive has no local copy yet. The server will retry on its next refresh.");
    }
    await this.write(path + ".attempt", "");
    try {
      const bytes = await fetchDriveFile(id, this.binary, this.timeout, fileLimit);
      if (!bytes.length) throw new Error("Google Drive returned an empty file.");
      await this.write(path, bytes);
    } catch (error) {
      if (!(await exists(path))) throw error;
      console.error("Keeping the local Google Drive copy after a refresh failed", error);
    }
    return path;
  }

  private async write(path: string, data: string | Buffer) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = path + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, data, { mode: 0o600, flag: "wx" });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
