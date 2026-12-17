import { alignmentFrameMs, type PitchFeatures } from "./alignment-features";

export const warpScoreSeconds = 260;
export const warpSearchSeconds = 25;
const frameSeconds = .1;
const hop = Math.round(frameSeconds * 1000 / alignmentFrameMs);
const hold = (frame: number) => Math.floor(frame / 6) % 5 === 2;
export type WarpComparison = { originalFit: number | null; speedFit: number | null; warpFit: number | null; speed: WarpPoint[] | null; warp: WarpPoint[] | null };
export type WarpPoint = { score: number; recording: number };

function frames(features: PitchFeatures) {
  return Array.from({ length: Math.floor(features.frames / hop) }, (_, index) => {
    const row = features.activity.map((pitch) => {
      let sum = 0;
      for (let j = 0; j < hop; j++) sum += pitch[index * hop + j];
      return sum / hop;
    });
    const norm = Math.hypot(...row);
    return norm > .15 ? row.map((value) => value / norm) : row.fill(0);
  });
}

/** Fit using pitch activity, withholding short phrases to check against a fixed offset. */
export function compareRecordingWarp(expected: PitchFeatures, observed: PitchFeatures, allowProcessed = true): WarpComparison {
  const result: WarpComparison = { originalFit: null, speedFit: null, warpFit: null, speed: null, warp: null };
  const score = frames(expected);
  const recording = frames(observed);
  const n = score.length, m = recording.length;
  if (n < 30 || m < 20) return result;
  const sparse = score.map((row) => row.flatMap((weight, pitch) => weight ? [{ pitch, weight }] : []));
  const similarity = (i: number, j: number) => {
    const heard = recording[j];
    if (!heard) return 0;
    let sum = 0;
    for (const { pitch, weight } of sparse[i]) sum += weight * heard[pitch];
    return sum;
  };
  function evaluate(lookup: (frame: number) => number, withheld: boolean, step = 1) {
    let count = 0, total = 0;
    for (let frame = 0; frame < n; frame += step) {
      if (hold(frame) !== withheld || !sparse[frame].length) continue;
      total += similarity(frame, lookup(frame));
      count++;
    }
    return count ? total / count : 0;
  }
  let best = -1, lag = 0;
  for (let offset = -150; offset <= 250; offset++) {
    const value = evaluate((frame) => frame + offset, false);
    if (value > best) { best = value; lag = offset; }
  }
  result.originalFit = evaluate((frame) => frame + lag, true);
  if (!allowProcessed) return result;
  let speed = { offset: 0, rate: 1, match: -1 };
  function trySpeed(offset: number, rate: number) {
    if (offset < 0 || offset > 250 || rate < .65 || rate > 1.55 || offset + rate * n > m) return;
    const match = evaluate((frame) => Math.round(offset + rate * frame), false, 4);
    if (match > speed.match) speed = { offset, rate, match };
  }
  for (let rate = .65; rate <= 1.551; rate += .025) {
    for (let offset = 0; offset <= 250; offset += 8) trySpeed(offset, rate);
  }
  if (speed.match >= 0) {
    const { offset, rate } = speed;
    for (let start = offset - 8; start <= offset + 8; start++) {
      for (let factor = rate - .025; factor <= rate + .025; factor += .005) trySpeed(start, factor);
    }
    result.speedFit = evaluate((frame) => Math.round(speed.offset + speed.rate * frame), true);
    if (result.speedFit >= Math.max(.36, result.originalFit + .035)) {
      result.speed = [{ score: 0, recording: speed.offset * frameSeconds },
        { score: n * frameSeconds, recording: (speed.offset + speed.rate * n) * frameSeconds }];
    }
  }
  if (m < n * .65) return result;
  const fit = (i: number, j: number) => hold(i) ? .25 : similarity(i, j);
  const stride = m + 1;
  const directions = new Uint8Array((n + 1) * stride);
  let twoBack = new Float32Array(stride).fill(-Infinity);
  let previous = new Float32Array(stride).fill(-Infinity);
  let current = new Float32Array(stride);
  previous.fill(0, 0, Math.min(stride, Math.floor(warpSearchSeconds / frameSeconds) + 1));
  for (let i = 1; i <= n; i++) {
    current[0] = -Infinity;
    for (let j = 1; j <= m; j++) {
      const match = fit(i - 1, j - 1);
      let value = previous[j - 1] + match, direction = 1;
      if (i >= 2) {
        const faster = twoBack[j - 1] + match + fit(i - 2, j - 1) - .14;
        if (faster > value) { value = faster; direction = 2; }
      }
      if (j >= 2) {
        const slower = previous[j - 2] + (match + fit(i - 1, j - 2)) / 2 - .14;
        if (slower > value) { value = slower; direction = 3; }
      }
      current[j] = value;
      directions[i * stride + j] = direction;
    }
    [twoBack, previous, current] = [previous, current, twoBack];
  }
  let end = 1;
  for (let j = 2; j <= m; j++) if (previous[j] > previous[end]) end = j;
  if (!Number.isFinite(previous[end])) return result;
  const path = new Int32Array(n);
  let i = n, j = end;
  while (i > 0 && j > 0) {
    const direction = directions[i * stride + j];
    path[i - 1] = j - 1;
    if (direction === 2) path[i - 2] = j - 1;
    i -= direction === 2 ? 2 : 1;
    j -= direction === 3 ? 2 : 1;
  }
  if (i !== 0) return result;

  const knots: { x: number; y: number }[] = [];
  for (let x = 0; x < n - 20; x += 40) {
    const first = Math.max(0, x - 12);
    const offsets = Array.from(path.slice(first, Math.min(n, x + 13)), (y, index) => y - first - index)
      .sort((a, b) => a - b);
    knots.push({ x, y: x + offsets[Math.floor(offsets.length / 2)] });
  }
  knots.push({ x: n, y: end });
  const safeRates = knots[0].y >= 0 && knots.slice(1).every(({ x, y }, index) => {
    const rate = (y - knots[index].y) / (x - knots[index].x);
    return rate >= .65 && rate <= 1.55;
  });

  const warped = evaluate((frame) => {
    const index = knots.findIndex(({ x }) => x > frame);
    const { x, y } = knots[index - 1], right = knots[index];
    return Math.round(y + (right.y - y) * (frame - x) / (right.x - x));
  }, true);
  result.warpFit = warped;
  if (safeRates && warped >= Math.max(.36, result.originalFit + .035, (result.speed ? result.speedFit! : 0) + .015)) {
    result.warp = knots.map(({ x, y }) => ({ score: x * frameSeconds, recording: y * frameSeconds }));
  }
  return result;
}
