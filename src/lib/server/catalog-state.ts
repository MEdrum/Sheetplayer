import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { env } from "$env/dynamic/private";
import { catalogSources, fetchCatalog, type CatalogSource } from "./catalog";
import { cleanupScoreCache, scoreShareFile } from "./score-cache";
import { accessStore } from "./access-instance";
import { fetchDriveCatalog, googleDriveLink } from "./google-drive";
import { sharedAudioFile, sharedPdfFile } from "./share-media";
import { shareCache, shareCacheRoot } from "./share-source";
import { queueRecordingAlignment } from "./recording-warp";
import type { ShareFile } from "./share-file-cache";
import type { Score } from "$lib/types";

const day = 24 * 60 * 60 * 1000;
type Listing = { checked: number; scores: Score[] | null; stale: boolean };
let snapshot: { scores: Score[]; error: string | null; refreshedAt: number | null } = {
  scores: [], error: null, refreshedAt: null
};
let refreshing: Promise<void> | null = null;
let pendingRefresh = false;
let warming = Promise.resolve();
let analyzing = Promise.resolve();
let lastManual = 0;
let initialized = false;

async function listShare(source: CatalogSource, force: boolean) {
  const identity = createHash("sha256").update(JSON.stringify([source.id, source.url, source.mapping])).digest("hex");
  const directory = shareCacheRoot();
  const path = join(directory, "listing-" + identity + ".json");
  const previous = await readFile(path, "utf8").then((value) => JSON.parse(value) as Listing).catch(() => undefined);
  if (!force && previous && Date.now() - previous.checked < day) return { ...previous, updated: false };
  let listing: Listing;
  let link: URL | null = null;
  try {
    link = googleDriveLink(new URL(source.url));
    const scores = link
      ? await fetchDriveCatalog(link, env.GDOWN_BIN || "gdown", Number(env.GOOGLE_DRIVE_TIMEOUT_MS || 60000), source.id)
      : await fetchCatalog(source.url, Number(env.NEXTCLOUD_TIMEOUT_MS || 15000), source.mapping, source.id === "legacy-public" ? undefined : source.id);
    listing = { checked: Date.now(), scores, stale: false };
  } catch {
    console.warn("Could not refresh share listing", { id: source.id });
    const legacy = link && !previous?.scores
      ? createHash("sha256").update(source.id + "\0" + link.href).digest("hex") : null;
    const legacyScores = legacy ? await readFile(join(env.DATA_DIR ?? "./data", "google-drive", "catalog-" + legacy + ".json"), "utf8")
      .then((value) => (JSON.parse(value) as { scores: Score[] | null }).scores).catch(() => null) : null;
    listing = { checked: Date.now(), scores: previous?.scores ?? legacyScores, stale: true };
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, JSON.stringify(listing), { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return { ...listing, updated: !listing.stale };
}

async function warmShares(scores: Score[], force: boolean) {
  const cache = shareCache();
  const seen = new Set<string>();
  async function warm(file: ShareFile) {
    if (seen.has(file.key)) return;
    seen.add(file.key);
    try {
      await cache.warm(file, force);
    } catch {
      console.warn("Could not cache share file", { key: file.key, kind: file.kind });
    }
  }
  for (const score of scores) await warm(scoreShareFile(score));
  const recordings: { score: Score; option: { name: string; url: string }; file: ShareFile }[] = [];
  for (const score of scores) {
    for (const option of score.audioOptions ?? []) {
      const file = sharedAudioFile(score, option.name, option.url);
      await warm(file);
      recordings.push({ score, option, file });
    }
  }
  for (const score of scores) if (score.pdfSource) await warm(sharedPdfFile(score));
  await cache.trim();
  analyzing = analyzing.then(async () => {
    for (const { score, option, file } of recordings) {
      if (cache.has(file)) await queueRecordingAlignment(score, { key: file.key, name: option.name, load: () => cache.peek(file) });
    }
  }).catch(() => console.warn("Share recording analysis did not complete."));
}

export async function refreshCatalog(force = false): Promise<void> {
  if (refreshing) {
    pendingRefresh ||= force;
    return refreshing;
  }
  const task = Promise.resolve().then(async () => {
    try {
      const mapping = JSON.parse(env.NEXTCLOUD_AUDIO_MAP || "{}");
      const sources = catalogSources(env.NEXTCLOUD_SHARE_URL, accessStore().listShares(), mapping, Boolean(env.ADMIN_TOKEN));
      const listings = await Promise.all(sources.map(async (source) => ({
        ...await listShare(source, force), source
      })));
      const scoresFor = (item: typeof listings[number]) => (item.scores ?? [])
        .map((score) => ({ ...score, groups: item.source.groups }));
      snapshot = {
        scores: listings.flatMap(scoresFor),
        error: !sources.length ? "No score shares are configured."
          : listings.some((item) => item.stale) ? "One or more score shares could not be refreshed." : null,
        refreshedAt: Date.now()
      };
      const updated = listings.filter((item) => item.updated || (!initialized && !item.stale)).flatMap(scoresFor);
      initialized = true;
      warming = warming.then(async () => {
        if (updated.length) await warmShares(updated, force);
        else await shareCache().trim();
        await cleanupScoreCache();
      }).catch(() => console.warn("Share cache maintenance did not complete."));
    } catch {
      snapshot = { ...snapshot, error: "The score catalog could not be refreshed.", refreshedAt: Date.now() };
    }
  });
  refreshing = task.finally(() => {
    refreshing = null;
    if (pendingRefresh) {
      pendingRefresh = false;
      void refreshCatalog(true);
    }
  });
  return refreshing;
}

export async function requestShareRefresh() {
  if (Date.now() - lastManual < 60_000) return false;
  lastManual = Date.now();
  if (refreshing) await refreshing;
  await refreshCatalog(true);
  return true;
}

export function getCatalogSnapshot() {
  return snapshot;
}

export function startCatalogPolling(): void {
  void refreshCatalog();
  // Check listing age hourly so restarts do not reset the daily refresh clock.
  setInterval(() => void refreshCatalog(), 60 * 60 * 1000).unref?.();
}
