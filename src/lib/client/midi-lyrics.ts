const windows1252 = new TextDecoder("windows-1252");
const utf8 = new TextDecoder("utf-8", { fatal: true });
const windowsBytes = new Map(Array.from({ length: 256 }, (_, byte) =>
  [windows1252.decode(Uint8Array.of(byte)), byte]));

/** Recover UTF-8 lyric text that a legacy importer decoded as single-byte text. */
export function cleanMidiLyric(text: string): string {
  return text.replace(/[\u0080-\u00ff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2000-\u203f\u20ac\u2122]+/g, (run) => {
    const bytes = Array.from(run, (character) => windowsBytes.get(character));
    if (bytes.some((byte) => byte === undefined)) return run;
    try {
      return utf8.decode(Uint8Array.from(bytes as number[]));
    } catch { return run; }
  }).replace(/[\u0000-\u001f\u007f-\u009f]/g, "").normalize("NFC");
}
