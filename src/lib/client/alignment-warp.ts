import { alignmentFrameMs, type PitchFeatures } from "./alignment-features";
import type { WarpAnchor, WarpFit, WarpHint, WarpPoint } from "../score-timing";
export type { WarpPoint } from "../score-timing";

export const warpMaxRate = 1.55;
const warpMinRate = .65;
export const warpSearchSeconds = 25;
const frameSeconds = .1;
const hop = Math.round(frameSeconds * 1000 / alignmentFrameMs);
const hold = (frame: number) => Math.floor(frame / 6) % 5 === 2;
export type WarpComparison = {
  originalFit: number | null; speedFit: number | null; warpFit: number | null;
  speed: WarpPoint[] | null; warp: WarpPoint[] | null;
  preferred: "original" | "speed" | "warp";
  localFits?: (number | null)[];
  /** Best fixed lag on the search grid, even when detailed offset matching is inconclusive. */
  searchOffsetMs?: number;
};

export function warpRecordingAt(map: WarpPoint[], score: number): number {
  const end = map.findIndex((point) => point.score > score);
  if (end === 0) return map[0].recording;
  if (end < 0) return map.at(-1)!.recording;
  const left = map[end - 1], right = map[end];
  return left.recording + (score - left.score) / (right.score - left.score) * (right.recording - left.recording);
}

export function editableWarpAnchors(automatic: WarpPoint[], map: WarpPoint[], fits?: (number | null)[]): WarpAnchor[] {
  return map.slice(1, -1).map((point, position) => {
    const index = position + 1;
    const left = map[index - 1], right = map[index + 1];
    const before = point.score - left.score, after = right.score - point.score;
    return {
      ...point, index, automatic: automatic[index].recording, fit: fits?.[index] ?? null,
      affectedFrom: left.score, affectedTo: right.score,
      min: Math.max(left.recording + before * warpMinRate, right.recording - after * warpMaxRate),
      max: Math.min(left.recording + before * warpMaxRate, right.recording - after * warpMinRate)
    };
  });
}

function frames(features: PitchFeatures) {
  return Array.from({ length: Math.floor(features.frames / hop) }, (_, index) => {
    const row = features.activity.map((pitch) => {
      let sum = 0;
      for (let j = 0; j < hop; j++) sum += pitch[index * hop + j];
      return sum / hop;
    });
    const norm = Math.hypot(...row);
    return {
      activity: norm > .15 ? row.flatMap((weight, pitch) => weight ? [{ pitch, weight: weight / norm }] : []) : [],
      starts: features.onsets.flatMap((channel, pitch) => {
        let weight = 0;
        for (let j = 0; j < hop; j++) weight = Math.max(weight, channel[index * hop + j]);
        return weight >= .2 ? [{ pitch, weight }] : [];
      }),
      sounding: Math.min(1, norm)
    };
  });
}

function timingSimilarity(score: ReturnType<typeof frames>, recording: ReturnType<typeof frames>, pitchTolerance = false) {
  const heard = recording.map(({ activity, starts }) => ({
    activity: new Map(activity.map(({ pitch, weight }) => [pitch, weight])),
    starts: new Map(starts.map(({ pitch, weight }) => [pitch, weight]))
  }));
  // Measure the breath immediately before a phrase as well as the sung notes.
  const breath = score.map(({ activity }, i) => activity.length === 0 &&
    (Boolean(score[i + 1]?.starts.length) || Boolean(score[i + 2]?.starts.length)));
  const active = score.map(({ activity }, i) => activity.length > 0 || breath[i]);
  // Always check the phrase boundary. A periodic holdout can otherwise miss every entrance.
  const checkFit = (frame: number) => hold(frame) || breath[frame] || score[frame].starts.length > 0;
  function similarity(i: number, j: number) {
    const target = score[i], take = heard[j];
    if (!target || !take) return 0;
    if (breath[i]) return 1 - recording[j].sounding;
    const match = (row: Map<number, number> | undefined, pitch: number) => !row ? 0 : pitchTolerance
      ? Math.max(row.get(pitch) ?? 0, .86 * (row.get(pitch - 1) ?? 0), .78 * (row.get(pitch + 1) ?? 0))
      : row.get(pitch) ?? 0;
    const pitchFit = Math.min(1, target.activity.reduce((sum, { pitch, weight }) => sum + weight * match(take.activity, pitch), 0));
    if (!target.starts.length) return pitchFit;
    let attackFit = 0;
    for (const { pitch } of target.starts) {
      attackFit += Math.max(match(take.starts, pitch),
        .45 * match(heard[j - 1]?.starts, pitch), .45 * match(heard[j + 1]?.starts, pitch));
    }
    return .55 * pitchFit + .45 * Math.min(1, attackFit / target.starts.length);
  }
  return { active, similarity, checkFit };
}

export function smoothWarpHints(hints: WarpHint[]): WarpHint[] {
  const ordered = [...hints].sort((a, b) => a.score - b.score);
  if (ordered.length < 3) return ordered;
  const smoothed = ordered.map((hint) => {
    const neighborhood = ordered.filter((other) => Math.abs(other.score - hint.score) <= 2.5);
    const recording = median(neighborhood.map(({ recording }) => recording));
    const tolerance = median(neighborhood.map(({ tolerance }) => tolerance));
    return {
      ...hint,
      recording: .6 * hint.recording + .4 * recording,
      tolerance: Math.max(hint.tolerance, tolerance)
    };
  });
  return smoothed.map((hint, index) => {
    if (index === 0 || index === smoothed.length - 1) return hint;
    const before = smoothed[index - 1].recording;
    const after = smoothed[index + 1].recording;
    return { ...hint, recording: .25 * before + .5 * hint.recording + .25 * after };
  });
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const center = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[center] : (sorted[center - 1] + sorted[center]) / 2;
}

/** Refit pitch activity between hard anchors. Times on the supplied pins stay exact. */
export function fitConstrainedWarp(expected: PitchFeatures, observed: PitchFeatures, pins: WarpPoint[],
    recordingStart = 0, hints: WarpHint[] = [], pitchTolerance = false): WarpPoint[] | null {
  const { similarity } = timingSimilarity(frames(expected), frames(observed), pitchTolerance);
  const orderedHints = [...hints].sort((a, b) => a.score - b.score);
  const smoothedHints = smoothWarpHints(orderedHints);
  const guidance = new Map<number, { recording: number; tolerance: number; weight: number }>();
  for (const hint of smoothedHints) {
    const center = Math.round(hint.score / frameSeconds);
    for (let distance = -3; distance <= 3; distance++) {
      const weight = .45 * (1 - Math.abs(distance) / 4);
      if ((guidance.get(center + distance)?.weight ?? 0) >= weight) continue;
      guidance.set(center + distance, { recording: hint.recording - recordingStart + distance * frameSeconds,
        tolerance: hint.tolerance, weight });
    }
  }
  const map = [pins[0]];
  for (let index = 1; index < pins.length; index++) {
    const left = pins[index - 1], right = pins[index];
    const duration = right.score - left.score;
    const rate = (right.recording - left.recording) / duration;
    if (!Number.isFinite(rate) || rate < warpMinRate || rate > warpMaxRate) return null;
    const a = Math.round(left.score / frameSeconds), b = Math.round(right.score / frameSeconds);
    const c = Math.round((left.recording - recordingStart) / frameSeconds);
    const d = Math.round((right.recording - recordingStart) / frameSeconds);
    if (b - a >= 5 && d > c) {
      const path = findWarpPath(b - a, d - c, { offset: 0, rate: (d - c) / (b - a) }, 45, (i, j) => {
        const fit = similarity(a + i, c + j);
        const guide = guidance.get(a + i);
        if (!guide) return fit;
        const beyond = Math.max(0, Math.abs((c + j) * frameSeconds - guide.recording) - guide.tolerance);
        return fit - guide.weight * Math.min(1, beyond / .35);
      }, true);
      if (!path) return null;
      // Include tap positions in the rendered map. A hint merely used in the path score
      // can disappear when the path is sampled at one-second intervals.
      const soft = orderedHints.filter(({ score }) => score >= left.score + .15 && score <= right.score - .15);
      const knots: { time: number; hint?: WarpHint }[] = [];
      for (let frame = 10; frame < b - a - 5; frame += 10) {
        const time = (a + frame) * frameSeconds;
        if (!soft.some((hint) => Math.abs(hint.score - time) < .25)) knots.push({ time });
      }
      knots.push(...soft.map((hint) => ({ time: hint.score, hint })));
      knots.sort((one, two) => one.time - two.time);
      let nextHint = 0;
      for (const { time, hint } of knots) {
        while (nextHint < soft.length && soft[nextHint].score <= time) nextHint++;
        const frame = Math.round(time / frameSeconds) - a;
        const previous = map.at(-1)!;
        const before = time - previous.score, after = right.score - time;
        if (before <= .001) continue;
        const min = Math.max(previous.recording + before * warpMinRate, right.recording - after * warpMaxRate);
        const max = Math.min(previous.recording + before * warpMaxRate, right.recording - after * warpMinRate);
        const start = Math.max(0, frame - 3);
        const nearby = Array.from(path.path.slice(start, frame + 4), (value, offset) => value + 1 + frame - start - offset)
          .sort((x, y) => x - y);
        const fitted = recordingStart + (c + nearby[Math.floor(nearby.length / 2)]) * frameSeconds;
        const earlier = soft[nextHint - 1], later = soft[nextHint];
        let guide = hint;
        if (!guide && earlier && later && later.score - earlier.score <= 4) {
          const fraction = (time - earlier.score) / (later.score - earlier.score);
          guide = { score: time, recording: earlier.recording + fraction * (later.recording - earlier.recording),
            tolerance: Math.max(earlier.tolerance, later.tolerance) };
        }
        // Even a clean tap has reaction-time error. Favor its neighborhood without pinning it.
        const weight = guide ? Math.max(.22, .65 - .35 * Math.min(1, guide.tolerance)) : 0;
        const target = guide ? fitted + (guide.recording - fitted) * weight : fitted;
        map.push({ score: time, recording: Math.max(min, Math.min(max, target)) });
      }
    }
    map.push(right);
  }
  const pinScores = new Set(pins.map(({ score }) => score));
  for (let pass = 0; pass < 2; pass++) {
    const smoothed = [...map];
    for (let index = 1; index < map.length - 1; index++) {
      if (pinScores.has(map[index].score)) continue;
      const before = smoothed[index - 1], point = smoothed[index], after = smoothed[index + 1];
      const target = .25 * before.recording + .5 * point.recording + .25 * after.recording;
      const beforeDuration = point.score - before.score, afterDuration = after.score - point.score;
      const min = Math.max(before.recording + beforeDuration * warpMinRate,
        after.recording - afterDuration * warpMaxRate);
      const max = Math.min(before.recording + beforeDuration * warpMaxRate,
        after.recording - afterDuration * warpMinRate);
      map[index] = { ...point, recording: Math.max(min, Math.min(max, target)) };
    }
  }
  return map;
}

/** Fit the timing of sustained pitches, attacks and the rests leading into phrases. */
export function compareRecordingWarp(expected: PitchFeatures, observed: PitchFeatures, allowProcessed = true,
    originalOffsetMs?: number, pitchTolerance = false): WarpComparison {
  const result: WarpComparison = { originalFit: null, speedFit: null, warpFit: null, speed: null, warp: null, preferred: "original" };
  const score = frames(expected);
  const recording = frames(observed);
  const n = score.length, m = recording.length;
  if (n < 30 || m < 20) return result;
  const { active, similarity, checkFit } = timingSimilarity(score, recording, pitchTolerance);
  function evaluate(lookup: (frame: number) => number, withheld: boolean, step = 1) {
    let count = 0, total = 0;
    for (let frame = 0; frame < n; frame += step) {
      if (!active[frame] || (withheld ? !checkFit(frame) : hold(frame))) continue;
      total += similarity(frame, lookup(frame));
      count++;
    }
    return count ? total / count : 0;
  }
  let best = -1, lag = Math.round((originalOffsetMs ?? 0) / (frameSeconds * 1000));
  if (originalOffsetMs === undefined) {
    for (let offset = -150; offset <= 250; offset++) {
      const value = evaluate((frame) => frame + offset, false);
      if (value > best) { best = value; lag = offset; }
    }
  }
  result.searchOffsetMs = lag * frameSeconds * 1000;
  result.originalFit = evaluate((frame) => frame + lag, true);
  if (!allowProcessed || result.originalFit >= .99) return result;
  let speed = { offset: 0, rate: 1, match: -1 };
  function trySpeed(offset: number, rate: number, step: number) {
    if (offset < 0 || offset > 250 || rate < .65 || rate > warpMaxRate || Math.round(offset + rate * (n - 1)) >= m) return;
    const match = evaluate((frame) => Math.round(offset + rate * frame), false, step);
    if (match > speed.match) speed = { offset, rate, match };
  }
  for (let rate = .65; rate <= warpMaxRate + .001; rate += .025) {
    for (let offset = 0; offset <= 250; offset += 8) trySpeed(offset, rate, 4);
  }
  if (speed.match >= 0) {
    const { offset, rate } = speed;
    speed.match = -1;
    trySpeed(lag, 1, 1);
    for (let start = offset - 8; start <= offset + 8; start++) {
      for (let factor = rate - .025; factor <= rate + .025; factor += .005) trySpeed(start, factor, 1);
    }
    result.speedFit = evaluate((frame) => Math.round(speed.offset + speed.rate * frame), true);
    if (result.speedFit >= Math.max(.36, result.originalFit + .035)) {
      result.speed = [{ score: 0, recording: speed.offset * frameSeconds },
        { score: n * frameSeconds, recording: (speed.offset + speed.rate * n) * frameSeconds }];
      result.preferred = "speed";
    }
  }
  if (m < n * .65) return result;
  const center = speed.match >= 0 ? speed : { offset: Math.max(0, lag), rate: 1 };
  const threshold = Math.max(.36, result.originalFit + .035, (result.speed ? result.speedFit! : 0) + .03);
  const phraseBounds: number[] = [];
  const silent = (index: number) => score[index].activity.length === 0;
  for (let frame = 8; frame <= n - 8; frame++) {
    const entrance = !silent(frame) && silent(frame - 1) && silent(frame - 2) && silent(frame - 3);
    const release = silent(frame) && !silent(frame - 1) && silent(frame + 1) && silent(frame + 2);
    if (!entrance && !release) continue;
    const previous = phraseBounds.at(-1);
    if (previous === undefined || frame - previous >= 7) phraseBounds.push(frame);
    else if (entrance && silent(previous)) phraseBounds[phraseBounds.length - 1] = frame;
  }
  const grid = new Set(Array.from({ length: Math.ceil((n - 20) / 40) }, (_, index) => index * 40));
  for (const bound of phraseBounds) {
    const nearest = Math.round(bound / 40) * 40;
    if (Math.abs(bound - nearest) < 7) grid.delete(nearest);
  }
  const anchors = [...grid, ...phraseBounds, n].sort((a, b) => a - b);
  const rests = anchors.slice(0, -1).map((start, index) => score.slice(start, anchors[index + 1]).every(
    (frame) => frame.activity.length === 0
  ));
  let optimized = optimizeWarp(anchors, lag, null, similarity, active, checkFit, center.rate, rests);
  for (const width of [30, 80]) {
    const alignment = findWarpPath(n, m, center, width, similarity);
    if (!alignment) continue;
    const guide = smoothWarpPath(alignment.path, alignment.end, anchors);
    const candidate = optimizeWarp(anchors, lag, guide, similarity, active, checkFit, center.rate, rests);
    if (candidate.merit > optimized.merit) optimized = candidate;
    if (!alignment.touchesEdge && optimized.fit >= threshold) break;
  }
  result.warpFit = optimized.fit;
  if (optimized.fit > result.originalFit + 1e-8) {
    result.warp = optimized.knots.map(({ x, y }) => ({ score: x * frameSeconds, recording: y * frameSeconds }));
    result.localFits = optimized.localFits;
    if (optimized.fit >= threshold) result.preferred = "warp";
  }
  return result;
}

/** Score the map actually selected or edited, on a stable set of graph anchors. */
export function measureWarpFit(expected: PitchFeatures, observed: PitchFeatures, map: WarpPoint[],
    anchors = map, recordingStart = 0): WarpFit {
  const { active, similarity } = timingSimilarity(frames(expected), frames(observed));
  const bins = anchors.map(() => ({ sum: 0, count: 0 }));
  let segment = 1, bin = 0, sum = 0, count = 0;
  for (let frame = 0; frame < active.length; frame++) {
    const time = frame * frameSeconds;
    if (!active[frame] || time < map[0].score || time >= map.at(-1)!.score) continue;
    while (segment < map.length - 1 && map[segment].score <= time) segment++;
    const left = map[segment - 1], right = map[segment];
    const mapped = left.recording + (time - left.score) / (right.score - left.score) * (right.recording - left.recording);
    while (bin < anchors.length - 1 && time > (anchors[bin].score + anchors[bin + 1].score) / 2) bin++;
    const fit = similarity(frame, Math.round((mapped - recordingStart) / frameSeconds));
    bins[bin].sum += fit;
    bins[bin].count++;
    sum += fit;
    count++;
  }
  return { overall: count ? sum / count : null, local: bins.map((point) => point.count ? point.sum / point.count : null) };
}

type FrameKnot = { x: number; y: number };
const normalTempoChange = Math.log(1.05);
const sharpTempoChange = Math.log(1.15);
const tempoTransitionFrames = Math.round(.6 / frameSeconds);

function tempoChangeCost(change: number, previousChange: number) {
  const beyondNormal = Math.max(0, Math.abs(change) - normalTempoChange);
  const beyondSharp = Math.max(0, Math.abs(change) - sharpTempoChange);
  const reversal = change * previousChange < 0
    ? Math.min(beyondNormal, Math.max(0, Math.abs(previousChange) - normalTempoChange)) : 0;
  return tempoTransitionFrames * (4 * beyondNormal ** 2 + 8 * reversal ** 2 + 8 * beyondSharp ** 2);
}

/**
 * Optimize the rendered interpolation itself. Every column includes the original timing,
 * so the no-correction path is feasible and scored by the same objective as every other path.
 */
function optimizeWarp(anchors: number[], lag: number, guide: FrameKnot[] | null,
    similarity: (i: number, j: number) => number, active: boolean[],
    checkFit: (frame: number) => boolean, steadyRate: number, rests: boolean[]) {
  const candidates = anchors.map((x, index) => {
    const baseline = x + lag;
    const proposed = guide?.[index].y;
    return [...new Set([baseline, baseline - 3, baseline + 3, baseline - 8, baseline + 8,
      ...(proposed === undefined ? [] : [proposed - 2, proposed, proposed + 2])])]
      .filter((y) => y >= 0 || y === baseline);
  });
  const parents: number[][] = [];
  let previous = candidates[0].map((y) => ({ fit: 0, merit: 0, training: 0, movement: Math.abs(y - lag),
    rate: 0, change: 0, changedAt: -Infinity }));
  for (let k = 1; k < anchors.length; k++) {
    const start = anchors[k - 1], end = anchors[k], duration = end - start;
    const rest = rests[k - 1];
    const used = Array.from({ length: duration }, (_, i) => start + i).filter((frame) => active[frame]);
    const training = used.filter((frame) => !hold(frame));
    const baselineTraining = training.reduce((sum, i) => sum + similarity(i, i + lag), 0);
    const parent: number[] = [];
    const current = candidates[k].map((right, to) => {
      let best = { fit: -Infinity, merit: -Infinity, training: -Infinity, movement: Infinity,
        rate: 0, change: 0, changedAt: -Infinity };
      for (let from = 0; from < candidates[k - 1].length; from++) {
        const left = candidates[k - 1][from], prior = previous[from];
        const rate = (right - left) / duration;
        if (!Number.isFinite(prior.fit) || rate < warpMinRate || rate > warpMaxRate) continue;
        let fit = 0, support = 0;
        for (const frame of used) {
          const value = similarity(frame, Math.round(left + (frame - start) * rate));
          if (checkFit(frame)) fit += value;
          if (!hold(frame)) support += value;
        }
        // Avoid gains on a small measured subset that spoil the rest of the passage.
        if (support + training.length * .025 + 1e-8 < baselineTraining) continue;
        const total = prior.fit + fit, totalSupport = prior.training + support;
        // A small local fit gain does not justify a large change in tempo.
        // Offset-only playback stays a zero-penalty candidate.
        const deviation = Math.min(Math.abs(rate - steadyRate), Math.abs(rate - 1));
        const change = prior.rate && !rest ? Math.log(rate / prior.rate) : 0;
        const recent = start - prior.changedAt <= 60 ? prior.change : 0;
        // Even a short sounded segment can produce an audible speed jump.
        // Give the fit room to shorten or lengthen rests between phrases.
        const transitionCost = tempoChangeCost(change, recent);
        const merit = prior.merit + fit - duration * .55 * deviation ** 2 - transitionCost;
        const movement = prior.movement + Math.abs(right - end - lag);
        if (merit > best.merit + 1e-8 || (Math.abs(merit - best.merit) <= 1e-8 &&
            (totalSupport > best.training + 1e-8 || (Math.abs(totalSupport - best.training) <= 1e-8 && movement < best.movement)))) {
          const significant = Math.abs(change) > normalTempoChange;
          best = { fit: total, merit, training: totalSupport, movement, rate: rest ? prior.rate : rate,
            change: significant ? change : recent, changedAt: significant ? start : prior.changedAt };
          parent[to] = from;
        }
      }
      return best;
    });
    parents.push(parent);
    previous = current;
  }
  let index = previous.reduce((best, entry, i) => entry.merit > previous[best].merit + 1e-8 ||
    (Math.abs(entry.merit - previous[best].merit) <= 1e-8 && entry.movement < previous[best].movement) ? i : best, 0);
  const merit = previous[index].merit;
  const knots = new Array<FrameKnot>(anchors.length);
  for (let k = anchors.length - 1; k >= 0; k--) {
    knots[k] = { x: anchors[k], y: candidates[k][index] };
    index = parents[k - 1]?.[index] ?? 0;
  }
  const totals = knots.map(() => ({ sum: 0, count: 0 }));
  let sum = 0, count = 0;
  for (let k = 1; k < knots.length; k++) {
    const left = knots[k - 1], right = knots[k];
    const rate = (right.y - left.y) / (right.x - left.x);
    for (let frame = left.x; frame < right.x; frame++) {
      if (!checkFit(frame) || !active[frame]) continue;
      const value = similarity(frame, Math.round(left.y + (frame - left.x) * rate));
      const nearest = frame - left.x <= right.x - frame ? k - 1 : k;
      totals[nearest].sum += value;
      totals[nearest].count++;
      sum += value;
      count++;
    }
  }
  return { knots, merit, fit: count ? sum / count : 0, localFits: totals.map((row) => row.count ? row.sum / row.count : null) };
}

function findWarpPath(n: number, m: number, center: { offset: number; rate: number }, width: number,
    similarity: (scoreFrame: number, recordingFrame: number) => number, fixedEnds = false) {
  const fit = (i: number, j: number) => hold(i) ? .25 : similarity(i, j);
  const stride = 2 * width + 1;
  const left = (row: number) => Math.round(center.offset + center.rate * row) - width;
  const directions = new Uint8Array((n + 1) * stride);
  let twoBack = new Float32Array(stride).fill(-Infinity);
  let previous = new Float32Array(stride).fill(-Infinity);
  let current = new Float32Array(stride);
  const lastStart = fixedEnds ? 0 : Math.min(m, Math.floor(warpSearchSeconds / frameSeconds));
  for (let j = Math.max(0, left(0)); j <= Math.min(lastStart, left(0) + stride - 1); j++) {
    previous[j - left(0)] = 0;
  }
  for (let i = 1; i <= n; i++) {
    current.fill(-Infinity);
    const first = left(i), firstPrevious = left(i - 1), firstTwoBack = left(i - 2);
    for (let j = Math.max(1, first); j <= Math.min(m, first + stride - 1); j++) {
      const match = fit(i - 1, j - 1);
      let value = (previous[j - 1 - firstPrevious] ?? -Infinity) + match, direction = 1;
      if (i >= 2) {
        const faster = (twoBack[j - 1 - firstTwoBack] ?? -Infinity) + match + fit(i - 2, j - 1) - .14;
        if (faster > value) { value = faster; direction = 2; }
      }
      if (j >= 2) {
        const slower = (previous[j - 2 - firstPrevious] ?? -Infinity) + (match + fit(i - 1, j - 2)) / 2 - .14;
        if (slower > value) { value = slower; direction = 3; }
      }
      current[j - first] = value;
      directions[i * stride + j - first] = direction;
    }
    [twoBack, previous, current] = [previous, current, twoBack];
  }
  let end = 0, best = -Infinity;
  for (let index = 0; index < stride; index++) {
    if (fixedEnds && left(n) + index !== m) continue;
    if (previous[index] > best) { best = previous[index]; end = left(n) + index; }
  }
  if (!Number.isFinite(best)) return;
  const path = new Int32Array(n);
  let i = n, j = end, touchesEdge = false;
  while (i > 0) {
    const position = j - left(i);
    touchesEdge ||= position < 2 || position >= stride - 2;
    const direction = directions[i * stride + position];
    path[i - 1] = j - 1;
    if (direction === 2) path[i - 2] = j - 1;
    i -= direction === 2 ? 2 : 1;
    j -= direction === 3 ? 2 : 1;
  }
  return { path, end, touchesEdge };
}

function smoothWarpPath(path: Int32Array, end: number, anchors: number[]) {
  const n = path.length;
  const knots: { x: number; y: number }[] = [];
  for (const x of anchors.slice(0, -1)) {
    const first = Math.max(0, x - 12);
    const offsets = Array.from(path.slice(first, Math.min(n, x + 13)), (y, index) => y - first - index)
      .sort((a, b) => a - b);
    knots.push({ x, y: x + offsets[Math.floor(offsets.length / 2)] });
  }
  knots.push({ x: n, y: end });
  return knots;
}
