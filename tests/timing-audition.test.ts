import { expect, it } from "vitest";
import { midiPrerollSeconds } from "../src/lib/client/background-listening";
import { auditionBuffer, auditionTime } from "../src/lib/client/timing-audition";
import type { WarpAnchor } from "../src/lib/score-timing";

it("accounts for AlphaTab's inserted MIDI preroll at its initial tempo", () => {
  expect(midiPrerollSeconds(480, 960)).toBe(.25);
  expect(midiPrerollSeconds(240, 480)).toBe(.25);
  expect(midiPrerollSeconds(0, 960)).toBe(0);
});
const point: WarpAnchor = {
  index: 1, score: 2, recording: 2, automatic: 2, fit: null,
  min: 1, max: 3, affectedFrom: 1, affectedTo: 3
};

it("shifts the selected timing point and keeps the surrounding audio fixed", () => {
  expect(auditionTime(.8, point, .25)).toBe(.8);
  expect(auditionTime(2, point, .25)).toBe(2.25);
  expect(auditionTime(3.2, point, .25)).toBe(3.2);
});

it("auditions an offset with unchanged context and approximately unchanged pitch", () => {
  const createBuffer = (numberOfChannels: number, length: number, sampleRate: number) => {
    const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return { numberOfChannels, length, sampleRate, getChannelData: (index: number) => data[index] } as AudioBuffer;
  };
  const rate = 22050;
  const input = createBuffer(1, rate * 4, rate);
  const original = input.getChannelData(0);
  for (let i = 0; i < original.length; i++) original[i] = Math.sin(i * 2 * Math.PI * 220 / rate);
  const preview = auditionBuffer({ createBuffer } as BaseAudioContext, input, 0, point, .35).getChannelData(0);
  expect(preview.slice(0, rate)).toEqual(original.slice(0, rate));
  expect(preview.slice(rate * 3)).toEqual(original.slice(rate * 3));
  let cycles = 0;
  for (let i = rate * 1.5 | 0; i < rate * 2.5; i++) if (preview[i - 1] < 0 && preview[i] >= 0) cycles++;
  expect(Math.abs(cycles - 220)).toBeLessThan(8);
});
