import { describe, expect, it } from "vitest";
import { safeUploadFilename, uploadFormatFor, validateUploadBytes } from "../src/lib/server/upload-validation";

describe("uploaded score validation", () => {
  it("normalizes supplied filenames and accepts only supported extensions", () => {
    expect(safeUploadFilename("C:\\choir\\piece.MXML")).toBe("piece.MXML");
    expect(uploadFormatFor("piece.MXML")).toEqual({ extension: ".mxml", format: "musicxml" });
    expect(uploadFormatFor("piece.MSCZ")?.format).toBe("mscz");
    expect(uploadFormatFor("piece.MID")?.format).toBe("midi");
    expect(uploadFormatFor("piece.pdf")).toBeNull();
  });

  it("checks score signatures before persistence", () => {
    expect(validateUploadBytes("musicxml", Buffer.from("<score-partwise version='4'/>"))).toBeNull();
    expect(validateUploadBytes("musicxml", Buffer.from("<html/>"))).toMatch(/partwise/);
    expect(validateUploadBytes("mscz", Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBeNull();
    expect(validateUploadBytes("mscz", Buffer.from("not a zip"))).toMatch(/ZIP/);
    expect(validateUploadBytes("midi", Buffer.from("MThd\0\0\0\0\0\0\0\0\0\0"))).toBeNull();
    expect(validateUploadBytes("midi", Buffer.from("not midi"))).toMatch(/MIDI/);
  });
});
