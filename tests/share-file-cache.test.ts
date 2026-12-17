import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ShareFileCache, shareRetentionMs, type ShareFile } from "../src/lib/server/share-file-cache";

const directories: string[] = [];
function directory() {
  const path = mkdtempSync(join(tmpdir(), "sheetplayer-share-cache-"));
  directories.push(path);
  return path;
}

function asset(name: string, kind: ShareFile["kind"], modified: number | null): ShareFile {
  return {
    key: name, name, kind, modified, version: modified === null ? null : String(modified),
    download: vi.fn(async () => Buffer.from("original")),
    prepare: vi.fn(async () => ({ bytes: Buffer.from("prepared"), type: "test/asset" }))
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const path of directories.splice(0)) rmSync(path, { force: true, recursive: true });
});

it("persists prepared bytes, coalesces misses, and skips conversion for an unchanged hash", async () => {
  const path = directory();
  const first = new ShareFileCache(path);
  const score = asset("Blackbird.mscz", "score", null);
  const [a, b] = await Promise.all([first.get(score), first.get(score)]);
  expect(a.bytes.equals(b.bytes)).toBe(true);
  expect(score.download).toHaveBeenCalledTimes(1);

  const restarted = new ShareFileCache(path);
  await restarted.warm(score, true);
  expect(score.download).toHaveBeenCalledTimes(2);
  expect(score.prepare).toHaveBeenCalledTimes(1);
  vi.mocked(score.download).mockResolvedValueOnce(Buffer.from("updated original"));
  await restarted.warm(score, true);
  expect(score.prepare).toHaveBeenCalledTimes(2);
  vi.mocked(score.download).mockRejectedValue(new Error("offline"));
  expect((await restarted.get(score)).bytes.toString()).toBe("prepared");
  expect(restarted.stats()).toMatchObject({ bytes: 8, count: 1, sizeLimit: null });
});

it("keeps recent and recently used files, and removes expired copies", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const cache = new ShareFileCache(directory());
  const recent = asset("New.wav", "audio", now);
  const old = asset("Old.pdf", "pdf", now - shareRetentionMs - 1);
  const createdRecently = { ...asset("Created.pdf", "pdf", old.modified), created: now };
  await cache.warm(recent);
  await cache.warm(createdRecently);
  await cache.warm(old);
  expect(old.download).not.toHaveBeenCalled();
  await cache.get(old);
  await cache.trim();
  expect(cache.stats().count).toBe(3);
  clock.mockReturnValue(now + shareRetentionMs + 1);
  await cache.get(createdRecently, false);
  await cache.get(recent);
  await cache.trim();
  expect(cache.stats().largest.map(({ name }) => name)).toEqual([recent.name]);
});

it("evicts PDFs then audio before scores and still serves a fresh miss", async () => {
  const cache = new ShareFileCache(directory());
  const score = asset("Piece.mxl", "score", Date.now());
  const audio = asset("Take.m4a", "audio", Date.now());
  const pdf = asset("Piece.pdf", "pdf", Date.now());
  await cache.get(score);
  await cache.get(audio);
  await cache.get(pdf);
  await cache.setLimit(8);
  expect(cache.stats().largest.map(({ name }) => name)).toEqual([score.name]);
  expect((await cache.get(pdf)).bytes.toString()).toBe("prepared");
  expect(pdf.download).toHaveBeenCalledTimes(2);
  expect(cache.stats().largest.map(({ name }) => name)).toEqual([score.name]);
});

it("keeps processed audio ahead of original audio when storage is limited", async () => {
  const cache = new ShareFileCache(directory());
  const original = asset("Original.m4a", "audio", Date.now());
  const processed = { ...asset("Processed.m4a", "audio", Date.now()), processed: true };
  await cache.get(processed);
  await cache.get(original);
  await cache.setLimit(8);
  expect(cache.has(processed)).toBe(true);
  expect(cache.has(original)).toBe(false);
  expect((await cache.get(original)).bytes.toString()).toBe("prepared");
  expect(cache.has(processed)).toBe(true);
});
