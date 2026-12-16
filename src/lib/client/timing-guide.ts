import type { AlignmentNote } from "./alignment-features";

/** Render just the preview window without initializing a separate soundfont player. */
export function renderTimingGuide(notes: readonly AlignmentNote[], start: number, end: number, transpose: number): AudioBuffer {
  const sampleRate = 22050;
  const buffer = new AudioBuffer({ numberOfChannels: 1, length: Math.ceil((end - start) * sampleRate), sampleRate });
  const samples = buffer.getChannelData(0);
  const windowStart = start * sampleRate;
  for (const note of notes) {
    const first = Math.round(note.start * sampleRate / 1000 - windowStart);
    const last = Math.round(note.end * sampleRate / 1000 - windowStart);
    if (last <= 0 || first >= samples.length) continue;
    const frequency = 440 * 2 ** ((note.pitch + transpose - 69) / 12);
    const phaseStep = 2 * Math.PI * frequency / sampleRate;
    for (let i = Math.max(0, first); i < Math.min(last, samples.length); i++) {
      const phase = phaseStep * (i - first);
      const envelope = Math.min(1, (i - first) / (sampleRate * .008), (last - i) / (sampleRate * .025));
      samples[i] += (Math.sin(phase) + .2 * Math.sin(2 * phase)) * envelope;
    }
  }
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  if (peak) {
    const gain = .65 / peak;
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  }
  return buffer;
}
