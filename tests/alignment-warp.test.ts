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

it("follows a local change in tempo and returns to the original pace", () => {
  const pitches = [60, 67, 63, 72, 66, 75, 62, 70, 65, 69, 61, 71, 64, 74, 68, 73];
  const notes = Array.from({ length: 64 }, (_, index) => ({
    pitch: pitches[(index * 7 + Math.floor(index / pitches.length)) % pitches.length],
    start: index * 500, end: index * 500 + 430
  }));
  const stretch = (time: number) => time + 900 + Math.max(0, 900 - Math.abs(time - 16000) * .225);
  const map = fitRecordingWarp(scoreFeatures(notes), scoreFeatures(notes.map(({ pitch, start, end }) => ({
    pitch, start: stretch(start), end: stretch(end)
  }))));
  expect(map?.length).toBeGreaterThan(2);
  for (const time of [8000, 16000, 24000]) {
    const right = map!.findIndex((point) => point.score >= time / 1000);
    const [a, b] = [map![right - 1], map![right]];
    const aligned = a.recording + (b.recording - a.recording) * (time / 1000 - a.score) / (b.score - a.score);
    expect(Math.abs(aligned - stretch(time) / 1000)).toBeLessThan(.25);
  }
});
