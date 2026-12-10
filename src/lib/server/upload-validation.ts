import type { UploadRecord } from "./access-store";

export function safeUploadFilename(value: string): string {
  return value.replace(/\\/g, "/").split("/").at(-1)?.replace(/[\u0000-\u001f\u007f]/g, "_").trim() ?? "";
}

export function uploadFormatFor(name: string): { extension: string; format: UploadRecord["format"] } | null {
  const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
  if ([".mxml", ".xml", ".musicxml"].includes(extension)) return { extension, format: "musicxml" };
  if (extension === ".mscz") return { extension, format: "mscz" };
  if ([".mid", ".midi"].includes(extension)) return { extension, format: "midi" };
  return null;
}

export function validateUploadBytes(format: UploadRecord["format"], bytes: Buffer): string | null {
  if (!bytes.length) return "Empty files cannot be uploaded.";
  if (format === "musicxml" && !/<score-partwise(?:\s|>)/.test(bytes.toString("utf8", 0, 16384))) {
    return "MusicXML uploads must contain a partwise score.";
  }
  if (format === "mscz" && !(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    return "MSCZ uploads must be valid ZIP-based MuseScore files.";
  }
  if (format === "midi" && (bytes.length < 14 || bytes.toString("ascii", 0, 4) !== "MThd")) {
    return "MIDI uploads must contain a standard MIDI file header.";
  }
  return null;
}
