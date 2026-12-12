import { expect, it } from "vitest";
import { correlateAttacks } from "../src/lib/client/audio-alignment";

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
