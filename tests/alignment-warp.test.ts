import { expect, it } from "vitest";
import { bestRecordingVersion, localWarpRecording, startWarpPins, warpPreviewDelta } from "../src/lib/score-timing";
import { scoreFeatures } from "../src/lib/client/alignment-features";
import { compareRecordingWarp, editableWarpAnchors, fitConstrainedWarp, smoothWarpHints, warpRecordingAt } from "../src/lib/client/alignment-warp";

it("keeps the automatic beginning pin when a recording start point is added", () => {
  const automatic = [
    { score: 0, recording: 0 },
    { score: 8, recording: 12.1 },
    { score: 20, recording: 24 },
    { score: 120, recording: 125 }
  ];
  const opening = { score: 8, recording: 12.1 };
  expect(startWarpPins(automatic, [], opening)).toEqual([
    automatic[0], automatic[1], automatic[3]
  ]);
  expect(startWarpPins(automatic, [{ score: 30, recording: 35 }], opening)[0]).toEqual(automatic[0]);
});

it("keeps first-measure and measure-5 local timing around the opening anchor", () => {
  const automatic = [
    { score: 0, recording: 0 },
    { score: 4, recording: 4.1 },
    { score: 8, recording: 8.2 },
    { score: 20, recording: 20.3 },
    { score: 40, recording: 40.4 },
    { score: 120, recording: 120.5 }
  ];
  const opening = { score: 8, recording: 9 };
  const targets = [
    { score: 1, recording: 1.15 },
    { score: 3, recording: 3.25 },
    { score: 8, recording: 9.15 },
    { score: 40, recording: 40.65 }
  ];
  const pins = startWarpPins(automatic, targets, opening);
  expect(pins).toContainEqual(targets[0]);
  expect(pins).toContainEqual(targets[1]);
  expect(pins).toContainEqual({ score: 8, recording: 9.15 });
  expect(pins).toContainEqual(targets[3]);
  expect(pins.filter(({ score }) => score === 8)).toHaveLength(1);

  const expected = scoreFeatures([{ pitch: 60, start: 0, end: 50000 }], 52);
  const map = fitConstrainedWarp(expected, expected, pins.slice(0, -1), 0, [
    { score: 2, recording: 2.5, tolerance: .15 },
    { score: 30, recording: 30.5, tolerance: .15 }
  ]);
  expect(map).not.toBeNull();
  for (const pin of pins.slice(0, -1)) expect(map).toContainEqual(pin);
});

it("uses the manual opening as the local slider baseline", () => {
  const automatic = [
    { score: 0, recording: 0 },
    { score: 8, recording: 12 },
    { score: 20, recording: 24 },
    { score: 40, recording: 44 }
  ];
  const opening = { score: 8, recording: 9 };
  expect(localWarpRecording(automatic, opening, 8, 0)).toBe(9);
  expect(localWarpRecording(automatic, opening, 8, 20)).toBe(9.02);
  expect(localWarpRecording(automatic, opening, 20, 20)).toBeCloseTo(22.145, 2);
  expect(localWarpRecording(automatic, undefined, 8, 20)).toBeCloseTo(12.02, 6);

  const rendered = [
    { score: 0, recording: 0 },
    { score: 8, recording: 9.02 },
    { score: 20, recording: 21.02 },
    { score: 40, recording: 44 }
  ];
  expect(warpPreviewDelta(automatic, rendered, 8, 20, opening)).toBeCloseTo(0, 6);
  const zeroRendered = [
    { score: 0, recording: 0 },
    { score: 8, recording: 9 },
    { score: 20, recording: 22.125 },
    { score: 40, recording: 44 }
  ];
  expect(warpPreviewDelta(automatic, zeroRendered, 8, 0, opening)).toBeCloseTo(0, 6);
});

it("selects an available 50% warp over a 36% original and favors simpler near-ties", () => {
  expect(bestRecordingVersion({ original: .36, speed: null, warp: .5 }, { speed: false, warp: true })).toBe("warp");
  expect(bestRecordingVersion({ original: .49, speed: null, warp: .5 }, { speed: false, warp: true })).toBe("original");
  expect(bestRecordingVersion({ original: .36, speed: null, warp: .5 }, { speed: false, warp: false })).toBe("original");
});

it("finds tempo drift and prefers a fixed offset for an in-time control", () => {
  const pitchSequence = [60, 67, 63, 72, 66, 75, 62, 70, 65, 69, 61, 71, 64, 74, 68, 73];
  const notes = pitchSequence.map((pitch, index) => ({ pitch, start: index * 1000, end: (index + 1) * 1000 }));
  const shifted = (rate: number) => scoreFeatures(notes.map(({ pitch, start, end }) => ({
    pitch, start: start * rate + 1200, end: end * rate + 1200
  })));
  const expected = scoreFeatures(notes);

  const corrected = compareRecordingWarp(expected, shifted(1.16));
  expect(corrected.preferred).toBe("speed");
  expect(corrected.speed).not.toBeNull();
  expect(corrected.speed![0].recording).toBeCloseTo(1.2, 0);
  expect(corrected.speed!.at(-1)!.recording).toBeCloseTo(19.76, 0);
  const control = compareRecordingWarp(expected, shifted(1));
  expect(control.preferred).toBe("original");
  expect(control.speed).toBeNull();
  expect(control.warp).toBeNull();
  const baseline = compareRecordingWarp(expected, shifted(1), true, 1200);
  expect(baseline.originalFit).toBeCloseTo(control.originalFit!, 6);
  expect(baseline.preferred).toBe("original");
  expect(compareRecordingWarp(expected, shifted(1), false, 0).originalFit!).toBeLessThan(baseline.originalFit!);
});

it("follows a local change in tempo and returns to the original pace", () => {
  const pitches = [60, 67, 63, 72, 66, 75, 62, 70, 65, 69, 61, 71, 64, 74, 68, 73];
  const notes = Array.from({ length: 64 }, (_, index) => ({
    pitch: pitches[(index * 7 + Math.floor(index / pitches.length)) % pitches.length],
    start: index * 500, end: index * 500 + 430
  }));
  const stretch = (time: number) => time + 900 + Math.max(0, 900 - Math.abs(time - 16000) * .225);
  const alignment = compareRecordingWarp(scoreFeatures(notes), scoreFeatures(notes.map(({ pitch, start, end }) => ({
    pitch, start: stretch(start), end: stretch(end)
  }))));
  expect(alignment.preferred).toBe("warp");
  const map = alignment.warp;
  expect(alignment.warpFit!).toBeGreaterThan(alignment.originalFit!);
  expect(map?.length).toBeGreaterThan(2);
  expect(editableWarpAnchors(map!, map!, alignment.localFits).some(({ fit }) => fit !== null)).toBe(true);
  for (const time of [8000, 16000, 24000]) {
    const right = map!.findIndex((point) => point.score >= time / 1000);
    const [a, b] = [map![right - 1], map![right]];
    const aligned = a.recording + (b.recording - a.recording) * (time / 1000 - a.score) / (b.score - a.score);
    expect(Math.abs(aligned - stretch(time) / 1000)).toBeLessThan(.25);
  }
});

it("keeps local edits within the tempo limits of both neighboring intervals", () => {
  const automatic = [{ score: 0, recording: 1 }, { score: 4, recording: 5 }, { score: 8, recording: 9 }];
  const edited = [automatic[0], { score: 4, recording: 5.4 }, automatic[2]];
  const [anchor] = editableWarpAnchors(automatic, edited, [null, .4, null]);
  expect(anchor).toMatchObject({ index: 1, recording: 5.4, automatic: 5, fit: .4 });
  expect(anchor.min).toBeCloseTo(3.6);
  expect(anchor.max).toBeCloseTo(6.4);
  expect(warpRecordingAt(edited, 4.5)).toBeCloseTo(5.85);
  expect(warpRecordingAt(edited, 3.5)).toBeCloseTo(4.85);
});

it("improves a local timing error from the original playback offset", () => {
  const notes = Array.from({ length: 48 }, (_, index) => ({
    pitch: 55 + (index * 13 + Math.floor(index / 5)) % 27,
    start: index * 500, end: index * 500 + 430
  }));
  const stretch = (time: number) => time + 500 + Math.max(0, 650 - Math.abs(time - 8000) * .16);
  const alignment = compareRecordingWarp(scoreFeatures(notes), scoreFeatures(notes.map(({ pitch, start, end }) => ({
    pitch, start: stretch(start), end: stretch(end)
  }))), true, 500);
  expect(alignment.warpFit!).toBeGreaterThan(alignment.originalFit! + .02);
  expect(alignment.warp).not.toBeNull();
  expect(Math.abs(warpRecordingAt(alignment.warp!, 8) - stretch(8000) / 1000)).toBeLessThan(.25);
});

it("keeps steady playback when a short timing error would cause a sharp speed reversal", () => {
  const notes = Array.from({ length: 48 }, (_, index) => ({
    pitch: 55 + (index * 13 + Math.floor(index / 5)) % 27,
    start: index * 500, end: index * 500 + 430
  }));
  const shift = (time: number) => time + 500 + Math.max(0, 850 - Math.abs(time - 7700) * 850 / 3000);
  const observed = scoreFeatures(notes.map(({ pitch, start, end }) => ({
    pitch, start: shift(start), end: shift(end)
  })));
  const alignment = compareRecordingWarp(scoreFeatures(notes), observed, true, 500);
  expect(alignment.preferred).toBe("original");
  expect(alignment.warp).not.toBeNull();
  const map = alignment.warp!;
  const rates = map.slice(1).map((right, index) => {
    const left = map[index];
    return (right.recording - left.recording) / (right.score - left.score);
  });
  expect(Math.max(...rates) - Math.min(...rates)).toBeLessThan(.23);
});

it("aligns phrase entrances after rests when sustained notes overlap at the original offset", () => {
  const notes = Array.from({ length: 10 }, (_, index) => ({
    pitch: 60 + (index * 7) % 17, start: index * 4000, end: index * 4000 + 3000
  }));
  const entranceDelay = (index: number) => index >= 3 && index <= 6 ? 400 : 0;
  const observed = scoreFeatures(notes.map(({ pitch, start, end }, index) => ({
    pitch, start: start + 1000 + entranceDelay(index), end: end + 1000
  })));
  const { warp } = compareRecordingWarp(scoreFeatures(notes), observed, true, 1000);
  expect(warp).not.toBeNull();
  for (const index of [3, 4, 5, 6]) {
    const time = notes[index].start / 1000;
    expect(Math.abs(warpRecordingAt(warp!, time) - (time + 1.4))).toBeLessThan(.25);
  }
});

it("refits intervening notes while passing through exact user timing points", () => {
  const notes = Array.from({ length: 32 }, (_, i) => ({
    pitch: 55 + (i * 13 + Math.floor(i / 5)) % 27, start: i * 500, end: i * 500 + 430
  }));
  const stretch = (time: number) => time + 500 + 600 * Math.sin(time / 16000 * 2 * Math.PI) ** 2;
  const expected = scoreFeatures(notes, 20);
  const observed = scoreFeatures(notes.map(({ pitch, start, end }) => ({ pitch, start: stretch(start), end: stretch(end) })), 20);
  const pins = [{ score: 0, recording: .5 }, { score: 8, recording: 8.53 }, { score: 16, recording: 16.5 }];
  const map = fitConstrainedWarp(expected, observed, pins);
  expect(map).not.toBeNull();
  for (const point of pins) expect(map).toContainEqual(point);
  expect(warpRecordingAt(map!, 4)).toBeGreaterThan(4.8);
  expect(warpRecordingAt(map!, 12)).toBeGreaterThan(12.8);
  expect(fitConstrainedWarp(expected, observed, [pins[0], { score: 1, recording: 4 }])).toBeNull();
});

it("uses tap guidance with a tolerance instead of forcing the tapped time", () => {
  const expected = scoreFeatures([{ pitch: 60, start: 0, end: 16000 }], 17);
  const observed = scoreFeatures([{ pitch: 60, start: 0, end: 16000 }], 17);
  const pins = [{ score: 0, recording: 0 }, { score: 16, recording: 16 }];
  const hints = [7.4, 8, 8.6].map((score) => ({ score, recording: score + .55, tolerance: .15 }));
  const unguided = fitConstrainedWarp(expected, observed, pins)!;
  const guided = fitConstrainedWarp(expected, observed, pins, 0, hints)!;
  expect(warpRecordingAt(guided, 8)).toBeGreaterThan(warpRecordingAt(unguided, 8));
  expect(warpRecordingAt(guided, 8)).not.toBeCloseTo(8.55, 2);
  const pinned = fitConstrainedWarp(expected, observed, [pins[0], { score: 8, recording: 8 }, pins[1]], 0, hints)!;
  expect(warpRecordingAt(pinned, 8)).toBe(8);
});

it("smooths noisy tap hints and reduces local warp erraticness", () => {
  const notes = Array.from({ length: 40 }, (_, index) => ({
    pitch: 60 + (index * 5) % 12, start: index * 400, end: index * 400 + 330
  }));
  const score = scoreFeatures(notes, 20);
  const observed = scoreFeatures(notes, 20);
  const pins = [{ score: 0, recording: 0 }, { score: 16, recording: 16 }];
  const hints = [
    { score: 4, recording: 4.48, tolerance: .35 },
    { score: 6, recording: 6.05, tolerance: .35 },
    { score: 8, recording: 8.70, tolerance: .35 },
    { key: 9, score: 10, recording: 10.12, tolerance: .35 },
    { score: 12, recording: 12.55, tolerance: .35 }
  ].map(({ key: _key, ...hint }) => hint);
  const unguided = fitConstrainedWarp(score, observed, pins)!;
  const guided = fitConstrainedWarp(score, observed, pins, 0, smoothWarpHints(hints))!;

  expect(warpRecordingAt(guided, 8)).toBeGreaterThan(warpRecordingAt(unguided, 8) + .02);
  expect(warpRecordingAt(guided, 8)).toBeLessThan(8.55);
  const guidanceFit = smoothWarpHints(hints);
  expect(guidanceFit[2].recording).toBeLessThan(hints[2].recording);
  const erratic = (map: typeof guided) => map.slice(1).reduce((maximum, point, index) => {
    const previous = map[index];
    const before = (point.recording - previous.recording) / (point.score - previous.score);
    const next = map[index + 2];
    if (!next) return maximum;
    const following = (next.recording - point.recording) / (next.score - point.score);
    return Math.max(maximum, Math.abs(following - before));
  }, 0);
  expect(erratic(guided)).toBeLessThanOrEqual(erratic(unguided) + .05);
});

it("keeps a consistent half-beat tap correction in the rendered map between sampled frames", () => {
  const notes = Array.from({ length: 28 }, (_, index) => ({
    pitch: 60 + (index * 7) % 12, start: index * 500, end: index * 500 + 390
  }));
  const score = scoreFeatures(notes);
  const pins = [{ score: 0, recording: 0 }, { score: 10, recording: 10 }, { score: 14, recording: 14 }];
  const hints = [3.5, 5.5, 7.5].map((time) => ({ score: time, recording: time + .25, tolerance: .15 }));
  const map = fitConstrainedWarp(score, score, pins, 0, hints)!;
  for (const { score, recording } of hints) {
    const mapped = warpRecordingAt(map, score);
    expect(Math.abs(mapped - recording)).toBeLessThan(.12);
    expect(mapped).not.toBe(recording);
  }
  expect(Math.abs(warpRecordingAt(map, 4.5) - 4.75)).toBeLessThan(.12);
  for (const pin of pins) expect(warpRecordingAt(map, pin.score)).toBe(pin.recording);
});

it("widens the search around the overall speed for a larger local tempo change", () => {
  const notes = Array.from({ length: 240 }, (_, index) => ({
    pitch: 55 + ((index * 19 ^ index * index * 7) >>> 0) % 29,
    start: index * 500, end: index * 500 + 430
  }));
  const stretch = (time: number) => 1200 + time * 1.08 + Math.max(0, 4500 - Math.abs(time - 40000) * .28);
  const map = compareRecordingWarp(scoreFeatures(notes, 150), scoreFeatures(notes.map(({ pitch, start, end }) => ({
    pitch, start: stretch(start), end: stretch(end)
  })), 150)).warp;
  const peak = map?.find(({ score }) => score === 40);
  expect(peak).toBeDefined();
  expect(Math.abs(peak!.recording - stretch(40000) / 1000)).toBeLessThan(.45);
});
