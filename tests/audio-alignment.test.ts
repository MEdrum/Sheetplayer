import { expect, it } from "vitest";
import { correlateAttacks, recordingGain } from "../src/lib/client/audio-alignment";

it("returns the advance in milliseconds and rejects an ambiguous match", () => {
  const synth = new Float32Array(400);
  const audio = new Float32Array(400);
  for (const [index, strength] of [[11, 0.6], [46, 1], [92, 0.8], [170, 1.1]]) {
    synth[index] = strength;
    audio[index + 21] = strength;
  }
  expect(correlateAttacks(synth, audio)).toBe(420);
  expect(correlateAttacks(audio, synth)).toBe(-420);
  expect(() => correlateAttacks(synth, new Float32Array(400))).toThrow(/No clear timing match/);
});

it("balances quiet and loud recordings while leaving silence alone", () => {
  function recording(level: number) {
    return {
      sampleRate: 8000, numberOfChannels: 1,
      getChannelData: () => Float32Array.of(0, level, -level, 0)
    };
  }
  expect(recordingGain(recording(0.07))).toBeCloseTo(2);
  expect(recordingGain(recording(0.28))).toBeCloseTo(0.5);
  expect(recordingGain(recording(0))).toBe(1);
});
