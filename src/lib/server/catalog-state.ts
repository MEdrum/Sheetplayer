import { env } from "$env/dynamic/private";
import { catalogSources, fetchCatalog } from "./catalog";
import { cleanupScoreCache } from "./score-cache";
import { accessStore } from "./access-instance";
import { fetchDriveCatalog, googleDriveLink } from "./google-drive";
import type { Score } from "$lib/types";

let snapshot: { scores: Score[]; error: string | null; refreshedAt: number | null } = {
  scores: [],
  error: null,
  refreshedAt: null
};
let refreshing: Promise<void> | null = null;
let refreshAgain = false;

export async function refreshCatalog(): Promise<void> {
  if (refreshing) {
    refreshAgain = true;
    return refreshing;
  }
  const task = Promise.resolve().then(async () => {
    try {
      const mapping = JSON.parse(env.NEXTCLOUD_AUDIO_MAP || "{}");
      const sources = catalogSources(env.NEXTCLOUD_SHARE_URL, accessStore().listShares(), mapping, Boolean(env.ADMIN_TOKEN));
      if (!sources.length) {
        snapshot = { scores: [], error: "No score shares are configured.", refreshedAt: Date.now() };
        return;
      }
      const results = await Promise.all(sources.map(async (source) => {
        try {
          const driveLink = googleDriveLink(new URL(source.url));
          const timeout = Number(env.NEXTCLOUD_TIMEOUT_MS ?? 15000);
          if (driveLink && !env.GOOGLE_DRIVE_API_KEY) throw new Error("GOOGLE_DRIVE_API_KEY is required for Google Drive shares.");
          const scores = driveLink
            ? await fetchDriveCatalog(driveLink, env.GOOGLE_DRIVE_API_KEY!, timeout, source.id)
            : await fetchCatalog(source.url, timeout, source.mapping, source.id === "legacy-public" ? undefined : source.id);
          return {
            id: source.id,
            scores: scores.map((score) => ({ ...score, groups: source.groups })),
            error: null
          };
        } catch (error) {
          console.error("Catalog refresh failed", { source: source.name, error });
          return { id: source.id, scores: null, error: true };
        }
      }));
      const failedIds = new Set(results.filter((result) => result.error).map((result) => result.id));
      const refreshedScores = results.flatMap((result) => result.scores ?? []);
      const staleScores = snapshot.scores.filter((score) => failedIds.has(score.sourceId ?? ""));
      snapshot = {
        scores: [...refreshedScores, ...staleScores],
        error: failedIds.size ? "One or more score shares could not be refreshed." : null,
        refreshedAt: Date.now()
      };
      void cleanupScoreCache().catch((error) => console.error("Score cache cleanup failed", error));
    } catch (error) {
      snapshot = { ...snapshot, error: "The score catalog could not be refreshed." };
      console.error("Catalog refresh failed", error);
    }
  });
  refreshing = task.finally(() => {
    refreshing = null;
    if (refreshAgain) {
      refreshAgain = false;
      void refreshCatalog();
    }
  });
  return refreshing;
}

export function getCatalogSnapshot() {
  return snapshot;
}

export function startCatalogPolling(): void {
  void refreshCatalog();
  setInterval(() => void refreshCatalog(), Number(env.NEXTCLOUD_POLL_MS ?? 300000)).unref?.();
}
