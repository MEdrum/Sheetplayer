import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fetchDriveCatalog, fetchDriveFile, googleDriveLink } from "../src/lib/server/google-drive";

const folderUrl = "https://drive.google.com/drive/folders/1DB4MxIPZ1Bc60IKds8Uc1z3ruYRqqEVL";
const directories: string[] = [];

function fixture(script: string): string {
  const directory = mkdtempSync(join(tmpdir(), "sheetplayer-gdown-"));
  directories.push(directory);
  const executable = join(directory, "gdown");
  writeFileSync(executable, "#!/usr/bin/env node\n" + script);
  chmodSync(executable, 0o700);
  return executable;
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("Google Drive shares", () => {
  it("accepts folder and file share links and rejects invalid Drive URLs", () => {
    expect(googleDriveLink(new URL(folderUrl + "?usp=sharing&resourcekey=0-test"))?.href)
      .toBe(folderUrl + "?resourcekey=0-test");
    expect(googleDriveLink(new URL("https://drive.google.com/file/d/file-id/view"))?.href)
      .toBe("https://drive.google.com/file/d/file-id/view");
    expect(googleDriveLink(new URL("https://cloud.example/s/token"))).toBeNull();
    expect(() => googleDriveLink(new URL("http://drive.google.com/drive/folders/test"))).toThrow();
    expect(() => googleDriveLink(new URL("https://drive.google.com/drive/my-drive"))).toThrow();
  });

  it("reads a nested listing without downloading and keeps duplicate filenames distinct", async () => {
    const link = googleDriveLink(new URL(folderUrl))!;
    const entries = [
      { url: "https://drive.google.com/uc?id=first", path: "Chorus.MID" },
      { url: "https://drive.google.com/uc?id=second", path: "Chorus.MID" },
      { url: "https://drive.google.com/uc?id=third", path: "Choir/Chorus.MID" },
      { url: "https://drive.google.com/uc?id=alto", path: "Choir/Rehearsal/Alto.wav" },
      { url: "https://drive.google.com/uc?id=unrelated", path: "Other/Tenor.wav" },
      { url: "https://drive.google.com/uc?id=pdf", path: "Notes.pdf" },
      { url: "https://unrelated.example/uc?id=external", path: "External.mid" }
    ];
    const binary = fixture(`
      const expected = ${JSON.stringify(["--quiet", "--no-cookies", "--json", link.href])};
      if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(expected)) process.exit(1);
      console.log(${JSON.stringify(JSON.stringify(entries))});
    `);
    const scores = await fetchDriveCatalog(link, binary, 5_000, "share");
    expect(scores.map(({ path, format }) => [path, format])).toEqual([
      ["Choir/Chorus.MID", "midi"], ["Chorus.MID", "midi"], ["Chorus.MID", "midi"]
    ]);
    expect(new Set(scores.map(({ id }) => id)).size).toBe(3);
    expect(scores[0].driveFile).toEqual({ id: "third" });
    expect(scores[0].audioOptions).toEqual([{ name: "Rehearsal/Alto.wav", url: "alto" }]);
  });

  it("downloads a file to stdout with an enforced byte limit", async () => {
    const binary = fixture(`
      const expected = ["--quiet", "--no-cookies", "--output", "-", "https://drive.google.com/uc?id=piece"];
      if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(expected)) process.exit(1);
      process.stdout.write("MThd");
    `);
    expect(await fetchDriveFile("piece", binary, 5_000, 32)).toEqual(Buffer.from("MThd"));
    await expect(fetchDriveFile("piece", binary, 5_000, 2)).rejects.toThrow("size limit");
  });
});

it("keeps a persistent Drive listing and file across a restart and an upstream failure", async () => {
  const { DriveCache } = await import("../src/lib/server/drive-cache");
  const { readFileSync, readdirSync, utimesSync } = await import("node:fs");
  const directory = mkdtempSync(join(tmpdir(), "sheetplayer-drive-cache-"));
  directories.push(directory);
  const marker = join(directory, "calls");
  const binary = fixture(`
    const { appendFileSync } = require("node:fs");
    appendFileSync(${JSON.stringify(marker)}, process.argv.includes("--json") ? "list\\n" : "download\\n");
    if (process.argv.includes("--json")) {
      console.log(JSON.stringify([{ url: "https://drive.google.com/uc?id=piece", path: "Dreams.mid" }]));
    } else process.stdout.write("MThd");
  `);
  const link = new URL(folderUrl);
  const cache = new DriveCache(directory, binary, 5_000);
  expect((await cache.catalog(link, "choir")).scores?.[0].name).toBe("Dreams.mid");
  const file = await cache.file("piece");
  expect(readFileSync(file, "utf8")).toBe("MThd");
  expect(readFileSync(marker, "utf8")).toBe("list\ndownload\n");

  const manifest = join(directory, readdirSync(directory).find((name) => name.startsWith("catalog-"))!);
  const failedBinary = fixture("process.exit(1);");
  const restarted = new DriveCache(directory, failedBinary, 5_000);
  expect((await restarted.catalog(link, "choir")).stale).toBe(false);
  expect(await restarted.file("piece")).toBe(file);
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), checkedAt: 0 }));
  expect((await restarted.catalog(link, "choir")).scores?.[0].name).toBe("Dreams.mid");
  await expect.poll(() => JSON.parse(readFileSync(manifest, "utf8")).stale).toBe(true);
  expect((await restarted.catalog(link, "choir")).scores?.[0].name).toBe("Dreams.mid");
  expect(readFileSync(await restarted.file("piece"), "utf8")).toBe("MThd");
  for (const path of [file, file + ".attempt"]) utimesSync(path, 1, 1);
  expect(readFileSync(await restarted.file("piece", true), "utf8")).toBe("MThd");
});
