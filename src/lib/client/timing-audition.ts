import type { WarpAnchor } from "../score-timing";

export function auditionTime(time: number, anchor: WarpAnchor, delta: number): number {
  const { affectedFrom, score, affectedTo } = anchor;
  if (time < affectedFrom || time >= affectedTo) return time;
  // Ease the guide into and out of the shift, keeping the surrounding audio in place.
  const before = score === affectedFrom ? delta : Math.max(-.57 * (score - affectedFrom), delta);
  const shift = Math.min(before, .57 * (affectedTo - score));
  const fraction = time < score ? (time - affectedFrom) / (score - affectedFrom) : (affectedTo - time) / (affectedTo - score);
  return time + shift * (1 - Math.cos(Math.PI * fraction)) / 2;
}

/** Overlap waveform-aligned grains at their original sample rate for immediate local audition. */
export function auditionBuffer(context: BaseAudioContext, input: AudioBuffer, recordingStart: number,
    anchor: WarpAnchor, delta: number): AudioBuffer {
  if (!delta) return input;
  const rate = input.sampleRate;
  const first = Math.max(0, Math.round((anchor.affectedFrom - recordingStart) * rate));
  const last = Math.min(input.length, Math.round((anchor.affectedTo - recordingStart) * rate));
  const hop = Math.round(rate * .018);
  if (last - first < hop * 2) return input;
  const output = context.createBuffer(input.numberOfChannels, input.length, rate);
  const source = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i));
  const dest = source.map((channel, i) => {
    const data = output.getChannelData(i);
    data.set(channel);
    return data;
  });
  const guide = source[0];
  const search = Math.round(rate * .007);
  const step = Math.max(1, Math.round(rate * .0005));
  const grain = 2 * hop;
  for (let at = first + hop; at + grain < last; at += hop) {
    const target = Math.round((auditionTime(recordingStart + at / rate, anchor, delta) - recordingStart) * rate);
    const center = Math.max(first, Math.min(last - grain, target));
    let best = center, bestScore = -Infinity;
    for (let offset = -search; offset <= search; offset += step) {
      const candidate = center + offset;
      if (candidate < first || candidate + grain > last) continue;
      let cross = 0, power = 0;
      for (let i = 0; i < hop; i += 5) {
        const sample = guide[candidate + i];
        cross += dest[0][at + i] * sample;
        power += sample * sample;
      }
      const score = cross / Math.sqrt(power + 1e-8) - .001 * Math.abs(offset) / search;
      if (score > bestScore) { bestScore = score; best = candidate; }
    }
    const blendOut = at + grain + hop >= last;
    for (let channel = 0; channel < source.length; channel++) {
      for (let i = 0; i < grain; i++) {
        const mix = i < hop ? i / hop : blendOut ? (grain - i) / hop : 1;
        dest[channel][at + i] += (source[channel][best + i] - dest[channel][at + i]) * mix;
      }
    }
  }
  return output;
}
