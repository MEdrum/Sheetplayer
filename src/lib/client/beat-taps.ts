export type TapBeat = { key: number; time: number; label: string };
export type BeatTapRun = {
  beats: TapBeat[];
  taps: number[];
  baselineTaps: number[];
  matches: (number | null)[];
  added: Record<number, number>;
  reviewed: boolean;
};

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
  const values = new Map<number, { time: number; advances: number[] }>();
  for (const run of runs.filter(({ reviewed }) => reviewed)) {
    const taps = new Map(run.matches.flatMap((key, i) => key === null ? [] : [[key, run.baselineTaps[i]] as const]));
    for (const { key, time } of run.beats) {
      const sample = run.added[key] ?? (taps.has(key) ? (taps.get(key)! - time) * 1000 : undefined);
      if (sample === undefined || !Number.isFinite(sample) || Math.abs(sample) > 1600) continue;
      const entry = values.get(key) ?? { time, advances: [] };
      entry.advances.push(sample);
      values.set(key, entry);
    }
  }
  return [...values].map(([key, { time, advances }]) => {
    const sorted = advances.sort((a, b) => a - b);
    const center = Math.floor(sorted.length / 2);
    const advance = Math.round(sorted.length % 2 ? sorted[center] : (sorted[center - 1] + sorted[center]) / 2);
    const deviations = sorted.map((value) => Math.abs(value - advance)).sort((a, b) => a - b);
    return { key, time, advance, count: sorted.length, disagreement: Math.round(deviations[center]) };
  });
}
