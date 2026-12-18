/** A native media resource with the score's timeline and no audible samples. */
export function silentTrack(seconds: number): Blob {
  const rate = 8000;
  const length = Math.ceil(seconds * rate) * 2;
  const header = new DataView(new ArrayBuffer(44));
  for (const [offset, label] of [[0, "RIFF"], [8, "WAVEfmt "], [36, "data"]] as const) {
    for (let index = 0; index < label.length; index++) header.setUint8(offset + index, label.charCodeAt(index));
  }
  header.setUint32(4, length + 36, true);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(40, length, true);
  return new Blob([header.buffer, new Uint8Array(length)], { type: "audio/wav" });
}
