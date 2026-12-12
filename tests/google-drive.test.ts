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
