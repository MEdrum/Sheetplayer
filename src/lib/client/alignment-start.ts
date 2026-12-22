import { alignmentFrameMs, type PitchFeatures } from "./alignment-features";

export const openingFrameStride = 20;
export const openingFrameSeconds = openingFrameStride * alignmentFrameMs / 1000;

/** Search sustained pitches in the score opening at several plausible performance tempos. */
export function findRecordingOpening(expected: PitchFeatures, observed: readonly Float32Array[]) {
  const frames = observed[0]?.length ?? 0;
  const targets = Array.from({ length: Math.min(180, Math.floor(expected.frames / openingFrameStride)) }, (_, i) => ({
    i, pitches: expected.activity.flatMap((channel, pitch) => {
      const weight = channel[i * openingFrameStride];
      return weight > .15 ? [{ pitch, weight }] : [];
    })
  })).filter(({ pitches }) => pitches.length);
  if (targets.length < 20) return;

  // Steady pitches have more influence than silence, noise and rapidly changing speech pitch.
  // Use either neighbor so a short note can still contribute at its start or end.
  const sustained = observed.map((channel) => channel.map((weight, i) =>
    weight * (.35 + .65 * Math.min(1, 2 * Math.max(channel[i - 1] ?? 0, channel[i + 1] ?? 0)))));
  const scores = new Float32Array(frames);
  for (let percent = 65; percent <= 155; percent += 5) {
    const samples = targets.map(({ i, pitches }) => ({ relative: Math.round(i * percent / 100), pitches }));
    const limit = frames - samples.at(-1)!.relative;
    const middle = Math.floor(samples.length / 2);
    for (let start = 0; start < limit; start++) {
      let first = 0, second = 0;
      for (let index = 0; index < samples.length; index++) {
        const { relative, pitches } = samples[index];
        let fit = 0;
        for (const { pitch, weight } of pitches) fit += weight * sustained[pitch][start + relative];
        if (index < middle) first += fit;
        else second += fit;
      }
      first /= middle;
      second /= samples.length - middle;
      scores[start] = Math.max(scores[start], Math.min(first, second) * .7 + (first + second) * .15);
    }
  }
  let best = 0;
  for (const score of scores) best = Math.max(best, score);
  if (best < .34) return;
  // Repeated material can match more than once. Favor the earliest comparable entrance.
  const start = scores.findIndex((value) => value >= best * .94);
  return start * openingFrameSeconds;
}
