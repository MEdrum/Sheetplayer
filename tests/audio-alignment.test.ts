import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { importer, midi } from "@coderline/alphatab";
import { alignmentRate, recordingFeatures, scoreFeatures, type AlignmentNote } from "../src/lib/client/alignment-features";
import { matchPitchFeatures } from "../src/lib/client/alignment-match";
import { alignmentNotes } from "../src/lib/client/alignment-score";
import { recordingGain } from "../src/lib/client/recording-gain";

const melody = [55, 62, 57, 64, 59, 67, 55, 60, 65, 58, 64, 56, 61, 66, 63, 54, 60, 55, 66, 58];
const notes: AlignmentNote[] = [];
let time = 1700;
for (let index = 0; index < melody.length; index++) {
  const duration = [400, 680, 510, 300, 740][index % 5];
  notes.push({ pitch: melody[index], start: time, end: time + duration });
  time += duration + [190, 110, 340, 90][index % 4];
}

function singing(reference: AlignmentNote[], offset: number, drift = 0, missingFundamental = false) {
  const samples = new Float32Array(Math.ceil((Math.max(...reference.map(({ end }) => end)) * (1 + drift) + 2300) * alignmentRate / 1000));
  let seed = 41;
  for (let i = 0; i < samples.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    samples[i] = (seed / 2 ** 32 - 0.5) * 0.018;
  }
  for (const note of reference) {
    const start = note.start * (1 + drift) + offset;
    const end = note.end * (1 + drift) + offset;
    const hz = 440 * 2 ** ((note.pitch - 69) / 12);
    let phase = 0;
    for (let i = Math.max(0, Math.ceil(start * alignmentRate / 1000)); i < Math.min(samples.length, end * alignmentRate / 1000); i++) {
      const elapsed = i / alignmentRate * 1000 - start;
      const vibrato = 0.023 * Math.sin(elapsed / 26) + 0.009;
      phase += 2 * Math.PI * hz * (1 + vibrato) / alignmentRate;
      const gain = Math.min(1, elapsed / 22, (end - start - elapsed) / 40);
      samples[i] += 0.19 * gain * (missingFundamental ? Math.sin(2 * phase) + 0.94 * Math.sin(3 * phase) : Math.sin(phase) + 0.73 * Math.sin(2 * phase) + 0.42 * Math.sin(3 * phase));
    }
  }
  return samples;
}

it("matches a non-frame-aligned positive offset for noisy singing with vibrato", () => {
  const result = matchPitchFeatures(scoreFeatures(notes), recordingFeatures([singing(notes, 237)]));
  expect(result.status).toBe("matched");
  expect(Math.abs(result.offsetMs! - 237)).toBeLessThan(15);
  expect(result.segments).toBeGreaterThanOrEqual(3);
  expect(result.deviationMs).toBeLessThan(15);
  expect(result.reliability).toBeGreaterThan(0.5);
});

it("matches a shorter polyphonic recording with a negative offset", () => {
  const harmony = notes.flatMap((note, i) => [note, { ...note, pitch: note.pitch + (i % 3 === 0 ? 7 : 4) }]);
  const samples = singing(harmony, -373).subarray(0, 10 * alignmentRate);
  const result = matchPitchFeatures(scoreFeatures(harmony), recordingFeatures([samples]));
  expect(result.status).toBe("matched");
  expect(Math.abs(result.offsetMs! + 373)).toBeLessThan(15);
});

it("rejects equally plausible repetitions even with substantial overlap", () => {
  const phrase = notes.slice(0, 6);
  const repeated = [...phrase, ...phrase.map((note) => ({ ...note, start: note.start + 7000, end: note.end + 7000 }))];
  const result = matchPitchFeatures(scoreFeatures(repeated), scoreFeatures(phrase));
  expect(result).toMatchObject({ status: "ambiguous", offsetMs: null });
});

it("reports changing segment offsets instead of applying a constant correction", () => {
  const result = matchPitchFeatures(scoreFeatures(notes), recordingFeatures([singing(notes, 80, 0.014)]));
  expect(result.status).toBe("drift");
  expect(result.offsetMs).toBeNull();
  expect(result.driftMs).toBeGreaterThan(85);
});

it("rejects silence and insufficient overlap", () => {
  const result = matchPitchFeatures(scoreFeatures(notes), recordingFeatures([new Float32Array(alignmentRate * 3)]));
  expect(result).toMatchObject({ status: "insufficient", offsetMs: null, segments: 0 });
});

it("extracts timed polyphonic note events from MusicXML through the common playback model", () => {
  const xml = readFileSync(new URL("./fixtures/warmup.musicxml", import.meta.url));
  const score = importer.ScoreLoader.loadScoreFromBytes(xml);
  const events = alignmentNotes(midi.MidiFileGenerator, score, [0, 1]);
  expect(events.filter(({ start }) => start === 0).map(({ pitch }) => pitch)).toEqual([72, 64]);
  expect(events.some(({ start }) => start === 2000)).toBe(true);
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

it("can use second and third harmonics when the fundamental is missing", () => {
  const result = matchPitchFeatures(scoreFeatures(notes), recordingFeatures([singing(notes, 153, 0, true)]));
  expect(result.status).toBe("matched");
  expect(Math.abs(result.offsetMs! - 153)).toBeLessThan(20);
});

it("keeps the common offset when one phrase is an outlier", () => {
  const latePhrase = notes.map((note, i) => i >= 7 && i < 10
    ? { ...note, start: note.start + 180, end: note.end + 180 } : note);
  const result = matchPitchFeatures(scoreFeatures(notes), recordingFeatures([singing(latePhrase, 197)]));
  expect(result.status).toBe("matched");
  expect(Math.abs(result.offsetMs! - 197)).toBeLessThan(25);
});
