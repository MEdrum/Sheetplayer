import { alignmentFrameMs, featurePitch, type PitchFeatures } from "./alignment-features";
import { sourceTimeAt, type PitchShift, type WarpPoint } from "../score-timing";

const windowSeconds = .5;
const states = Array.from({ length: 19 }, (_, i) => -110 + i * 10);
const zero = states.indexOf(0);

/** Estimate shared tuning in recording time, using pitch agreement along the coarse timing map. */
export function estimateTuning(score: PitchFeatures, take: PitchFeatures, map: WarpPoint[]): PitchShift[] {
  const measured = take.fundamentals;
  if (!measured) return [];
  const count = Math.ceil(score.frames * alignmentFrameMs / 1000 / windowSeconds);
  const evidence = Array.from({ length: count }, () => new Float32Array(states.length));
  const samples = new Int32Array(count);
  for (let frame = 0; frame < score.frames; frame += 5) {
    const time = frame * alignmentFrameMs / 1000;
    if (time < map[0].score || time >= map.at(-1)!.score) continue;
    const heard = Math.round(sourceTimeAt(map, time) * 1000 / alignmentFrameMs);
    if (measured.loudness[heard] < .45 || heard < 0 || heard >= take.frames) continue;
    const target = score.activity.flatMap((channel, pitch) => channel[frame] >= .2 ? [featurePitch(pitch)] : []);
    if (!target.length) continue;
    const window = Math.floor(time / windowSeconds);
    const votes = evidence[window];
    let contributed = false;
    for (let voice = 0; voice < measured.pitches.length; voice++) {
      const pitch = measured.pitches[voice][heard], strength = measured.strengths[voice][heard];
      if (strength < .35) continue;
      const closest = target.reduce((best, value) => Math.abs(value - pitch) < Math.abs(best - pitch) ? value : best);
      const cents = (pitch - closest) * 100;
      if (cents < states[0] - 15 || cents > states.at(-1)! + 15) continue;
      contributed = true;
      for (let s = 0; s < states.length; s++) {
        votes[s] += strength * Math.max(0, 1 - Math.abs(cents - states[s]) / 28) / target.length;
      }
    }
    if (contributed) samples[window]++;
  }
  const parents: Int8Array[] = [];
  let prior = states.map((cents) => -Math.abs(cents) / 180);
  for (let window = 0; window < count; window++) {
    const row = new Int8Array(states.length);
    const next = states.map((cents, s) => {
      let best = -Infinity;
      for (let from = 0; from < states.length; from++) {
        const penalty = from === s ? 0 : .42 + Math.abs(cents - states[from]) * .005;
        const chance = prior[from] - penalty;
        if (chance > best) { best = chance; row[s] = from; }
      }
      const fit = samples[window] >= 4 ? evidence[window][s] / samples[window] : 0;
      return best + fit - (s === zero ? 0 : .05 + Math.abs(cents) / 2500 + (cents > 0 ? .035 : 0));
    });
    parents.push(row);
    prior = next;
  }
  let state = prior.indexOf(Math.max(...prior));
  const path = new Int8Array(count);
  for (let i = count - 1; i >= 0; i--) {
    path[i] = state;
    state = parents[i][state];
  }
  const changes: PitchShift[] = [{ time: Math.max(0, sourceTimeAt(map, 0)), cents: 0 }];
  for (let i = 0; i < count;) {
    let end = i + 1;
    while (end < count && path[end] === path[i]) end++;
    const cents = states[path[i]];
    const supported = end - i >= 3 && samples.slice(i, end).filter((value) => value >= 4).length >= 3;
    const shift = supported && Math.abs(cents) >= 20 ? -cents : 0;
    if (changes.at(-1)!.cents !== shift) {
      const time = Math.max(0, sourceTimeAt(map, i * windowSeconds));
      if (time === changes.at(-1)!.time) changes[changes.length - 1] = { time, cents: shift };
      else changes.push({ time, cents: shift });
    }
    i = end;
  }
  return changes.some(({ cents }) => cents !== 0) ? changes : [];
}

export function gentleCorrection(curve: PitchShift[]) {
  return curve.map(({ time, cents }) => ({ time, cents: Math.round(Math.sign(cents) * Math.min(60, Math.abs(cents) * .65)) }));
}

export function pitchShiftAt(curve: PitchShift[], time: number) {
  const index = curve.findLastIndex((point) => point.time <= time);
  if (index < 0) return 0;
  const current = curve[index], previous = curve[index - 1];
  if (!previous || time >= current.time + .25) return current.cents;
  return previous.cents + (current.cents - previous.cents) * (time - current.time) / .25;
}
