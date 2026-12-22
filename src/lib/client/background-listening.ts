import type { AlphaTabApi, synth } from "@coderline/alphatab";

import { clickSamples, type MetronomeSound } from "./playback-sounds";
import { levelPlaybackSamples } from "./dynamics";
import { recordingGain } from "./recording-gain";

const sampleRate = 22050;
export const maxListeningSeconds = 600;

type TempoBar = { start: number; end: number; tempoChanges: readonly { tick: number; tempo: number }[] };

// AlphaTab's MIDI sequencer starts at 120 BPM before the score's first tempo event.
export function midiPrerollSeconds(tickShift: number, division = 960) {
  return Math.max(0, tickShift) / (division * 2);
}

export function scoreSecondsAtTick(bars: readonly TempoBar[], through: number, initialTempo: number): number {
  let tempo = initialTempo;
  let time = 0;
  for (const bar of bars) {
    if (through <= bar.start) break;
    let tick = bar.start;
    const end = Math.min(through, bar.end);
    for (const change of bar.tempoChanges) {
      if (change.tick >= end) break;
      time += (change.tick - tick) * 60 / (960 * tempo);
      tick = change.tick;
      tempo = change.tempo;
    }
    time += (end - tick) * 60 / (960 * tempo);
    if (through <= bar.end) break;
  }
  return time;
}

function encodeWave(samples: Float32Array, output: number): Blob {
  let peak = 0;
  for (const sample of samples) {
    if (Number.isFinite(sample)) peak = Math.max(peak, Math.abs(sample));
  }
  const gain = output * Math.min(1, 0.92 / peak);
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const wav = new DataView(bytes);
  const label = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) wav.setUint8(offset + i, text.charCodeAt(i));
  };
  label(0, "RIFF");
  wav.setUint32(4, bytes.byteLength - 8, true);
  label(8, "WAVEfmt ");
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  label(36, "data");
  wav.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    wav.setInt16(44 + i * 2, Math.round(samples[i] * gain * 32767), true);
  }
  return new Blob([bytes], { type: "audio/wav" });
}

interface ListeningMix {
  start: number;
  end: number;
  advance: number;
  output: number;
  metronome: boolean;
  metronomeVolume: number;
  levelVolume?: boolean;
  metronomeSound?: MetronomeSound;
  clicks?: { time: number; accent: boolean }[];
  tracks: Map<number, number>;
  transpose: number;
  stems: { url: string; level: number; advance?: number }[];
  playbackRange?: synth.PlaybackRange;
  prerollTicks?: number;
  prerollSeconds?: number;
}

/** Bounces the configured mix to one native media resource before playback. */
export async function renderListeningMix(
  api: AlphaTabApi, options: synth.AudioExportOptions, mix: ListeningMix, signal: AbortSignal
): Promise<Blob> {
  const length = Math.round((mix.end - mix.start) * sampleRate);
  if (!Number.isFinite(length) || length < 1 || length > maxListeningSeconds * sampleRate) {
    throw new Error("Background listening supports up to 10 minutes per mix. Select a shorter loop for longer scores.");
  }
  const samples = new Float32Array(length);
  const downloadStem = async (url: string) => {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error("A TeachMe track could not be loaded for background listening.");
    return response.arrayBuffer();
  };
  // Keep at most one download ahead of the decoder, starting alongside synthesis.
  const prefetchStem = (index: number) => {
    const stem = mix.stems[index];
    if (!stem) return undefined;
    const pending = downloadStem(stem.url);
    void pending.catch(() => undefined); // Observed when its turn reaches the decoder.
    return pending;
  };
  let pendingStem = prefetchStem(0);
  const nativeClick = mix.metronome && (!mix.metronomeSound || mix.metronomeSound === "default");
  if (nativeClick || [...mix.tracks.values()].some((level) => level > 0)) {
    // Render the soundfont at AlphaTab's default rate, then downmix and halve the rate for storage.
    options.sampleRate = sampleRate * 2;
    options.useSyncPoints = false;
    options.masterVolume = 0.45;
    options.metronomeVolume = nativeClick ? mix.metronomeVolume : 0;
    options.trackVolume = mix.tracks;
    options.trackTranspositionPitches = new Map([...mix.tracks.keys()].map((index) => [index, mix.transpose]));
    const shift = mix.prerollTicks ?? 0;
    options.playbackRange = mix.playbackRange ? {
      startTick: mix.playbackRange.startTick + shift, endTick: mix.playbackRange.endTick + shift
    } : undefined;
    const exporter = await api.exportAudio(options);
    try {
      let written = 0;
      let skip = mix.playbackRange ? 0 : Math.round((mix.prerollSeconds ?? 0) * sampleRate);
      while (written < length) {
        signal.throwIfAborted();
        const chunk = await exporter.render(1500);
        if (!chunk?.samples.length) break;
        for (let i = 0; i + 3 < chunk.samples.length && written < length; i += 4) {
          if (skip > 0) { skip--; continue; }
          samples[written++] = (chunk.samples[i] + chunk.samples[i + 1] + chunk.samples[i + 2] + chunk.samples[i + 3]) / 4;
        }
      }
    } finally {
      exporter.destroy();
    }
  }

  if (mix.metronome && mix.metronomeSound && mix.metronomeSound !== "default") {
    const normal = clickSamples(mix.metronomeSound, false, sampleRate);
    const accented = clickSamples(mix.metronomeSound, true, sampleRate);
    for (const { time, accent } of mix.clicks ?? []) {
      const offset = Math.round((time - mix.start) * sampleRate);
      if (offset < 0 || offset >= length) continue;
      const click = accent ? accented : normal;
      for (let i = 0; i < Math.min(click.length, length - offset); i++) samples[offset + i] += click[i] * mix.metronomeVolume;
    }
  }

  if (mix.stems.length) {
    const decoder = new OfflineAudioContext(1, 1, sampleRate);
    for (const [index, stem] of mix.stems.entries()) {
      const start = Math.round((mix.start + (mix.advance + (stem.advance ?? 0)) / 1000) * sampleRate);
      signal.throwIfAborted();
      const bytes = await pendingStem!;
      pendingStem = prefetchStem(index + 1);
      const audio = await decoder.decodeAudioData(bytes);
      signal.throwIfAborted();
      const normalization = recordingGain(audio);
      const left = audio.getChannelData(0);
      const right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left;
      const gain = stem.level * normalization * 0.48 / (1.5 * mix.stems.length);
      for (let i = Math.max(0, -start); i < Math.min(length, left.length - start); i++) {
        samples[i] += (left[i + start] + right[i + start]) / 2 * gain;
      }
    }
  }
  signal.throwIfAborted();
  const output = mix.levelVolume ? await levelPlaybackSamples(samples, sampleRate) : samples;
  signal.throwIfAborted();
  return encodeWave(output, mix.output);
}
