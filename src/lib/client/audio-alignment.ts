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

/** Estimate the dominant note in each frame of an isolated voice. Zero means unvoiced. */
function pitchContour(audio: AudioBuffer, frames: number) {
  const samples = audio.getChannelData(0);
  const hop = Math.round(audio.sampleRate * frameSeconds);
  const minLag = Math.floor(audio.sampleRate / 1050);
  const maxLag = Math.ceil(audio.sampleRate / 75);
  const contour = new Uint8Array(frames);
  const scores = new Float32Array(maxLag + 1);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * hop;
    const length = Math.min(2 * hop, samples.length - start - maxLag);
    if (length < hop) break;
    let energy = 0;
    for (let i = 0; i < length; i += 4) energy += samples[start + i] ** 2;
    if (energy / Math.ceil(length / 4) < 0.000025) continue;
    let peak = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let dot = 0;
      let delayed = 0;
      for (let i = 0; i < length; i += 4) {
        const sample = samples[start + i + lag];
        dot += samples[start + i] * sample;
        delayed += sample ** 2;
      }
      const similarity = delayed ? dot / Math.sqrt(energy * delayed) : 0;
      scores[lag] = similarity;
      peak = Math.max(peak, similarity);
    }
    const threshold = Math.max(0.7, peak * 0.9);
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (scores[lag] < threshold || scores[lag] < scores[lag - 1] || scores[lag] <= scores[lag + 1]) continue;
      contour[frame] = Math.round(69 + 12 * Math.log2(audio.sampleRate / lag / 440));
      break;
    }
  }
  return contour;
}

function timingFeatures(audio: AudioBuffer) {
  const envelope = attacks(audio);
  return { envelope, pitches: pitchContour(audio, envelope.length) };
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
  return { gain: recordingGain(audio), timing: timingFeatures(audio) };
}

/** Compare loudness attacks and the sequence of dominant notes. */
export async function estimateRecordingAdvance(synthWave: Blob, recording: ReturnType<typeof timingFeatures>) {
  const reference = await new OfflineAudioContext(1, 1, 11025).decodeAudioData(await synthWave.arrayBuffer());
  const synth = timingFeatures(reference);
  return correlateAttacks(synth.envelope, recording.envelope, synth.pitches, recording.pitches);
}

export function correlateAttacks(synth: Float32Array, audio: Float32Array, synthPitches?: Uint8Array, audioPitches?: Uint8Array) {
  const correlations: { shift: number; score: number }[] = [];
  const musicalMatches: typeof correlations = [];
  let voicedFrames = 0;
  let previousNote = 0;
  let noteChanges = 0;
  for (const note of synthPitches ?? []) {
    if (!note) continue;
    voicedFrames++;
    if (previousNote && note !== previousNote) noteChanges++;
    previousNote = note;
  }
  const comparePitch = voicedFrames >= 25 && noteChanges >= 3 && synthPitches && audioPitches;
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
    if (comparePitch) {
      let matching = 0;
      for (let i = 0; i < synthPitches.length; i++) {
        const note = synthPitches[i];
        const sung = audioPitches[i + shift];
        if (!note || !sung) continue;
        const distance = Math.abs(note - sung);
        // Sung notes can drift across a semitone boundary. Weaker octave
        // matches also tolerate a fundamental detector favoring a harmonic.
        if (distance === 0) matching++;
        else if (distance === 1) matching += 0.65;
        else if (distance === 12) matching += 0.6;
      }
      const agreement = matching / voicedFrames;
      if (agreement >= 0.5) {
        musicalMatches.push({ shift, score: 0.75 * agreement + 0.25 * (Number.isFinite(score) ? score : 0) });
      }
    }
  }
  musicalMatches.sort((a, b) => b.score - a.score);
  const pitchMatch = musicalMatches[0];
  const pitchAlternative = pitchMatch && musicalMatches.find(({ shift }) => Math.abs(shift - pitchMatch.shift) > 5);
  if (pitchMatch && (!pitchAlternative || pitchMatch.score - pitchAlternative.score >= 0.035)) {
    return Math.round(pitchMatch.shift * frameSeconds * 1000);
  }
  correlations.sort((a, b) => b.score - a.score);
  const best = correlations[0];
  const competing = best && correlations.find(({ shift }) => Math.abs(shift - best.shift) > 5);
  if (!best || best.score < 0.35 || competing && best.score - competing.score < 0.06) {
    throw new Error("No clear timing match. Compare a short loop and adjust the advance by ear.");
  }
  return Math.round(best.shift * frameSeconds * 1000);
}
