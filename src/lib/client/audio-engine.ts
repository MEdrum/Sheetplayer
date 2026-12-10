interface Stem {
  media: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  meter: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  loudness: number;
  ready: Promise<void>;
  level: number;
  lastSeek: number;
  lastRateUpdate: number;
  starting: boolean;
}

const seekTolerance = 0.18;
const correctionInterval = 0.35;

/** Correct small clock differences without a discontinuous media seek. */
export function synchronizedRate(speed: number, error: number): number {
  if (Math.abs(error) < 0.012) return speed;
  const adjustment = Math.max(-speed * 0.04, Math.min(speed * 0.04, error * 0.8));
  return Math.round((speed + adjustment) * 1000) / 1000;
}

/** Aligns pitch-preserving native audio streams to the score transport. */
export class RecordedVoiceEngine {
  private context: AudioContext | null = null;
  private tracks = new Map<string, Stem>();
  private abort = new AbortController();
  private active = false;
  private lastTick = 0;
  private nextMeterAt = 0;

  constructor(private reportError: (message: string) => void) {}

  async prepare(tracks: Record<string, string>, unlock = false): Promise<void> {
    if (!Object.keys(tracks).length || this.abort.signal.aborted) return;
    const context = this.context ??= new AudioContext();
    const resume = context.resume();
    const loaded = Object.entries(tracks).map(async ([voice, url]) => {
      const stem = this.tracks.get(voice) ?? this.load(voice, url, context);
      // Start on the user gesture to authorize later starts driven by score events.
      const prime = unlock && stem.media.paused
        ? stem.media.play().then(() => { if (!this.active) stem.media.pause(); })
        : undefined;
      await Promise.all([stem.ready, prime]);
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
    source.connect(meter).connect(gain).connect(context.destination);
    const stem: Stem = {
      media, source, gain, meter, samples: new Float32Array(meter.fftSize), loudness: 0.2, level: 0,
      lastSeek: -Infinity, lastRateUpdate: -Infinity, starting: false,
      ready: this.waitForMedia(media, voice).catch((error) => {
        if (this.tracks.get(voice) === stem) {
          this.tracks.delete(voice);
          this.disposeStem(stem);
        }
        throw error;
      })
    };
    this.tracks.set(voice, stem);
    media.addEventListener("error", () => {
      if (this.active && this.tracks.get(voice) === stem) this.reportError(`The TeachMe track for ${voice} was interrupted. Try again or choose synthesized playback.`);
    });
    media.src = url;
    return stem;
  }

  private waitForMedia(media: HTMLAudioElement, voice: string): Promise<void> {
    const signal = this.abort.signal;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        media.removeEventListener("canplay", ready);
        media.removeEventListener("error", failed);
        signal.removeEventListener("abort", cancel);
      };
      const ready = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(new Error(`The TeachMe track for ${voice} could not be loaded.`)); };
      const cancel = () => { cleanup(); reject(signal.reason); };
      const timeout = setTimeout(failed, 15000);
      media.addEventListener("canplay", ready, { once: true });
      media.addEventListener("error", failed, { once: true });
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  async cue(seconds: number, speed: number, advance: number): Promise<void> {
    const position = Math.max(0, seconds + advance * speed / 1000);
    await Promise.all([...this.tracks.values()].map(({ media }) => {
      if (media.readyState === 0 || !media.paused) return;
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
    this.mix(levels, output);
    const target = seconds + advance * speed / 1000;
    for (const [voice, stem] of this.tracks) {
      const { media } = stem;
      if (!(levels[voice] > 0) || target < 0 || target >= media.duration) {
        if (!media.paused) media.pause();
        continue;
      }
      if (media.readyState === 0) continue;
      const error = target - media.currentTime;
      const correction = !media.seeking && now - stem.lastSeek > correctionInterval && Math.abs(error) > seekTolerance;
      if ((forced && Math.abs(error) > 0.015) || correction) {
        media.currentTime = target;
        stem.lastSeek = now;
      }
      if (forced || media.paused || (!media.seeking && now - stem.lastRateUpdate > 0.2)) {
        const rate = forced || media.paused || correction ? speed : synchronizedRate(speed, error);
        if (media.playbackRate !== rate) media.playbackRate = rate;
        stem.lastRateUpdate = now;
      }
      if (media.paused && !media.seeking && !stem.starting) {
        stem.starting = true;
        void media.play().catch((error: unknown) => {
          if (this.active && (error as DOMException)?.name !== "AbortError") {
            this.reportError(`The TeachMe track for ${voice} could not start. Try synthesized playback or reopen the score.`);
          }
        }).finally(() => { stem.starting = false; });
      }
    }
  }

  mix(levels: Record<string, number>, output: number): void {
    const context = this.context;
    if (!context || !this.active) return;
    const count = Math.max(1, Object.values(levels).filter((value) => value > 0).length);
    // Reserve peak headroom for the recorded bus and for synthesized parts.
    const headroom = output * 0.48 / (1.5 * count);
    for (const [voice, stem] of this.tracks) {
      const correction = Math.min(1.5, 0.14 / stem.loudness);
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
    }
  }

  private disposeStem(stem: Stem): void {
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
    void this.context?.close();
    this.context = null;
  }
}
