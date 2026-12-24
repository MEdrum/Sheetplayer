export type TapBeat = { key: number; time: number; label: string };
export type TapPlaybackRange = { when: number; score: number; length: number };

export function tapScoreTime(ranges: TapPlaybackRange[], time: number, clampToPlayed = false) {
  const range = ranges.findLast(({ when }) => when <= time);
  if (!range) return;
  const elapsed = time - range.when;
  if (elapsed < range.length || clampToPlayed) return range.score + Math.min(range.length, elapsed);
}
export type BeatTapRun = {
  beats: TapBeat[];
  taps: number[];
  baselineTaps: number[];
  sourceTaps?: number[];
  from?: number;
  until?: number;
  matches: (number | null)[];
  added: Record<number, number>;
  reviewed: boolean;
  tolerance?: number;
};

export type TapCalibration = { bias: number; tolerance: number };

export function tapRunCountIn(from: number, first?: number, second?: number) {
  const period = first !== undefined && second !== undefined && second > first ? second - first : .6;
  const phase = first === undefined ? 0 : Math.max(0, Math.min(period, first - from));
  return { clicks: Array.from({ length: 4 }, (_, beat) => beat * period), recordingDelay: 4 * period - phase };
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const center = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[center] : (sorted[center - 1] + sorted[center]) / 2;
}

export function calibrateBeatTaps(expected: number[], taps: number[]): TapCalibration | undefined {
  const matches = alignBeatTaps(expected.map((time, key) => ({ key, time, label: "" })), taps);
  const errors = matches.flatMap((key, index) => key === null ? [] : [(taps[index] - expected[key]) * 1000]);
  if (errors.length < 4) return;
  const bias = median(errors);
  return { bias: Math.round(bias), tolerance: Math.round(Math.max(70, Math.min(500, 60 + 3 * median(errors.map((error) => Math.abs(error - bias)))))) };
}

export function alignBeatTaps(beats: TapBeat[], taps: number[]): (number | null)[] {
  const width = beats.length + 1;
  const steps = new Uint8Array((taps.length + 1) * width);
  let previous = Float64Array.from({ length: width }, (_, index) => index);
  let next = new Float64Array(width);
  for (let i = 1; i <= taps.length; i++) {
    next[0] = i;
    for (let j = 1; j < width; j++) {
      const beat = beats[j - 1];
      const period = j < beats.length ? beats[j].time - beat.time
        : j > 1 ? beat.time - beats[j - 2].time : .5;
      const distance = Math.abs(taps[i - 1] - beat.time);
      const match = distance <= Math.max(.10, period * .65)
        ? previous[j - 1] + distance / Math.max(.18, period) : Infinity;
      const skipTap = previous[j] + 1;
      const skipBeat = next[j - 1] + 1;
      const best = Math.min(match, skipTap, skipBeat);
      next[j] = best;
      steps[i * width + j] = best === match ? 1 : best === skipBeat ? 2 : 3;
    }
    [previous, next] = [next, previous];
  }
  const matches = taps.map(() => null as number | null);
  let i = taps.length, j = beats.length;
  while (i && j) {
    const step = steps[i * width + j];
    if (step === 1) matches[--i] = beats[--j].key;
    else if (step === 2) j--;
    else i--;
  }
  return matches;
}

export function combineBeatTapRuns(runs: BeatTapRun[]) {
  const values = new Map<number, { time: number; samples: { advance: number; tolerance: number; cost: number }[] }>();
  for (const run of runs.filter(({ reviewed }) => reviewed)) {
    const taps = new Map(run.matches.flatMap((key, i) => key === null ? [] : [[key, run.baselineTaps[i]] as const]));
    const advances = run.beats.map(({ key, time }) => {
      const sample = taps.has(key) ? (taps.get(key)! - time) * 1000 : undefined;
      return sample !== undefined && Number.isFinite(sample) && Math.abs(sample) <= 1600 ? sample : undefined;
    });
    const extras = run.taps.filter((_, index) => run.matches[index] === null);
    let extraStart = 0, extraEnd = 0;
    for (const [index, { key, time }] of run.beats.entries()) {
      const sample = run.added[key] ?? advances[index];
      if (sample === undefined) continue;
      const first = Math.max(0, index - 2), last = Math.min(run.beats.length - 1, index + 2);
      const window = advances.slice(first, last + 1);
      const matched = window.filter((advance): advance is number => advance !== undefined);
      while (extraStart < extras.length && extras[extraStart] < run.beats[first].time - .2) extraStart++;
      extraEnd = Math.max(extraEnd, extraStart);
      while (extraEnd < extras.length && extras[extraEnd] <= run.beats[last].time + .2) extraEnd++;
      const center = matched.length ? median(matched) : sample;
      const jitter = matched.length ? median(matched.map((advance) => Math.abs(advance - center))) : 0;
      const cost = jitter + 150 * (window.length - matched.length + extraEnd - extraStart) / window.length
        + 20 * Math.max(0, 3 - matched.length);
      const entry = values.get(key) ?? { time, samples: [] };
      entry.samples.push({ advance: sample, tolerance: run.tolerance ?? 150, cost });
      values.set(key, entry);
    }
  }
  const combined = [...values].map(([key, { time, samples }]) => {
    const best = Math.min(...samples.map(({ cost }) => cost));
    const nearby = samples.filter(({ cost }) => cost <= best + 40);
    const advances = nearby.map(({ advance }) => advance);
    const tolerances = nearby.map(({ tolerance }) => tolerance);
    const advance = Math.round(median(advances));
    const disagreement = Math.round(median(advances.map((value) => Math.abs(value - advance))));
    const tolerance = Math.round(Math.min(500, Math.max(70, median(tolerances), disagreement * 2)));
    return { key, time, advance, count: advances.length, disagreement, tolerance };
  });
  return smoothTapSuggestions(combined);
}

export type TapSuggestion = {
  key: number;
  time: number;
  advance: number;
  count: number;
  disagreement: number;
  tolerance: number;
};

/** Smooth nearby beat suggestions without converting human tap variation into exact warp pins. */
export function smoothTapSuggestions(suggestions: TapSuggestion[]): TapSuggestion[] {
  const ordered = [...suggestions].sort((a, b) => a.time - b.time);
  if (ordered.length < 3) return ordered;
  const smoothed = ordered.map((suggestion) => {
    const neighborhood = ordered.filter((other) => Math.abs(other.time - suggestion.time) <= 2.5);
    const advances = neighborhood.map(({ advance }) => advance);
    const local = median(advances);
    const advance = neighborhood.length >= 3
      ? Math.round(.6 * suggestion.advance + .4 * local)
      : suggestion.advance;
    const neighborhoodDisagreement = neighborhood.length
      ? median(neighborhood.map(({ advance }) => Math.abs(advance - local)))
      : 0;
    const disagreement = Math.round(Math.max(suggestion.disagreement,
      neighborhoodDisagreement));
    const tolerance = Math.round(Math.max(suggestion.tolerance,
      neighborhood.length >= 2 ? median(neighborhood.map(({ disagreement, tolerance }) =>
        Math.max(disagreement * 2, tolerance))) : suggestion.tolerance));
    return { ...suggestion, advance, disagreement, tolerance: Math.min(500, tolerance) };
  });
  return smoothed.map((suggestion, index) => {
    const before = smoothed[index - 1]?.advance ?? suggestion.advance;
    const after = smoothed[index + 1]?.advance ?? suggestion.advance;
    if (index === 0 || index === smoothed.length - 1) return suggestion;
    return { ...suggestion, advance: Math.round(.25 * before + .5 * suggestion.advance + .25 * after) };
  });
}
