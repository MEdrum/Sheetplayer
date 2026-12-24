import { expect, it } from "vitest";
import type { TapBeat } from "../src/lib/client/beat-taps";
import { alignBeatTaps, calibrateBeatTaps, combineBeatTapRuns, smoothTapSuggestions, tapRunCountIn, tapScoreTime, type BeatTapRun } from "../src/lib/client/beat-taps";
import { sourceTimeAt, warpPreviewDelta } from "../src/lib/score-timing";

const beats = Array.from({ length: 5 }, (_, i) => ({ key: i + 1, time: i, label: "1." + (i + 1) }));

it("keeps the first recording beat in phase with the four count-in clicks", () => {
  const { clicks, recordingDelay } = tapRunCountIn(1.75, 2, 2.5);
  expect(clicks).toEqual([0, .5, 1, 1.5]);
  expect(recordingDelay).toBe(1.75);
  expect(recordingDelay + (2 - 1.75) - clicks.at(-1)!).toBe(.5);
});

it("keeps tap positions on the score timeline across a buffering gap", () => {
  const ranges = [{ when: 2, score: 24, length: 16 }, { when: 19, score: 40, length: 16 }];
  expect(tapScoreTime(ranges, 1.9)).toBeUndefined();
  expect(tapScoreTime(ranges, 17.5)).toBe(39.5);
  expect(tapScoreTime(ranges, 18.5)).toBeUndefined();
  expect(tapScoreTime(ranges, 18.5, true)).toBe(40);
  expect(tapScoreTime(ranges, 19.5)).toBe(40.5);
});

it("leaves a duplicate tap and a missed beat unassigned without shifting later beats", () => {
  expect(alignBeatTaps(beats, [.08, .15, 2.12, 3.09, 4.1])).toEqual([1, null, 3, 4, 5]);
});

it("combines reviewed runs on the automatic warp timeline and honors edits", () => {
  const run = (tap: number, reviewed: boolean, added = {}): BeatTapRun => ({
    beats, taps: [2.03], baselineTaps: [tap], matches: [3], added, reviewed
  });
  const result = combineBeatTapRuns([
    run(2.12, true, { 4: -110 }), run(2.14, true), run(2.5, true), run(2.9, false)
  ]);
  expect(result).toContainEqual({ key: 3, time: 2, advance: 140, count: 3, disagreement: 20, tolerance: 150 });
  expect(result).toContainEqual({ key: 4, time: 3, advance: -110, count: 1, disagreement: 0, tolerance: 150 });
});

it("favors a clean retake only where it overlaps a weaker run", () => {
  const score = Array.from({ length: 10 }, (_, i) => ({ key: i, time: i, label: String(i) }));
  const run = (range: TapBeat[], keys: number[], offset: number): BeatTapRun => ({
    beats: range, taps: keys.map((time) => time + offset), baselineTaps: keys.map((time) => time + offset),
    matches: keys, added: {}, reviewed: true
  });
  const result = combineBeatTapRuns([
    run(score, [0, 1, 2, 4, 6, 8, 9], .3),
    run(score.slice(3, 8), [3, 4, 5, 6, 7], .12)
  ]);
  expect(result.find(({ key }) => key === 4)?.advance).toBe(120);
  expect(result.find(({ key }) => key === 9)?.advance).toBe(300);
});

it("estimates late tapping and its variability without following an outlier", () => {
  const expected = [1, 2, 3, 4, 5, 6, 7];
  const calibration = calibrateBeatTaps(expected, [1.11, 2.09, 3.1, 4.4, 5.09, 6.12, 7.1]);
  expect(calibration).toEqual({ bias: 100, tolerance: 90 });
  expect(calibrateBeatTaps(expected, [1.1, 3.1])).toBeUndefined();
});

it("applies combined tap suggestions to a smoothed guidance curve instead of exact pins", () => {
  const combined = [
    { key: 1, time: 1, advance: 100, count: 3, disagreement: 20, tolerance: 150 },
    { key: 2, time: 2, advance: 120, count: 3, disagreement: 30, tolerance: 150 },
    { key: 3, time: 3, advance: 500, count: 2, disagreement: 220, tolerance: 500 },
    { key: 4, time: 4, advance: 140, count: 3, disagreement: 25, tolerance: 150 },
    { key: 5, time: 5, advance: 160, count: 3, disagreement: 30, tolerance: 150 }
  ];
  const smoothed = smoothTapSuggestions(combined);
  expect(smoothed.find(({ key }) => key === 3)?.advance).not.toBe(500);
  expect(smoothed.find(({ key }) => key === 3)?.advance).toBeLessThan(300);
  expect(smoothed.find(({ key }) => key === 3)?.tolerance).toBe(500);
  expect(smoothed.map(({ advance }) => advance)).not.toEqual(combined.map(({ advance }) => advance));
});

it("keeps a saved slider offset while auditioning the same source point on a newer warp", () => {
  const automatic = [{ score: 0, recording: .5 }, { score: 2, recording: 2 }, { score: 4, recording: 5 }];
  const target = sourceTimeAt(automatic, 2.2);
  const rendered = [{ score: 0, recording: .5 }, { score: 2, recording: target }, { score: 4, recording: 5 }];
  expect(warpPreviewDelta(automatic, rendered, 2, 200)).toBe(0);
  expect(warpPreviewDelta(automatic, rendered, 2, 400)).toBeCloseTo(.3 / 1.35);
  expect(warpPreviewDelta(automatic, rendered, 2, 0)).toBeLessThan(0);
});
