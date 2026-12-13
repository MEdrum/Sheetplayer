interface Stem {
  media: HTMLAudioElement;
  url: string;
  advance: number;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  meter: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  loudness: number;
  filteredDrift: number;
  level: number;
  lastSeek: number;
  driftSince: number | null;
  starting: boolean;
}

const recoveryThreshold = 0.16;
const recoveryHold = 0.4;

export function correctedRecordingRate(speed: number, drift: number) {
  if (Math.abs(drift) < 0.035) return speed;
  return speed * (1 + Math.max(-0.02, Math.min(0.02, drift * 0.15)));
}

/** Aligns pitch-preserving native audio streams to the score transport. */
export class RecordedVoiceEngine {
  private context: AudioContext | null = null;
  private tracks = new Map<string, Stem>();
  private abort = new AbortController();
  private active = false;
  private lastTick = 0;
  private gains: Record<string, number> = {};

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
        await this.waitForMedia(stem.media);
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
    source.connect(meter).connect(gain).connect(context.destination);
    const stem: Stem = {
      media, url, advance: NaN, source, gain, meter, samples: new Float32Array(meter.fftSize), loudness: 0.2, level: 0,
      lastSeek: -Infinity, driftSince: null, filteredDrift: 0, starting: false
    };
    this.tracks.set(voice, stem);
    media.addEventListener("error", () => {
      if (this.active) this.failStem(voice, stem, "The recording was interrupted.");
    });
    media.src = url;
    return stem;
  }

  private waitForMedia(media: HTMLAudioElement): Promise<void> {
    const signal = this.abort.signal;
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
    this.mix(levels, output);
    for (const [voice, stem] of this.tracks) {
      const combinedAdvance = advance + (this.offsets[voice] ?? 0);
      const target = seconds + combinedAdvance / 1000;
      const advanceChanged = combinedAdvance !== stem.advance;
      stem.advance = combinedAdvance;
      const { media } = stem;
      if (!(levels[voice] > 0) || target < 0 || target >= media.duration) {
        if (!media.paused) media.pause();
        continue;
      }
      if (media.readyState === 0) continue;
      const error = target - media.currentTime;
      // Average clock jitter, gently correct smaller drift, and seek only on larger sustained errors.
      const steady = !forced && !advanceChanged && !media.seeking && !media.paused && now - stem.lastSeek > 0.25;
      stem.filteredDrift = steady ? stem.filteredDrift * 0.72 + error * 0.28 : 0;
      if (!steady || Math.abs(stem.filteredDrift) < recoveryThreshold) stem.driftSince = null;
      else stem.driftSince ??= now;
      const recover = stem.driftSince !== null && now - stem.driftSince >= recoveryHold;
      const starting = media.paused && !media.seeking && !stem.starting && now - stem.lastSeek > 0.2;
      if (recover || ((forced || advanceChanged || starting) && Math.abs(error) > (advanceChanged ? 0.004 : 0.025))) {
        media.currentTime = target;
        stem.lastSeek = now;
        stem.driftSince = null;
        stem.filteredDrift = 0;
      }
      const rate = correctedRecordingRate(speed, stem.filteredDrift);
      if (Math.abs(media.playbackRate - rate) >= 0.002 || (!steady && media.playbackRate !== speed)) media.playbackRate = rate;
      if (media.paused && !media.seeking && !stem.starting) {
        stem.starting = true;
        void media.play().catch((error: unknown) => {
          if (this.active && (error as DOMException)?.name !== "AbortError") {
            this.failStem(voice, stem, "The browser could not start the recording.");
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
      stem.filteredDrift = 0;
      stem.driftSince = null;
    }
  }

  private failStem(voice: string, stem: Stem, reason: string): void {
    if (this.abort.signal.aborted || this.tracks.get(voice) !== stem) return;
    this.tracks.delete(voice);
    this.disposeStem(stem);
    this.reportError(voice, stem.url, reason);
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
