const frameSeconds = 0.02;
const searchFrames = 250;
export const alignmentSeconds = 30;

function attacks(audio: AudioBuffer) {
  const size = Math.round(audio.sampleRate * frameSeconds);
  const channel = audio.getChannelData(0);
  const frames = Math.min(Math.floor(channel.length / size), 1800);
  const envelope = new Float32Array(frames);
  let previous = 0;
  for (let frame = 0; frame < frames; frame++) {
    let energy = 0;
    for (let i = frame * size; i < (frame + 1) * size; i += 4) energy += channel[i] ** 2;
    const loudness = Math.log1p(30 * Math.sqrt(energy / (size / 4)));
    envelope[frame] = Math.max(0, loudness - previous);
    previous = loudness;
  }
  return envelope;
}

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

export async function inspectRecording(recording: ArrayBuffer) {
  const audio = await new OfflineAudioContext(1, 1, 11025).decodeAudioData(recording);
  return { gain: recordingGain(audio), envelope: attacks(audio) };
}

/** Estimate a constant lead or lag by correlating changes in the two amplitude envelopes. */
export async function estimateRecordingAdvance(synthWave: Blob, envelope: Float32Array) {
  const reference = await new OfflineAudioContext(1, 1, 11025).decodeAudioData(await synthWave.arrayBuffer());
  return correlateAttacks(attacks(reference), envelope);
}

export function correlateAttacks(synth: Float32Array, audio: Float32Array) {
  const correlations: { shift: number; score: number }[] = [];
  for (let shift = -searchFrames; shift <= searchFrames; shift++) {
    let dot = 0, synthEnergy = 0, audioEnergy = 0;
    for (let i = 0; i < synth.length; i++) {
      const sample = audio[i + shift] ?? 0;
      dot += synth[i] * sample;
      synthEnergy += synth[i] ** 2;
      audioEnergy += sample ** 2;
    }
    const score = dot / Math.sqrt(synthEnergy * audioEnergy);
    if (Number.isFinite(score)) correlations.push({ shift, score });
  }
  correlations.sort((a, b) => b.score - a.score);
  const best = correlations[0];
  const competing = best && correlations.find(({ shift }) => Math.abs(shift - best.shift) > 5);
  if (!best || best.score < 0.35 || competing && best.score - competing.score < 0.06) {
    throw new Error("No clear timing match. Compare a short loop and adjust the advance by ear.");
  }
  return Math.round(best.shift * frameSeconds * 1000);
}
