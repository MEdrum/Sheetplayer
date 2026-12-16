import { expect, it } from "vitest";
import { scoreFeatures } from "../src/lib/client/alignment-features";
import { fitRecordingWarp } from "../src/lib/client/alignment-warp";

it("finds tempo drift and prefers a fixed offset for an in-time control", () => {
  const pitchSequence = [60, 67, 63, 72, 66, 75, 62, 70, 65, 69, 61, 71, 64, 74, 68, 73];
  const notes = pitchSequence.map((pitch, index) => ({ pitch, start: index * 1000, end: (index + 1) * 1000 }));
  const shifted = (rate: number) => scoreFeatures(notes.map(({ pitch, start, end }) => ({
    pitch, start: start * rate + 1200, end: end * rate + 1200
  })));
  const expected = scoreFeatures(notes);
  expect(fitRecordingWarp(expected, shifted(1))).toBeNull();
  const map = fitRecordingWarp(expected, shifted(1.16));
  expect(map).not.toBeNull();
  expect(map![0].recording).toBeCloseTo(1.2, 0);
  expect(map!.at(-1)!.recording).toBeCloseTo(19.76, 0);
});
