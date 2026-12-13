import { AlignmentFFT, fftSize } from "./alignment-fft";
import { alignmentFrameMs, alignmentSearchSeconds, type PitchFeatures } from "./alignment-features";

export type AlignmentResult = {
  offsetMs: number | null;
  reliability: number;
  deviationMs: number | null;
  driftMs: number | null;
  segments: number;
  status: "matched" | "insufficient" | "ambiguous" | "drift";
};

const maxLag = alignmentSearchSeconds * 1000 / alignmentFrameMs;

function energyPrefix(channels: Float32Array[], frames: number) {
  const sums = new Float64Array(frames + 1);
  for (const channel of channels) for (let i = 0; i < frames; i++) sums[i + 1] += channel[i] ** 2;
  for (let i = 1; i < sums.length; i++) sums[i] += sums[i - 1];
  return sums;
}

/** Sum per-pitch linear correlations in the frequency domain, then transform back once. */
function correlate(reference: PitchFeatures, recording: PitchFeatures) {
  const size = fftSize(reference.frames + recording.frames - 1);
  const fft = new AlignmentFFT(size);
  const a = new Float64Array(size), ai = new Float64Array(size);
  const b = new Float64Array(size), bi = new Float64Array(size);
  const sum = new Float64Array(size), sumi = new Float64Array(size);
  for (let pitch = 0; pitch < reference.activity.length; pitch++) {
    const expected = reference.activity[pitch], heard = recording.activity[pitch];
    if (!expected.some(Boolean) || !heard.some(Boolean)) continue;
    a.fill(0); ai.fill(0); b.fill(0); bi.fill(0);
    a.set(expected); b.set(heard);
    fft.transform(a, ai);
    fft.transform(b, bi);
    for (let i = 0; i < size; i++) {
      sum[i] += a[i] * b[i] + ai[i] * bi[i];
      sumi[i] += a[i] * bi[i] - ai[i] * b[i];
    }
  }
  fft.transform(sum, sumi, true);
  return sum;
}

function interpolatedPeak(get: (position: number) => number, peak: number) {
  const left = get(peak - 1), middle = get(peak), right = get(peak + 1);
  const curvature = left - 2 * middle + right;
  if (!Number.isFinite(curvature) || curvature >= -1e-8 || left > middle || right > middle) return peak;
  return peak + Math.max(-0.5, Math.min(0.5, (left - right) / (2 * curvature)));
}

function bestBetween(get: (position: number) => number, first: number, last: number) {
  let lag = first;
  let score = -Infinity;
  for (let i = first; i <= last; i++) {
    const value = get(i);
    if (value > score) { lag = i; score = value; }
  }
  return { lag, score };
}

function localScore(reference: Float32Array[], recording: Float32Array[], start: number, end: number, lag: number) {
  let dot = 0, expectedEnergy = 0, heardEnergy = 0;
  const from = Math.max(start, -lag), to = Math.min(end, recording[0].length - lag);
  for (let pitch = 0; pitch < reference.length; pitch++) {
    const expected = reference[pitch], heard = recording[pitch];
    for (let i = from; i < to; i++) {
      const a = expected[i], b = heard[i + lag];
      dot += a * b;
      expectedEnergy += a ** 2;
      heardEnergy += b ** 2;
    }
  }
  return expectedEnergy && heardEnergy ? dot / Math.sqrt(expectedEnergy * heardEnergy) : 0;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function matchPitchFeatures(reference: PitchFeatures, recording: PitchFeatures): AlignmentResult {
  const empty: AlignmentResult = {
    offsetMs: null, reliability: 0, deviationMs: null, driftMs: null, segments: 0, status: "insufficient"
  };
  if (Math.min(reference.frames, recording.frames) < 150) return empty;
  const expected = energyPrefix(reference.activity, reference.frames);
  const heard = energyPrefix(recording.activity, recording.frames);
  const smallerEnergy = Math.min(expected[reference.frames], heard[recording.frames]);
  if (smallerEnergy < 75) return empty;
  const correlation = correlate(reference, recording);
  const first = Math.max(-maxLag, 150 - reference.frames);
  const last = Math.min(maxLag, recording.frames - 150);
  const global = (lag: number) => {
    if (lag < first || lag > last) return -Infinity;
    const start = Math.max(0, -lag), end = Math.min(reference.frames, recording.frames - lag);
    const a = expected[end] - expected[start], b = heard[end + lag] - heard[start + lag];
    const coverage = Math.min(a, b) / smallerEnergy;
    if (coverage < 0.55 || Math.min(a, b) < 75) return -Infinity;
    return correlation[(lag + correlation.length) % correlation.length] / Math.sqrt(a * b) * Math.sqrt(coverage);
  };
  const best = bestBetween(global, first, last);
  if (!Number.isFinite(best.score) || best.score < 0.3) return empty;
  const alternative = bestBetween((lag) => Math.abs(lag - best.lag) > 25 ? global(lag) : -Infinity, first, last);
  const margin = best.score - Math.max(0, alternative.score);
  const details = { ...empty, reliability: Math.min(1, best.score * Math.min(1, margin / 0.15)) };
  if (margin < 0.045 || best.lag === -maxLag || best.lag === maxLag) return { ...details, status: "ambiguous" };

  const start = Math.max(0, -best.lag), end = Math.min(reference.frames, recording.frames - best.lag);
  let attacks = 0, lastAttack = -Infinity;
  for (let frame = start; frame < end; frame++) {
    if (frame - lastAttack >= 7 && reference.onsets.some((channel) => channel[frame] >= 0.99)) {
      attacks++;
      lastAttack = frame;
    }
  }
  if (attacks < 3) return { ...details, status: "insufficient" };
  const onset = (lag: number) => localScore(reference.onsets, recording.onsets, start, end, lag);
  const combined = (lag: number) => 0.78 * global(lag) + 0.22 * onset(lag);
  const refined = bestBetween(combined, Math.max(first, best.lag - 8), Math.min(last, best.lag + 8));
  const result = interpolatedPeak(combined, refined.lag);

  const local: { center: number; lag: number }[] = [];
  const count = Math.min(6, Math.floor((end - start) / 180));
  for (let i = 0; i < count; i++) {
    const from = start + Math.floor((end - start) * i / count);
    const to = start + Math.floor((end - start) * (i + 1) / count);
    if (expected[to] - expected[from] < 60) continue;
    const score = (lag: number) => {
      const coverageStart = Math.max(from, -lag);
      const coverageEnd = Math.min(to, recording.frames - lag);
      if (coverageEnd - coverageStart < (to - from) * 0.75) return -Infinity;
      return 0.78 * localScore(reference.activity, recording.activity, from, to, lag) +
        0.22 * localScore(reference.onsets, recording.onsets, from, to, lag);
    };
    const peak = bestBetween(score, best.lag - 35, best.lag + 35);
    const runner = bestBetween((lag) => Math.abs(lag - peak.lag) > 12 ? score(lag) : -Infinity, best.lag - 35, best.lag + 35);
    if (peak.score >= 0.3 && peak.score - runner.score >= 0.025 && Math.abs(peak.lag - best.lag) < 35) {
      local.push({ center: (from + to) / 2, lag: interpolatedPeak(score, peak.lag) });
    }
  }
  let deviationMs: number | null = null, driftMs: number | null = null;
  if (local.length >= 2) {
    const center = median(local.map(({ lag }) => lag));
    deviationMs = Math.round(1.4826 * median(local.map(({ lag }) => Math.abs(lag - center))) * alignmentFrameMs);
    if (local.length >= 3) {
      const slopes = local.flatMap((left, i) => local.slice(i + 1).map((right) =>
        (right.lag - left.lag) / (right.center - left.center)));
      driftMs = Math.round(median(slopes) * (local.at(-1)!.center - local[0].center) * alignmentFrameMs);
    }
  }
  const metrics = {
    ...details, deviationMs, driftMs, segments: local.length,
    reliability: details.reliability * (local.length >= 3 ? 1 : 0.75) * Math.exp(-(deviationMs ?? 0) / 90)
  };
  if ((deviationMs ?? 0) > 55 || Math.abs(driftMs ?? 0) > 85) return { ...metrics, reliability: Math.min(0.35, metrics.reliability), status: "drift" };
  return { ...metrics, status: "matched", offsetMs: Math.round(result * alignmentFrameMs) };
}
