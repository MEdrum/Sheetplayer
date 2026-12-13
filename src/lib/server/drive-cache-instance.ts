import { join } from "node:path";
import { env } from "$env/dynamic/private";
import { dailyDriveRefresh, DriveCache } from "./drive-cache";

let cache: DriveCache | undefined;

export function driveCache() {
  const interval = Number(env.GOOGLE_DRIVE_REFRESH_MS);
  return cache ??= new DriveCache(
    join(env.DATA_DIR ?? "./data", "google-drive"),
    env.GDOWN_BIN || "gdown",
    Number(env.GOOGLE_DRIVE_TIMEOUT_MS || 60_000),
    interval > 0 && Number.isFinite(interval) ? interval : dailyDriveRefresh,
    async (score, option, path) => {
      const { queueRecordingTiming } = await import("./recording-timing");
      await queueRecordingTiming(score, option.name, option.url, { path });
    }
  );
}
