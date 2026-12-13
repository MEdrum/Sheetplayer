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

it("uses the note contour to resolve two equally plausible attack matches", () => {
  const synth = new Float32Array(150);
  const recording = new Float32Array(360);
  const notes = new Uint8Array(synth.length);
  const recordingNotes = new Uint8Array(recording.length);
  for (const [index, note] of [[5, 65], [32, 69], [64, 67], [94, 72]]) {
    synth[index] = 1;
    recording[index + 2] = recording[index + 160] = 1;
    notes.fill(note, index, index + 18);
    recordingNotes.fill(note, index + 2, index + 20);
    recordingNotes.fill(note + 2, index + 160, index + 178);
  }
  expect(() => correlateAttacks(synth, recording)).toThrow(/No clear timing match/);
  expect(correlateAttacks(synth, recording, notes, recordingNotes)).toBe(40);
});

it("aligns a sung contour with detuned and octave-shifted frames when attacks are weak", () => {
  const synth = new Float32Array(170);
  const audio = new Float32Array(370);
  const notes = new Uint8Array(synth.length);
  const sung = new Uint8Array(audio.length);
  for (const [index, note, deviation] of [[5, 65, 1], [41, 69, 0], [79, 67, 12], [118, 72, -1]]) {
    notes.fill(note, index, index + 18);
    sung.fill(note + deviation, index + 12, index + 30);
    synth[index] = 1;
  }
  expect(correlateAttacks(synth, audio, notes, sung)).toBe(240);
});
