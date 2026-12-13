export function recordingGain(audio: Pick<AudioBuffer, "sampleRate" | "numberOfChannels" | "getChannelData">): number {
  // Sample the whole recording, omitting quiet passages and measuring all channels.
  let peak = 0;
  let energy = 0;
  let count = 0;
  const stride = Math.max(1, Math.floor(audio.sampleRate / 8000));
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) {
      const amplitude = Math.abs(samples[i]);
      peak = Math.max(peak, amplitude);
      if (i % stride || amplitude < 0.015) continue;
      energy += amplitude ** 2;
      count++;
    }
  }
  if (!count) return 1;
  return Math.min(3, 0.14 / Math.sqrt(energy / count), 1.5 / peak);
}
