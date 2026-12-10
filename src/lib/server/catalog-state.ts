import { env } from "$env/dynamic/private";
import { fetchCatalog, type AudioMap } from "./catalog";
import { cleanupScoreCache } from "./score-cache";
import type { Score } from "$lib/types";

let snapshot: { scores: Score[]; error: string | null; refreshedAt: number | null } = {
  scores: [],
  error: null,
  refreshedAt: null
};
let refreshing: Promise<void> | null = null;

export async function refreshCatalog(): Promise<void> {
  if (refreshing) return refreshing;
  refreshing = Promise.resolve().then(async () => {
    const share = env.NEXTCLOUD_SHARE_URL;
    if (!share) {
      snapshot = { ...snapshot, error: "NEXTCLOUD_SHARE_URL is not configured." };
      refreshing = null;
      return;
    }
    try {
      const mapping = JSON.parse(env.NEXTCLOUD_AUDIO_MAP || "{}") as AudioMap;
      const scores = await fetchCatalog(share, Number(env.NEXTCLOUD_TIMEOUT_MS ?? 15000), mapping);
      snapshot = { scores, error: null, refreshedAt: Date.now() };
      void cleanupScoreCache().catch((error) => console.error("Score cache cleanup failed", error));
    } catch (error) {
      snapshot = { ...snapshot, error: error instanceof Error ? error.message : "The score catalog could not be refreshed." };
      console.error("Catalog refresh failed", error);
    } finally {
      refreshing = null;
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
