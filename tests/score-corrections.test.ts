import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { expect, it, vi } from "vitest";
import type { Score } from "../src/lib/types";

const { env, fetchDriveFile } = vi.hoisted(() => ({
  env: { DATA_DIR: "" },
  fetchDriveFile: vi.fn()
}));
vi.mock("$env/dynamic/private", () => ({ env }));
vi.mock("../src/lib/server/google-drive", () => ({ fetchDriveFile }));

function scoreXml(label: string) {
  return `<score-partwise><work><work-title>${label}</work-title></work></score-partwise>`;
}

it("serves a per-score correction after eviction and restart, and falls back on change or rollback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sheetplayer-corrections-"));
  env.DATA_DIR = directory;
  const score: Score = {
    id: "1".repeat(20), driveFile: { id: "fixture" }, path: "Fixture.musicxml",
    name: "Fixture", format: "musicxml", ready: true, modifiedAt: null, size: null
  };
  const source = scoreXml("Source");
  const correction = scoreXml("Correction");
  const changed = scoreXml("Changed source");
  const hash = createHash("sha256").update(source).digest("hex");
  const correctionDirectory = join(directory, "score-corrections", score.id);
  const correctedFile = join(correctionDirectory, hash + ".mxl");
  try {
    fetchDriveFile.mockResolvedValue(Buffer.from(source));
    const first = await import("../src/lib/server/score-cache");
    const { shareCache } = await import("../src/lib/server/share-source");
    expect(await first.getMusicXml(score)).toBe(source);
    await mkdir(correctionDirectory, { recursive: true });
    await writeFile(correctedFile, zipSync({ "score.musicxml": strToU8(correction) }));
    expect(await first.getMusicXml(score)).toBe(correction);
    expect(await first.getMusicXml({ ...score, id: "2".repeat(20) })).toBe(source);
    await shareCache().setLimit(1);
    expect(shareCache().stats().count).toBe(0);

    vi.resetModules();
    const restarted = await import("../src/lib/server/score-cache");
    const cache = (await import("../src/lib/server/share-source")).shareCache();
    await cache.setLimit(null);
    expect(await restarted.getMusicXml(score)).toBe(correction);

    fetchDriveFile.mockResolvedValue(Buffer.from(changed));
    await cache.warm(restarted.scoreShareFile(score), true);
    expect(await restarted.getMusicXml(score)).toBe(changed);

    await rename(correctedFile, correctedFile + ".disabled");
    fetchDriveFile.mockResolvedValue(Buffer.from(source));
    await cache.warm(restarted.scoreShareFile(score), true);
    expect(await restarted.getMusicXml(score)).toBe(source);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
