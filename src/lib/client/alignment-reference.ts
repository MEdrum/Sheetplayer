import { alignmentFrameMs, alignmentSearchSeconds, alignmentSeconds, type PitchFeatures } from "./alignment-features";
import { compareRecordingWarp, measureWarpFit } from "./alignment-warp";
import { matchPitchFeatures } from "./alignment-match";
import { sourceTimeAt, type WarpPoint } from "../score-timing";

/** Project a reference performance onto score time and use it where it agrees with the arrangement. */
export function scoreWithReference(score: PitchFeatures, reference: PitchFeatures): PitchFeatures {
  const excerpt = (input: PitchFeatures, seconds: number) => {
    const frames = Math.min(input.frames, seconds * 1000 / alignmentFrameMs);
    return { frames, activity: input.activity.map((channel) => channel.subarray(0, frames)),
      onsets: input.onsets.map((channel) => channel.subarray(0, frames)) };
  };
  const { offsetMs } = matchPitchFeatures(excerpt(score, alignmentSeconds), excerpt(reference, alignmentSeconds + alignmentSearchSeconds));
  const alignment = compareRecordingWarp(score, reference, true, offsetMs ?? undefined, true);
  const duration = score.frames * alignmentFrameMs / 1000;
  const offset = alignment.preferred === "original" ? offsetMs : null;
  const map = offset !== null ? [{ score: 0, recording: offset / 1000 }, { score: duration, recording: duration + offset / 1000 }]
    : alignment.preferred === "speed" ? alignment.speed : alignment.warp;
  if (!map || map.length < 2) return score;
  const anchors: WarpPoint[] = Array.from({ length: Math.ceil(map.at(-1)!.score / 4) + 1 },
    (_, i) => ({ score: i * 4, recording: 0 }));
  const scoreFit = measureWarpFit(score, reference, map, anchors);
  if ((scoreFit.overall ?? 0) < .52) return score;
  const frames = Array.from({ length: score.frames }, (_, i) => {
    const time = i * alignmentFrameMs / 1000;
    return (scoreFit.local[Math.round(time / 4)] ?? 0) >= .55
      ? Math.round(sourceTimeAt(map, time) * 1000 / alignmentFrameMs) : -1;
  });
  const blend = (expected: Float32Array[], original: Float32Array[]) => expected.map((channel, pitch) =>
    channel.map((weight, i) => frames[i] >= 0 && frames[i] < reference.frames
      ? .7 * weight + .3 * original[pitch][frames[i]] : weight));
  return { frames: score.frames, activity: blend(score.activity, reference.activity), onsets: blend(score.onsets, reference.onsets) };
}
