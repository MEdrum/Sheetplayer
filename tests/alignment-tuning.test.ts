import { expect, it } from "vitest";
import { alignmentRate, recordingFeatures, retuneFeatures, scoreFeatures } from "../src/lib/client/alignment-features";
import { estimateTuning, gentleCorrection, pitchShiftAt } from "../src/lib/client/alignment-tuning";
import { compareRecordingWarp, measureWarpFit, warpRecordingAt } from "../src/lib/client/alignment-warp";
import { scoreWithReference } from "../src/lib/client/alignment-reference";

const notes = Array.from({ length: 28 }, (_, index) => [48, 57, 65].map((pitch, part) => ({
  pitch: pitch + (index * (part + 3) + Math.floor(index / 4)) % 7,
  start: index * 650, end: index * 650 + 530
}))).flat();
const score = scoreFeatures(notes);

function choir(detune: (start: number) => number) {
  const pcm = new Float32Array(20 * alignmentRate);
  for (const { pitch, start, end } of notes) {
    const frequency = 440 * 2 ** ((pitch + detune(start) / 100 - 69) / 12);
    for (let frame = start * 8; frame < end * 8; frame++) {
      const time = (frame - start * 8) / alignmentRate;
      pcm[frame] += .12 * (Math.sin(2 * Math.PI * frequency * time) + .25 * Math.sin(4 * Math.PI * frequency * time));
    }
  }
  return recordingFeatures([pcm], 20);
}

it("tracks multiple sustained changes in choir tuning and preserves the beat through them", () => {
  const heard = choir((time) => time >= 13000 ? -35 : time >= 6500 ? -82 : 0);
  const duration = score.frames / 100;
  const map = [{ score: 0, recording: 0 }, { score: 6.5, recording: 6.5 },
    { score: 13, recording: 13 }, { score: duration, recording: duration }];
  const coarse = compareRecordingWarp(score, heard, true, 0, true);
  const initial = coarse.preferred === "speed" ? coarse.speed! : coarse.warp ?? coarse.speed ?? map;
  const curve = estimateTuning(score, heard, initial);
  expect(pitchShiftAt(curve, 3)).toBe(0);
  expect(pitchShiftAt(curve, 9)).toBeGreaterThanOrEqual(70);
  expect(pitchShiftAt(curve, 15)).toBeGreaterThanOrEqual(20);
  expect(pitchShiftAt(curve, 15)).toBeLessThan(50);
  const gentle = gentleCorrection(curve);
  expect(pitchShiftAt(gentle, 9)).toBeGreaterThan(30);
  expect(pitchShiftAt(gentle, 9)).toBeLessThan(pitchShiftAt(curve, 9));
  const corrected = retuneFeatures(heard, (time) => pitchShiftAt(gentle, time));
  expect(measureWarpFit(score, corrected, map).overall!).toBeGreaterThan(measureWarpFit(score, heard, map).overall! + .1);
  const fit = compareRecordingWarp(score, retuneFeatures(heard, (time) => pitchShiftAt(curve, time)), true, 0, true);
  if (fit.warp) expect(Math.abs(warpRecordingAt(fit.warp, 10) - 10)).toBeLessThan(.2);
});

it("leaves a brief pitch error alone and accepts a sustained upward change", () => {
  const heard = choir((time) => time === 3250 ? -85 : time >= 9750 ? 50 : 0);
  const curve = estimateTuning(score, heard, [{ score: 0, recording: 0 }, { score: 18, recording: 18 }]);
  expect(pitchShiftAt(curve, 3.5)).toBe(0);
  expect(pitchShiftAt(curve, 13)).toBeLessThan(-30);
});

it("rescans graph bins for edited timing while keeping the graph anchors stable", () => {
  const take = scoreFeatures(notes.map(({ pitch, start, end }) => ({ pitch, start: start + 300, end: end + 300 })));
  const anchors = [{ score: 0, recording: 0 }, { score: 9, recording: 9 }, { score: 18, recording: 18 }];
  const unedited = measureWarpFit(score, take, anchors);
  const edited = measureWarpFit(score, take, anchors.map(({ score }) => ({ score, recording: score + .3 })), anchors);
  expect(edited.local).toHaveLength(anchors.length);
  expect(edited.local[1]!).toBeGreaterThan(unedited.local[1]! + .2);
});

it("uses a matching audio reference and falls back for a different arrangement", () => {
  const reference = scoreFeatures(notes.map((note) => ({ ...note, start: note.start + 310, end: note.end + 290 })));
  expect(scoreWithReference(score, reference)).not.toBe(score);
  const unrelated = scoreFeatures(notes.map((note) => ({ ...note, pitch: note.pitch + 12 })));
  expect(scoreWithReference(score, unrelated)).toBe(score);
});
