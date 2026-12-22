import { expect, it } from "vitest";
import { alignmentRate, recordingFeatures, scoreFeatures } from "../src/lib/client/alignment-features";
import { findRecordingOpening, openingFrameStride } from "../src/lib/client/alignment-start";

it("finds a sung score opening after 3:40 of noise and speech-like pitched sound", () => {
  const prefix = 220;
  const notes = Array.from({ length: 44 }, (_, index) => ({
    pitch: 55 + (index * 7 + Math.floor(index / 5)) % 22,
    start: index * 700, end: index * 700 + 580
  }));
  const pcm = new Float32Array((prefix + 36) * alignmentRate);
  let noise = 10;
  for (let i = 0; i < prefix * alignmentRate; i++) {
    noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
    const time = i / alignmentRate;
    const pitch = 119 + 55 * Math.sin(time * 9.1) + 34 * Math.sin(time * 6.7);
    pcm[i] = .045 * (noise / 0x100000000 - .5) + .1 * Math.sin(2 * Math.PI * pitch * time) * Math.max(0, Math.sin(time * 12));
  }
  for (const { pitch, start, end } of notes) {
    const frequency = 440 * 2 ** ((pitch - 69) / 12);
    for (let frame = Math.round(start * alignmentRate / 1000); frame < end * alignmentRate / 1000; frame++) {
      pcm[prefix * alignmentRate + frame] = .15 * Math.sin(2 * Math.PI * frequency * frame / alignmentRate);
    }
  }
  const expected = scoreFeatures(notes);
  const { activity } = recordingFeatures([pcm], Infinity, openingFrameStride);
  const opening = findRecordingOpening(expected, activity);
  expect(opening).toBeDefined();
  expect(Math.abs(opening! - prefix)).toBeLessThan(.6);
  expect(findRecordingOpening(expected, activity.map((pitch) => pitch.subarray(0, prefix * 5)))).toBeUndefined();
});
