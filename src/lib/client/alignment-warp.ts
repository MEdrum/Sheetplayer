import { alignmentFrameMs, type PitchFeatures } from "./alignment-features";

export const warpScoreSeconds = 260;
export const warpSearchSeconds = 25;
const frameSeconds = .1;
const hop = Math.round(frameSeconds * 1000 / alignmentFrameMs);
const hold = (frame: number) => Math.floor(frame / 6) % 5 === 2;
const minRate = .65;
const maxRate = 1.55;
export type WarpPoint = { score: number; recording: number };
type Point = { x: number; y: number };

function activityRows(features: PitchFeatures, bin: number, excludeHeld = false) {
  return Array.from({ length: Math.floor(features.frames / bin) }, (_, index) => {
    const row = features.activity.map((pitch) => {
      let sum = 0;
      for (let j = 0; j < bin; j++) {
        const frame = index * bin + j;
        if (!excludeHeld || !hold(Math.floor(frame / hop))) sum += pitch[frame];
      }
      return sum / bin;
    });
    const norm = Math.hypot(...row);
    return norm > .15 ? row.map((value) => value / norm) : row.fill(0);
  });
}

function pitchSimilarity(score: number[][], recording: number[][]) {
  const sparse = score.map((row) => row.flatMap((weight, pitch) => weight ? [{ pitch, weight }] : []));
  return (i: number, j: number) => {
    const heard = recording[j];
    if (!heard) return 0;
    let sum = 0;
    for (const { pitch, weight } of sparse[i]) sum += weight * heard[pitch];
    return sum;
  };
}

function align(n: number, m: number, score: (i: number, j: number) => number,
    leading: number, guide?: { path: Int32Array; scale: number; radius: number }) {
  type Row = { first: number; values: Float32Array };
  const lookup = (row: Row, j: number) => row.values[j - row.first] ?? -Infinity;
  let previous: Row = { first: 0, values: new Float32Array(Math.min(m, leading) + 1) };
  let twoBack: Row = { first: 0, values: new Float32Array(0) };
  const history: { first: number; directions: Uint8Array }[] = [];
  for (let i = 1; i <= n; i++) {
    const center = guide ? (guide.path[Math.min(guide.path.length - 1, Math.floor((i - 1) / guide.scale))] + 1) * guide.scale : 0;
    const first = guide ? Math.max(1, center - guide.radius) : 1;
    const last = guide ? Math.min(m, center + guide.radius) : m;
    const current: Row = { first, values: new Float32Array(last - first + 1) };
    const directions = new Uint8Array(current.values.length);
    for (let j = first; j <= last; j++) {
      const match = score(i - 1, j - 1);
      let value = lookup(previous, j - 1) + match, direction = 1;
      if (i >= 2) {
        const faster = lookup(twoBack, j - 1) + match + score(i - 2, j - 1) - .14;
        if (faster > value) { value = faster; direction = 2; }
      }
      if (j >= 2) {
        const slower = lookup(previous, j - 2) + (match + score(i - 1, j - 2)) / 2 - .14;
        if (slower > value) { value = slower; direction = 3; }
      }
      current.values[j - first] = value;
      directions[j - first] = direction;
    }
    history.push({ first, directions });
    [twoBack, previous] = [previous, current];
  }
  let end = previous.first;
  for (let j = end + 1; j < previous.first + previous.values.length; j++) {
    if (lookup(previous, j) > lookup(previous, end)) end = j;
  }
  if (!Number.isFinite(lookup(previous, end))) return null;
  const path = new Int32Array(n);
  let i = n, j = end;
  while (i > 0 && j > 0) {
    const { first, directions } = history[i - 1];
    const direction = directions[j - first];
    if (!direction) return null;
    path[i - 1] = j - 1;
    if (direction === 2) path[i - 2] = j - 1;
    i -= direction === 2 ? 2 : 1;
    j -= direction === 3 ? 2 : 1;
  }
  return i === 0 ? { path, end } : null;
}

function rateBetween(left: Point, right: Point) {
  return (right.y - left.y) / (right.x - left.x);
}

function at(points: Point[], frame: number) {
  const index = points.findIndex(({ x }) => x > frame);
  const left = points[Math.max(0, index - 1)], right = points[index] ?? points.at(-1)!;
  return left.y + (frame - left.x) * rateBetween(left, right);
}

function valid(points: Point[]) {
  return points[0].y >= 0 && points.slice(1).every((point, index) => {
    const rate = rateBetween(points[index], point);
    return rate >= minRate && rate <= maxRate;
  });
}

function removeAbruptKnots(points: Point[]) {
  for (let right = 1; right < points.length; right++) {
    const rate = rateBetween(points[right - 1], points[right]);
    if (rate >= minRate && rate <= maxRate) continue;
    const candidates = [right - 1, right].filter((i) => i > 0 && i < points.length - 1 &&
      points[i + 1].x - points[i - 1].x <= 45 && valid([points[i - 1], points[i + 1]]));
    if (!candidates.length) continue;
    const remove = candidates.reduce((a, b) => Math.abs(rateBetween(points[a - 1], points[a + 1]) - 1)
      <= Math.abs(rateBetween(points[b - 1], points[b + 1]) - 1) ? a : b);
    points.splice(remove, 1);
    right = Math.max(0, remove - 1);
  }
}
/** Adjust only well-supported local entrances, using the original 10 ms onset features. */
function refineOnsets(points: Point[], expected: PitchFeatures, observed: PitchFeatures) {
  for (let i = 1; i < points.length - 1; i++) {
    const point = points[i];
    const attacks: { frame: number; pitch: number }[] = [];
    for (const [pitch, channel] of expected.onsets.entries()) {
      for (let frame = Math.max(1, point.x * hop - 150); frame < Math.min(channel.length - 1, point.x * hop + 150); frame++) {
        if (!hold(Math.floor(frame / hop)) && channel[frame] >= .99 &&
            channel[frame] > channel[frame - 1] && channel[frame] >= channel[frame + 1]) attacks.push({ frame, pitch });
      }
    }
    if (attacks.length < 3) continue;
    const distinctTimes = new Set(attacks.map(({ frame }) => frame));
    if (distinctTimes.size < 2) continue;
    const locations = attacks.map(({ frame, pitch }) => ({
      pitch, center: Math.round(at(points, frame / hop) * hop)
    }));
    const match = (offset: number) => {
      let total = 0;
      for (const { pitch, center } of locations) {
        const onsets = observed.onsets[pitch];
        const frame = center + offset;
        total += Math.max(onsets[frame - 2] ?? 0, onsets[frame] ?? 0, onsets[frame + 2] ?? 0);
      }
      return total / attacks.length;
    };
    let bestOffset = 0;
    const baseline = match(0);
    let best = baseline;
    for (let offset = -35; offset <= 35; offset++) {
      const value = match(offset) - Math.abs(offset) * .00015;
      if (value > best) { best = value; bestOffset = offset; }
    }
    if (best < .025 || best - baseline < .008) continue;
    const candidate = { ...point, y: point.y + bestOffset / hop };
    if (valid([points[i - 1], candidate, points[i + 1]])) points[i] = candidate;
  }
}

/** Find the global phrase order coarsely, then search a narrow corridor at 100 ms resolution. */
export function fitRecordingWarp(expected: PitchFeatures, observed: PitchFeatures): WarpPoint[] | null {
  const score = activityRows(expected, hop);
  const recording = activityRows(observed, hop);
  const n = score.length, m = recording.length;
  if (n < 30 || m < n * .65) return null;
  const similarity = pitchSimilarity(score, recording);
  const scale = 4;
  const coarseScore = activityRows(expected, hop * scale, true);
  const coarseRecording = activityRows(observed, hop * scale);
  const coarseSimilarity = pitchSimilarity(coarseScore, coarseRecording);
  const leading = Math.floor(warpSearchSeconds / frameSeconds);
  const coarse = align(coarseScore.length, coarseRecording.length, coarseSimilarity, Math.ceil(leading / scale));
  const fit = (i: number, j: number) => hold(i) ? .25 : similarity(i, j);
  const fine = (coarse && align(n, m, fit, leading, { path: coarse.path, scale, radius: 32 }))
    ?? (coarse && align(n, m, fit, leading, { path: coarse.path, scale, radius: 80 }));
  if (!fine) return null;
  const { path, end } = fine;
  const knots: Point[] = [];
  // Two-second anchors retain local timing changes while the median rejects short pitch mistakes.
  for (let x = 0; x < n - 14; x += 20) {
    const first = Math.max(0, x - 10);
    const offsets = Array.from(path.slice(first, Math.min(n, x + 11)), (y, index) => y - first - index)
      .sort((a, b) => a - b);
    knots.push({ x, y: x + offsets[Math.floor(offsets.length / 2)] });
  }
  knots.push({ x: n, y: end });
  removeAbruptKnots(knots);

  function evaluate(lookup: (frame: number) => number, withheld: boolean, step = 1) {
    let count = 0, total = 0;
    for (let frame = 0; frame < n; frame += step) {
      if (hold(frame) !== withheld || !score[frame].some(Boolean)) continue;
      total += similarity(frame, Math.round(lookup(frame)));
      count++;
    }
    return count ? total / count : 0;
  }
  let best = -1, lag = 0;
  for (let offset = -150; offset <= leading; offset++) {
    const value = evaluate((frame) => frame + offset, false, 3);
    if (value > best) { best = value; lag = offset; }
  }
  const fixed = evaluate((frame) => frame + lag, true);
  let affine: { offset: number; rate: number; score: number } | undefined;
  function tryRate(offset: number, rate: number) {
    if (offset < 0 || offset > leading || offset + rate * n > m || rate < minRate || rate > maxRate) return;
    const match = evaluate((frame) => offset + rate * frame, false, 3);
    if (!affine || match > affine.score) affine = { offset, rate, score: match };
  }
  for (let rate = .7; rate <= 1.41; rate += .025) {
    for (let offset = 0; offset <= leading; offset += 8) tryRate(offset, rate);
  }
  if (affine) {
    const { offset, rate } = affine;
    for (let start = offset - 8; start <= offset + 8; start++) {
      for (let speed = rate - .025; speed <= rate + .025; speed += .005) tryRate(start, speed);
    }
  }
  const affineFit = affine;
  const uniformMatch = affineFit ? evaluate((frame) => affineFit.offset + affineFit.rate * frame, true) : 0;
  const heldOut = (points: Point[]) => evaluate((frame) => at(points, frame), true);
  let flexibleMatch = 0;
  if (valid(knots)) {
    flexibleMatch = heldOut(knots);
    const refined = knots.map((point) => ({ ...point }));
    refineOnsets(refined, expected, observed);
    const refinedMatch = heldOut(refined);
    if (refinedMatch >= flexibleMatch - .004) {
      flexibleMatch = refinedMatch;
      knots.splice(0, knots.length, ...refined);
    }
  }
  if (flexibleMatch >= Math.max(.36, fixed + .035, uniformMatch + .015)) {
    return knots.map(({ x, y }) => ({ score: x * frameSeconds, recording: y * frameSeconds }));
  }
  if (affineFit && uniformMatch >= Math.max(.36, fixed + .035)) {
    return [{ score: 0, recording: affineFit.offset * frameSeconds },
      { score: n * frameSeconds, recording: (affineFit.offset + affineFit.rate * n) * frameSeconds }];
  }
  return null;
}
