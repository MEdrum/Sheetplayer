import { describe, expect, it } from "vitest";
import { catalogRelativePath, catalogSources, parseDavResponse, scoreFromDavEntry, sortScores, webDavUrl } from "../src/lib/server/catalog";
import { scoreAccessible } from "../src/lib/score-access";

describe("catalog discovery", () => {
  it("recognizes supported score formats", () => {
    expect(scoreFromDavEntry("/choir/song.musicxml", null, 10)?.format).toBe("musicxml");
    expect(scoreFromDavEntry("/choir/readme.pdf", null, 10)).toBeNull();
  });

  it("namespaces identical paths across shares and restricts group scores", () => {
    const a = scoreFromDavEntry("/choir/song.musicxml", null, 10, "share-a")!;
    const b = scoreFromDavEntry("/choir/song.musicxml", null, 10, "share-b")!;
    expect(a.id).not.toBe(b.id);
    expect(scoreAccessible({ ...a, groups: [{ id: "choir-a", name: "Choir A" }] }, new Set(["choir-a"]))).toBe(true);
    expect(scoreAccessible({ ...a, groups: [{ id: "choir-a", name: "Choir A" }] }, new Set(["choir-b"]))).toBe(false);
    expect(scoreAccessible(a, new Set())).toBe(true);
  });

  it("keeps the legacy share public only until group access is configured", () => {
    const legacy = "https://cloud.example.test/s/legacy";
    const mapping = { "piece.mscz": { soprano: "track.mp3" } };
    expect(catalogSources(legacy, [], mapping, false).map(({ id }) => id)).toEqual(["legacy-public"]);
    expect(catalogSources(legacy, [], mapping, true)).toEqual([]);
    const managed = [{ id: "group-share", name: "Choir", url: legacy, groups: [{ id: "choir", name: "Choir" }] }];
    expect(catalogSources(legacy, managed, mapping, true)).toMatchObject([
      { id: "group-share", groups: [{ id: "choir", name: "Choir" }], mapping }
    ]);
  });

  it("sorts by modification time with deterministic fallback", () => {
    const old = scoreFromDavEntry("/old.mscz", "2024-01-01T00:00:00Z", 1)!;
    const newest = scoreFromDavEntry("/new.mxl", "2025-01-01T00:00:00Z", 1)!;
    const unknownA = scoreFromDavEntry("/b.musicxml", null, 1)!;
    const unknownB = scoreFromDavEntry("/a.musicxml", null, 1)!;
    expect(sortScores([old, unknownA, newest, unknownB]).map((score) => score.path))
      .toEqual(["/new.mxl", "/old.mscz", "/a.musicxml", "/b.musicxml"]);
  });

  it("parses recursive WebDAV metadata", () => {
    const xml = `<d:multistatus xmlns:d="DAV:"><d:response><d:href>/public/song%20one.musicxml</d:href><d:propstat><d:prop><d:getlastmodified>Wed, 01 Jan 2025 00:00:00 GMT</d:getlastmodified><d:getcontentlength>42</d:getcontentlength></d:prop></d:propstat></d:response></d:multistatus>`;
    const [score] = parseDavResponse(xml);
    expect(score.name).toBe("song one.musicxml");
    expect(score.size).toBe(42);
  });

  it("parses WebDAV XML with repeated entity declarations safely", () => {
    const entities = Array.from({ length: 1001 }, (_, index) => `<!ENTITY e${index} "value">`).join("");
    const xml = `<?xml version="1.0"?><!DOCTYPE multistatus [${entities}]><d:multistatus xmlns:d="DAV:"><d:response><d:href>/song.mscz</d:href></d:response></d:multistatus>`;
    expect(parseDavResponse(xml)[0].name).toBe("song.mscz");
  });

  it("maps a public share to its WebDAV endpoint", () => {
    expect(webDavUrl("https://cloud.example.test/s/share-token").pathname)
      .toBe("/public.php/dav/files/share-token");
    expect(() => webDavUrl("https://cloud.example.test/folder")).toThrow(/end in/);
  });
});

describe("semester shares and TeachMe discovery", () => {
  const share = "https://cloud.example.test/nextcloud/s/token?dir=/Winter%20Term";
  const root = "/nextcloud/public.php/dav/files/token/Winter%20Term";

  it("preserves the Nextcloud installation path and selected folder", () => {
    expect(webDavUrl(share).pathname).toBe(root);
    expect(catalogRelativePath(webDavUrl(share), "/nextcloud/public.php/dav/files/token/Winter Term/Song/Song.mscz")).toBe("Song/Song.mscz");
    expect(() => webDavUrl("https://cloud.example.test/s/token?dir=/../outside")).toThrow();
  });

  it("indexes TeachMe variants without picking rehearsal files or ambiguous matches", () => {
    const paths = [
      root + "/Song/Song.mscz",
      root + "/Song/TeachMe/Song-Sopran.mp3",
      root + "/Song/TeachMes/Song%20-%20Mezzo.mp3.mp3",
      root + "/Song/TeachMes/Song%20-%20Alt.mp3",
      root + "/Song/TeachMe/Song%20-%20Alt.mp3",
      root + "/Song/Rehearsal/Song%20-%20Bass.mp3",
      root + "/Other/Song.mscz",
      root + "-Other/Outside.mscz",
      "/bad%ZZ"
    ];
    const xml = "<multistatus>" + paths.map((path) => `<response><href>${path}</href></response>`).join("") + "</multistatus>";
    const scores = parseDavResponse(xml, webDavUrl(share));
    const song = scores.find((score) => score.path.includes("/Song/"))!;
    expect(scores).toHaveLength(2);
    expect(Object.keys(song.audioTracks ?? {}).sort()).toEqual(["mezzo", "soprano"]);
    expect(song.audioTracks?.mezzo).toMatch(/Song - Mezzo\.mp3\.mp3$/);
  });

  it("can override discovery with a file verified inside the share", () => {
    const xml = `<multistatus><response><href>${root}/Song.mscz</href></response><response><href>${root}/Tracks/custom%20take.mp3</href></response></multistatus>`;
    const [score] = parseDavResponse(xml, webDavUrl(share), {
      "Song.mscz": { soprano: "Tracks/custom take.mp3", bass: "../elsewhere.mp3" }
    });
    expect(Object.keys(score.audioTracks ?? {})).toEqual(["soprano"]);
  });
});

it("offers recordings in the score folder and its descendants", () => {
  const files = ["/share/choir/song.mid", "/share/choir/alto.wav", "/share/choir/rehearsal/tenor.m4a",
    "/share/choir2/bass.mp3", "/share/other.mp3"];
  const xml = "<multistatus>" + files.map((path) => "<response><href>" + path + "</href></response>").join("") + "</multistatus>";
  const [score] = parseDavResponse(xml, new URL("https://example.test/share"));
  expect(score.audioOptions?.map(({ name }) => name)).toEqual(["alto.wav", "rehearsal/tenor.m4a"]);
});

it("offers a same-name PDF in the score folder without adding an independent score", () => {
  const paths = ["/Choir/Work.mid", "/Choir/work.PDF", "/Archive/Work.mid"];
  const xml = "<multistatus>" + paths.map((path) => "<response><href>" + path + "</href></response>").join("") + "</multistatus>";
  const scores = parseDavResponse(xml);
  expect(scores).toHaveLength(2);
  expect(scores.find(({ path }) => path === "/Choir/Work.mid")?.pdfSource).toEqual({ path: "/Choir/work.PDF" });
  expect(scores.find(({ path }) => path === "/Archive/Work.mid")?.pdfSource).toBeUndefined();
});
