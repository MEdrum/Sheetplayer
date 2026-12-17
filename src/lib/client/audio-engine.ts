import { DriftTempo, RecordingSync, recordingFadeSeconds } from "./recording-sync";

import type { PlaybackMix } from "./dynamics";

interface Stem {
  abort: AbortController;
  media: HTMLAudioElement;
  url: string;
  advance: number;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  meter: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  loudness: number;
  sync: RecordingSync;
  tempo: DriftTempo;
  level: number;
  starting: boolean;
}

/** Aligns pitch-preserving native audio streams to the score transport. */
export class RecordedVoiceEngine {
  private context: AudioContext | null = null;
  private tracks = new Map<string, Stem>();
  private abort = new AbortController();
  private active = false;
  private mixOutput?: PlaybackMix;
  private lastTick = 0;
  private gains: Record<string, number> = {};

  setOutput(output: PlaybackMix | undefined) {
    if (!output || this.context) return;
    this.mixOutput = output;
    this.context = output.context;
  }

  setGains(gains: Record<string, number>) {
    this.gains = gains;
  }

  private offsets: Record<string, number> = {};

  setOffsets(offsets: Record<string, number>) {
    this.offsets = offsets;
  }
  private nextMeterAt = 0;

  constructor(private reportError: (voice: string, url: string, reason: string) => void) {}

  preload(tracks: Record<string, string>): void {
    if (!Object.keys(tracks).length || this.abort.signal.aborted) return;
    const context = this.context ??= new AudioContext();
    for (const [voice, url] of Object.entries(tracks)) {
      const existing = this.tracks.get(voice);
      if (existing?.url === url) continue;
      if (existing) {
        this.tracks.delete(voice);
        this.disposeStem(existing);
      }
      this.load(voice, url, context);
    }
  }

  async prepare(tracks: Record<string, string>, unlock = false): Promise<void> {
    for (const [voice, stem] of this.tracks) {
      if (!Object.hasOwn(tracks, voice)) {
        this.tracks.delete(voice);
        this.disposeStem(stem);
      }
    }
    this.preload(tracks);
    const context = this.context;
    if (!unlock || !context || !Object.keys(tracks).length || this.abort.signal.aborted) return;
    const resume = context.resume();
    const loaded = Object.keys(tracks).map(async (voice) => {
      const stem = this.tracks.get(voice);
      if (!stem) return;
      // Prime on the user gesture, but a delayed play promise must not hold up the score.
      if (stem.media.paused) void stem.media.play().then(() => {
        if (!this.active) stem.media.pause();
      }).catch(() => undefined);
      try {
        await this.waitForMedia(stem);
      } catch (error) {
        this.failStem(voice, stem, error instanceof Error ? error.message : "The recording could not be loaded.");
      }
    });
    await Promise.all([resume, ...loaded]);
  }

  private load(voice: string, url: string, context: AudioContext): Stem {
    const media = new Audio();
    media.preload = "auto";
    media.preservesPitch = true;
    const source = context.createMediaElementSource(media);
    const gain = context.createGain();
    gain.gain.value = 0;
    const meter = context.createAnalyser();
    meter.fftSize = 4096;
    source.connect(meter).connect(gain).connect(this.mixOutput?.input ?? context.destination);
    const stem: Stem = {
      abort: new AbortController(), media, url, advance: NaN, source, gain, meter, samples: new Float32Array(meter.fftSize), loudness: 0.2, level: 0,
      sync: new RecordingSync(), tempo: new DriftTempo(), starting: false
    };
    this.tracks.set(voice, stem);
    media.addEventListener("error", () => {
      if (this.active) this.failStem(voice, stem, "The recording was interrupted.");
    });
    media.src = url;
    return stem;
  }

  private waitForMedia({ media, abort }: Stem): Promise<void> {
    const signal = abort.signal;
    if (media.readyState >= 3 && !media.error) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        media.removeEventListener("canplay", ready);
        media.removeEventListener("error", failed);
        signal.removeEventListener("abort", cancel);
      };
      const ready = () => { cleanup(); resolve(); };
      const failed = () => {
        cleanup();
        const code = media.error?.code;
        const reason = code === 2 ? "A network error interrupted the download." :
          code === 3 ? "The browser could not decode the audio." :
          "The file is unavailable or the browser does not support its audio format.";
        reject(new Error(reason));
      };
      const cancel = () => { cleanup(); reject(signal.reason); };
      const timeout = setTimeout(() => { cleanup(); reject(new Error("Loading timed out.")); }, 6500);
      media.addEventListener("canplay", ready, { once: true });
      media.addEventListener("error", failed, { once: true });
      signal.addEventListener("abort", cancel, { once: true });
      if (media.error) failed();
    });
  }

  async cue(seconds: number, speed: number, advance: number): Promise<void> {
    await Promise.all([...this.tracks].map(([voice, { media }]) => {
      const position = Math.max(0, seconds + (advance + (this.offsets[voice] ?? 0)) / 1000);
      if (media.readyState === 0) return;
      if (!media.paused) media.pause();
      media.playbackRate = speed;
      if (Math.abs(media.currentTime - position) < 0.012) return;
      media.currentTime = Math.min(position, media.duration);
      if (!media.seeking) return;
      return new Promise<void>((resolve) => {
        const signal = this.abort.signal;
        const done = () => {
          clearTimeout(timeout);
          media.removeEventListener("seeked", done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timeout = setTimeout(done, 1000);
        media.addEventListener("seeked", done, { once: true });
        signal.addEventListener("abort", done, { once: true });
      });
    }));
  }

  synchronize(seconds: number, tick: number, speed: number, levels: Record<string, number>, output: number, seek: boolean, advance = 0): void {
    const context = this.context;
    if (!context || context.state !== "running") return;
    const forced = !this.active || seek || tick < this.lastTick;
    this.active = true;
    this.lastTick = tick;
    const now = context.currentTime;
    if (now >= this.nextMeterAt) {
      this.nextMeterAt = now + 0.25;
      for (const stem of this.tracks.values()) {
        if (stem.media.paused || stem.media.seeking) continue;
        stem.meter.getFloatTimeDomainData(stem.samples);
        let sum = 0;
        for (const sample of stem.samples) sum += sample * sample;
        const rms = Math.sqrt(sum / stem.samples.length);
        if (rms > 0.025) stem.loudness += (rms - stem.loudness) * (rms > stem.loudness ? 0.32 : 0.05);
      }
    }
    // The score clock can lag native media slightly. Match a new stem to one already playing.
    let joiningPosition = seconds;
    if (!forced && [...this.tracks.values()].some((stem) => Number.isNaN(stem.advance))) {
      for (const [voice, stem] of this.tracks) {
        if (!(levels[voice] > 0) || stem.media.paused || stem.media.seeking || stem.sync.quiet || stem.level <= 0) continue;
        const position = stem.media.currentTime - stem.advance / 1000;
        if (Math.abs(position - seconds) <= 0.35) {
          joiningPosition = position;
          break;
        }
      }
    }
    for (const [voice, stem] of this.tracks) {
      const combinedAdvance = advance + (this.offsets[voice] ?? 0);
      const target = (Number.isNaN(stem.advance) ? joiningPosition : seconds) + combinedAdvance / 1000;
      const advanceChanged = combinedAdvance !== stem.advance;
      const { media } = stem;
      if (!(levels[voice] > 0) || target < 0 || target >= media.duration) {
        if (!media.paused) media.pause();
        stem.sync.reset();
        stem.tempo.reset();
        continue;
      }
      if (media.readyState === 0) continue;
      stem.advance = combinedAdvance;
      const error = target - media.currentTime;
      const jump = forced || advanceChanged || (media.paused && !stem.sync.quiet && !stem.starting);
      const ready = !media.seeking && media.readyState >= 3;
      const audible = !media.paused && stem.level > 0;
      const action = stem.sync.update(now, error, ready, audible, jump);
      const rate = speed * (jump || stem.sync.quiet || !ready || !audible
        ? stem.tempo.reset(now) : stem.tempo.update(now, error));
      if (media.playbackRate !== rate) media.playbackRate = rate;
      if (action === "fade") {
        const gain = stem.gain.gain;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(gain.value, now);
        gain.linearRampToValueAtTime(0, now + recordingFadeSeconds);
        stem.level = 0;
      } else if (action === "seek") {
        media.currentTime = target;
      }
      if (media.paused && !media.seeking && !stem.sync.quiet && !stem.starting) {
        stem.starting = true;
        void media.play().catch((error: unknown) => {
          if (this.active && (error as DOMException)?.name !== "AbortError") {
            this.failStem(voice, stem, "The browser could not start the recording.");
          }
        }).finally(() => { stem.starting = false; });
      }
    }
    this.mix(levels, output);
  }

  mix(levels: Record<string, number>, output: number): void {
    const context = this.context;
    if (!context || !this.active) return;
    const count = Math.max(1, Object.values(levels).filter((value) => value > 0).length);
    // Reserve peak headroom for the recorded bus and for synthesized parts.
    const headroom = output * 0.48 / (1.5 * count);
    for (const [voice, stem] of this.tracks) {
      if (Number.isNaN(stem.advance) || stem.sync.quiet) continue;
      const correction = this.gains[stem.url] ?? Math.min(1.5, 0.14 / stem.loudness);
      const level = (levels[voice] ?? 0) * correction * headroom;
      if (stem.level === level) continue;
      stem.gain.gain.setTargetAtTime(level, context.currentTime, 0.015);
      stem.level = level;
    }
  }

  stop(): void {
    this.active = false;
    this.lastTick = 0;
    const now = this.context?.currentTime ?? 0;
    for (const stem of this.tracks.values()) {
      if (!stem.media.paused) stem.media.pause();
      stem.gain.gain.cancelScheduledValues(now);
      stem.gain.gain.value = 0;
      stem.level = 0;
      stem.sync.reset();
      stem.tempo.reset();
    }
  }

  private failStem(voice: string, stem: Stem, reason: string): void {
    if (this.abort.signal.aborted || this.tracks.get(voice) !== stem) return;
    this.tracks.delete(voice);
    this.disposeStem(stem);
    this.reportError(voice, stem.url, reason);
  }

  private disposeStem(stem: Stem): void {
    stem.abort.abort();
    stem.media.pause();
    stem.media.removeAttribute("src");
    stem.media.load();
    stem.source.disconnect();
    stem.meter.disconnect();
    stem.gain.disconnect();
  }

  destroy(): void {
    this.abort.abort();
    this.stop();
    for (const stem of this.tracks.values()) this.disposeStem(stem);
    this.tracks.clear();
    if (!this.mixOutput) void this.context?.close();
    this.context = null;
  }
}
