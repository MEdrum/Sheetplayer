import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchDriveCatalog, fetchDriveFile, googleDriveLink } from "../src/lib/server/google-drive";

const folderUrl = "https://drive.google.com/drive/folders/1DB4MxIPZ1Bc60IKds8Uc1z3ruYRqqEVL";
const folderMimeType = "application/vnd.google-apps.folder";

afterEach(() => vi.unstubAllGlobals());

describe("Google Drive shares", () => {
  it("accepts folder and file share links and rejects invalid Drive URLs", () => {
    expect(googleDriveLink(new URL(folderUrl + "?usp=sharing&resourcekey=0-test"))).toEqual({
      id: "1DB4MxIPZ1Bc60IKds8Uc1z3ruYRqqEVL", folder: true, resourceKey: "0-test"
    });
    expect(googleDriveLink(new URL("https://drive.google.com/file/d/file-id/view"))).toMatchObject({
      id: "file-id", folder: false
    });
    expect(googleDriveLink(new URL("https://cloud.example/s/token"))).toBeNull();
    expect(() => googleDriveLink(new URL("http://drive.google.com/drive/folders/test"))).toThrow();
    expect(() => googleDriveLink(new URL("https://drive.google.com/drive/my-drive"))).toThrow();
  });

  it("lists paginated folders, recurses into subfolders, and keeps duplicate filenames distinct", async () => {
    const link = googleDriveLink(new URL(folderUrl + "?resourcekey=root-key"))!;
    const midi = { id: "first", name: "Chorus.MID", mimeType: "audio/midi", size: "20" };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: link.id, mimeType: folderMimeType }))
      .mockResolvedValueOnce(Response.json({
        files: [midi, { id: "nested", name: "Choir", mimeType: folderMimeType, resourceKey: "nested-key" }],
        nextPageToken: "page-two"
      }))
      .mockResolvedValueOnce(Response.json({
        files: [{ ...midi, id: "second" }, { ...midi, id: "pdf", name: "Notes.pdf" }]
      }))
      .mockResolvedValueOnce(Response.json({
        files: [{ ...midi, id: "third", resourceKey: "file-key" }, {
          ...midi, id: "blocked", capabilities: { canDownload: false }
        }]
      }));
    vi.stubGlobal("fetch", fetch);

    const scores = await fetchDriveCatalog(link, "test-key", 5_000, "share");
    expect(scores.map(({ path, format }) => [path, format])).toEqual([
      ["Choir/Chorus.MID", "midi"], ["Chorus.MID", "midi"], ["Chorus.MID", "midi"]
    ]);
    expect(new Set(scores.map(({ id }) => id)).size).toBe(3);
    expect(scores[0].driveFile).toEqual({ id: "third", resourceKey: "file-key" });
    expect(fetch.mock.calls[2][0].searchParams.get("pageToken")).toBe("page-two");
    expect(fetch.mock.calls[3][0].searchParams.get("q")).toBe("'nested' in parents and trashed = false");
    expect(fetch.mock.calls[1][1].headers.get("X-Goog-Drive-Resource-Keys")).toBe(link.id + "/root-key");
  });

  it("loads a single Drive file and requests its bytes from the Drive API", async () => {
    const link = googleDriveLink(new URL("https://drive.google.com/file/d/piece/view?resourcekey=file-key"))!;
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "piece", name: "Piece.midi", mimeType: "audio/midi" }))
      .mockResolvedValueOnce(new Response("MThd"));
    vi.stubGlobal("fetch", fetch);

    const [score] = await fetchDriveCatalog(link, "test-key", 5_000, "share");
    expect(score.format).toBe("midi");
    const response = await fetchDriveFile(score.driveFile!, "test-key", AbortSignal.timeout(5_000));
    expect(await response.text()).toBe("MThd");
    const [url, options] = fetch.mock.calls[1];
    expect(url.origin + url.pathname).toBe("https://www.googleapis.com/drive/v3/files/piece");
    expect(url.searchParams.get("alt")).toBe("media");
    expect(options.headers.get("x-goog-api-key")).toBe("test-key");
    expect(options.headers.get("X-Goog-Drive-Resource-Keys")).toBe("piece/file-key");
  });
});
