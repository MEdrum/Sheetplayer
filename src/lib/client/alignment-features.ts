import { AlignmentFFT } from "./alignment-fft";

export const alignmentRate = 8000;
export const alignmentFrameMs = 10;
export const alignmentSeconds = 180;
export const alignmentSearchSeconds = 15;
const firstPitch = 28;
const lastPitch = 96;
const pitches = lastPitch - firstPitch + 1;

export type AlignmentNote = { pitch: number; start: number; end: number };
export type PitchFeatures = { activity: Float32Array[]; onsets: Float32Array[]; frames: number;
  fundamentals?: { pitches: Float32Array[]; strengths: Float32Array[]; loudness: Float32Array } };

function features(frames: number): PitchFeatures {
  const channels = () => Array.from({ length: pitches }, () => new Float32Array(frames));
  return { activity: channels(), onsets: channels(), frames };
}

export function scoreFeatures(notes: readonly AlignmentNote[], maxSeconds = alignmentSeconds): PitchFeatures {
  const frames = Math.min(maxSeconds * 1000 / alignmentFrameMs,
    Math.ceil(notes.reduce((end, note) => Math.max(end, note.end), 0) / alignmentFrameMs));
  const result = features(frames);
  for (const { pitch, start, end } of notes) {
    const channel = pitch - firstPitch;
    if (!result.activity[channel] || end <= start) continue;
    const onset = Math.round(start / alignmentFrameMs);
    if (onset >= frames) continue;
    result.activity[channel].fill(1, Math.max(0, onset), Math.max(onset + 1, Math.ceil(end / alignmentFrameMs)));
    for (let j = -2; j <= 2; j++) {
      if (onset + j >= 0 && onset + j < frames) result.onsets[channel][onset + j] = 1 - Math.abs(j) / 3;
    }
  }
  for (let frame = 0; frame < frames; frame++) {
    let count = 0;
    for (const channel of result.activity) count += channel[frame];
    if (count > 1) for (const channel of result.activity) channel[frame] /= Math.sqrt(count);
  }
  return result;
}

const hop = alignmentRate * alignmentFrameMs / 1000;
const windowSize = 1024;
const spectrumSize = 2048;
const harmonics = [1, 0.65, 0.45, 0.25];
const hann = Float64Array.from({ length: windowSize }, (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / windowSize));

type Peak = { frequency: number; amplitude: number };
type Candidate = {
  pitch: number;
  partials: Array<{ index: number; weight: number }>;
  required: number[];
};

function candidatesFor(peaks: Peak[]): Candidate[] {
  const closePeak = (frequency: number) => peaks.findIndex((peak) => Math.abs(peak.frequency / frequency - 1) < 0.027);
  const fundamentals = peaks.map(({ frequency }, index) => ({ frequency, required: [index] }));
  for (const [second, { frequency }] of peaks.entries()) {
    // A second and third harmonic can identify a missing fundamental.
    const third = closePeak(frequency * 1.5);
    if (third >= 0 && closePeak(frequency / 2) < 0) fundamentals.push({ frequency: frequency / 2, required: [second, third] });
  }
  return fundamentals.flatMap(({ frequency, required }) => {
    const pitch = 69 + 12 * Math.log2(frequency / 440);
    if (pitch < firstPitch - 0.5 || pitch > lastPitch + 0.5) return [];
    const partials = harmonics.flatMap((weight, harmonic) => {
      const index = closePeak(frequency * (harmonic + 1));
      return index < 0 ? [] : [{ index, weight }];
    });
    return [{ pitch, partials, required }];
  });
}

function spectralPeaks(magnitude: Float64Array): Peak[] {
  let maximum = 0, sum = 0;
  for (let i = 10; i < magnitude.length - 1; i++) {
    maximum = Math.max(maximum, magnitude[i]);
    sum += magnitude[i];
  }
  const threshold = Math.max(0.045 * maximum, 4 * sum / magnitude.length);
  const peaks: Peak[] = [];
  for (let i = 10; i < magnitude.length - 1; i++) {
    const center = magnitude[i];
    if (center <= threshold || center < magnitude[i - 1] || center <= magnitude[i + 1]) continue;
    const left = Math.log(magnitude[i - 1] + 1e-12);
    const right = Math.log(magnitude[i + 1] + 1e-12);
    const middle = Math.log(center);
    const curvature = left - 2 * middle + right;
    const fraction = curvature < 0 ? Math.max(-0.5, Math.min(0.5, (left - right) / (2 * curvature))) : 0;
    peaks.push({ frequency: (i + fraction) * alignmentRate / spectrumSize, amplitude: center });
  }
  return peaks.sort((a, b) => b.amplitude - a.amplitude).slice(0, 24);
}

export function recordingFeatures(channels: readonly Float32Array[], maxSeconds = alignmentSeconds + alignmentSearchSeconds,
    frameStride = 1): PitchFeatures {
  const step = hop * frameStride;
  const frames = Math.min(Math.ceil((channels[0]?.length ?? 0) / step),
    Math.floor(maxSeconds * 1000 / (alignmentFrameMs * frameStride)));
  const result = features(frames);
  if (frameStride === 1) result.fundamentals = {
    pitches: Array.from({ length: 6 }, () => new Float32Array(frames)),
    strengths: Array.from({ length: 6 }, () => new Float32Array(frames)), loudness: new Float32Array(frames)
  };
  const fft = new AlignmentFFT(spectrumSize);
  const real = new Float64Array(spectrumSize);
  const imaginary = new Float64Array(spectrumSize);
  const magnitude = new Float64Array(spectrumSize / 2);
  const framePeaks = new Float64Array(frames);
  let strongest = 0;
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * step - windowSize / 2;
    magnitude.fill(0);
    for (const samples of channels) {
      real.fill(0); imaginary.fill(0);
      let energy = 0;
      for (let i = 0; i < windowSize; i++) {
        const sample = samples[start + i] ?? 0;
        real[i] = sample * hann[i];
        energy += real[i] ** 2;
      }
      if (energy < 0.00005) continue;
      fft.transform(real, imaginary);
      for (let i = 10; i < magnitude.length; i++) magnitude[i] += Math.sqrt(real[i] ** 2 + imaginary[i] ** 2);
    }
    const peaks = spectralPeaks(magnitude);
    if (!peaks.length) continue;
    framePeaks[frame] = peaks[0].amplitude;
    strongest = Math.max(strongest, framePeaks[frame]);
    const residual = peaks.map(({ amplitude }) => amplitude);
    const candidates = candidatesFor(peaks);
    for (let voice = 0; voice < 6; voice++) {
      let best: Candidate | undefined, strength = 0;
      for (const candidate of candidates) {
        if (candidate.required.some((index) => residual[index] < peaks[0].amplitude * 0.12)) continue;
        const score = candidate.partials.reduce((sum, { index, weight }) => sum + residual[index] * weight, 0);
        if (score > strength) { best = candidate; strength = score; }
      }
      if (!best) break;
      // Retain simultaneous fundamentals; consume the matched harmonics so they are not counted as extra singers.
      for (const { index } of best.partials) residual[index] = 0;
      const nearest = Math.round(best.pitch);
      if (nearest < firstPitch || nearest > lastPitch) continue;
      const salience = Math.sqrt(strength / peaks[0].amplitude);
      if (result.fundamentals) {
        result.fundamentals.pitches[voice][frame] = best.pitch;
        result.fundamentals.strengths[voice][frame] = salience;
      }
      const neighbor = nearest + Math.sign(best.pitch - nearest);
      const spread = Math.abs(best.pitch - nearest);
      result.activity[nearest - firstPitch][frame] += salience * (1 - 0.5 * spread);
      if (neighbor >= firstPitch && neighbor <= lastPitch && neighbor !== nearest) {
        result.activity[neighbor - firstPitch][frame] += salience * 0.5 * spread;
      }
    }
    let energy = 0;
    for (const channel of result.activity) energy += channel[frame] ** 2;
    if (energy > 0) for (const channel of result.activity) channel[frame] /= Math.sqrt(energy);
  }
  if (frameStride > 1) return result;
  const loudness = result.fundamentals!.loudness;
  // Preserve the rising edge of each note without making the score match depend
  // on the singer's overall loudness. A centered window sees weak signal before an onset.
  for (let frame = 0; frame < frames; frame++) {
    let localPeak = 0;
    for (let i = Math.max(0, frame - 7); i <= Math.min(frames - 1, frame + 7); i++) {
      localPeak = Math.max(localPeak, framePeaks[i]);
    }
    const weight = framePeaks[frame] > strongest * 0.02 ? Math.min(1, framePeaks[frame] / (localPeak * 0.75)) : 0;
    loudness[frame] = weight;
    if (weight !== 1) for (const channel of result.activity) channel[frame] *= weight;
  }
  fillOnsets(result);
  return result;
}

function fillOnsets(result: PitchFeatures) {
  for (let pitch = 0; pitch < pitches; pitch++) {
    const channel = result.activity[pitch], onset = result.onsets[pitch];
    for (let frame = 2; frame + 1 < result.frames; frame++) {
      onset[frame] = Math.max(0, (channel[frame] + channel[frame + 1] - channel[frame - 1] - channel[frame - 2]) / 2);
    }
  }
}

/** Re-bin measured fundamentals for analysis only. The original waveform stays intact. */
export function retuneFeatures(input: PitchFeatures, cents: (time: number) => number) {
  if (!input.fundamentals) return input;
  const result = features(input.frames);
  const { pitches: measured, strengths, loudness } = input.fundamentals;
  for (let frame = 0; frame < input.frames; frame++) {
    if (!loudness[frame]) continue;
    const shift = cents(frame * alignmentFrameMs / 1000) / 100;
    if (!shift) {
      input.activity.forEach((channel, pitch) => { result.activity[pitch][frame] = channel[frame]; });
      continue;
    }
    for (let voice = 0; voice < measured.length; voice++) {
      const pitch = measured[voice][frame] + shift;
      const nearest = Math.round(pitch);
      const channel = result.activity[nearest - firstPitch];
      if (!channel || !strengths[voice][frame]) continue;
      const spread = Math.abs(pitch - nearest) / 2;
      channel[frame] += strengths[voice][frame] * (1 - spread);
      const neighbor = result.activity[nearest - firstPitch + Math.sign(pitch - nearest)];
      if (spread && neighbor) neighbor[frame] += strengths[voice][frame] * spread;
    }
    const norm = Math.sqrt(result.activity.reduce((sum, channel) => sum + channel[frame] ** 2, 0));
    if (norm) for (const channel of result.activity) channel[frame] *= loudness[frame] / norm;
  }
  fillOnsets(result);
  return result;
}

export function featurePitch(channel: number) { return firstPitch + channel; }
