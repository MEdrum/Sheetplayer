import { expect, it } from "vitest";
import { DriftTempo, RecordingSync, recordingFadeSeconds } from "../src/lib/client/recording-sync";

it("keeps the stream running through jitter, small offsets, and brief stalls", () => {
  const sync = new RecordingSync();
  for (let i = 0; i < 80; i++) {
    const error = i % 12 < 3 ? 0.32 : i % 2 ? -0.07 : 0.12;
    expect(sync.update(i / 10, error, i % 12 !== 1, true, false)).toBeUndefined();
    expect(sync.quiet).toBe(false);
  }
});

it("fades before seeking, stays quiet through buffering, and rate-limits recovery", () => {
  const sync = new RecordingSync();
  expect(sync.update(0, 0.3, true, true, false)).toBeUndefined();
  expect(sync.update(1.3, 0.3, true, true, false)).toBe("fade");
  expect(sync.quiet).toBe(true);
  expect(sync.update(1.31, 0.3, true, true, false)).toBeUndefined();
  expect(sync.update(1.3 + recordingFadeSeconds, 0.3, true, false, false)).toBe("seek");
  expect(sync.update(1.6, 0.3, false, false, false)).toBeUndefined();
  expect(sync.quiet).toBe(true);
  expect(sync.update(1.8, 0.01, true, false, false)).toBeUndefined();
  expect(sync.quiet).toBe(false);
  expect(sync.update(2, 0.3, true, true, false)).toBeUndefined();
  expect(sync.update(8, 0.3, true, true, false)).toBeUndefined();
  expect(sync.quiet).toBe(false);
  expect(sync.update(9.5, 0.3, true, true, false)).toBeUndefined();
  expect(sync.update(11, 0.3, true, true, false)).toBe("fade");
});

it("honors deliberate jumps during recovery cooldown and cues quiet streams directly", () => {
  const sync = new RecordingSync();
  expect(sync.update(0, 0.8, true, false, true)).toBe("seek");
  expect(sync.update(0.1, 0, true, false, false)).toBeUndefined();
  expect(sync.update(0.2, 1, true, true, true)).toBe("fade");
  expect(sync.update(0.3, 1, true, false, false)).toBe("seek");
});

it("corrects steady drift with a bounded speed change and ignores jitter while correcting", () => {
  const tempo = new DriftTempo();
  expect(tempo.update(0, .13)).toBe(1);
  expect(tempo.update(1.3, .12)).toBeCloseTo(1.015);
  expect(tempo.update(1.5, .01)).toBeCloseTo(1.015);
  expect(tempo.update(2.4, .02)).toBe(1);
  expect(tempo.update(2.5, -.11)).toBe(1);
  expect(tempo.update(3.9, -.12)).toBe(1);
  expect(tempo.update(5, -.12)).toBeCloseTo(.985);
});
