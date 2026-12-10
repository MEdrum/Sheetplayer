interface ActiveSource {
  source: AudioBufferSourceNode;
  gain: GainNode;
  level: number;
}

/** Schedules TeachMe stems against one Web Audio clock and follows the score transport. */
export class RecordedVoiceEngine {
  private context: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<void>>();
  private active = new Map<string, ActiveSource>();
  private abort = new AbortController();
  private anchor: { seconds: number; at: number; speed: number } | null = null;
  private lastTick = 0;

  async prepare(tracks: Record<string, string>): Promise<void> {
    if (!Object.keys(tracks).length || this.abort.signal.aborted) return;
    const context = this.context ??= new AudioContext();
    const resume = context.resume();
    const loads = Object.entries(tracks).map(([voice, url]) => this.load(voice, url, context));
    await Promise.all([resume, ...loads]);
  }

  private load(voice: string, url: string, context: AudioContext): Promise<void> {
    if (this.buffers.has(voice)) return Promise.resolve();
    const pending = this.pending.get(voice);
    if (pending) return pending;
    const request = (async () => {
      const response = await fetch(url, { signal: this.abort.signal });
      if (!response.ok) throw new Error(`The TeachMe track for ${voice} could not be loaded.`);
      const buffer = await context.decodeAudioData(await response.arrayBuffer());
      if (!this.abort.signal.aborted) this.buffers.set(voice, buffer);
    })().finally(() => this.pending.delete(voice));
    this.pending.set(voice, request);
    return request;
  }

  synchronize(seconds: number, tick: number, speed: number, levels: Record<string, number>, seek: boolean): void {
    const context = this.context;
    if (!context || context.state !== "running") return;
    const predicted = this.anchor && this.anchor.seconds + (context.currentTime - this.anchor.at) * this.anchor.speed;
    if (!this.anchor || seek || tick < this.lastTick || speed !== this.anchor.speed
      || (predicted !== null && Math.abs(predicted - seconds) > 0.18)) {
      this.stop();
      this.anchor = { seconds, at: context.currentTime, speed };
    }
    this.lastTick = tick;
    this.mix(levels);
  }

  mix(levels: Record<string, number>): void {
    const context = this.context;
    const anchor = this.anchor;
    if (!context || !anchor) return;
    const now = context.currentTime;
    for (const [voice, active] of this.active) {
      const level = levels[voice] ?? 0;
      if (active.level !== level) {
        active.gain.gain.setTargetAtTime(level, now, 0.015);
        active.level = level;
      }
    }
    for (const [voice, volume] of Object.entries(levels)) {
      const buffer = this.buffers.get(voice);
      const offset = Math.max(0, anchor.seconds + (now - anchor.at) * anchor.speed);
      if (!buffer || this.active.has(voice) || volume === 0 || offset >= buffer.duration) continue;
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.playbackRate.value = anchor.speed;
      gain.gain.value = volume;
      source.connect(gain).connect(context.destination);
      source.start(now, offset);
      this.active.set(voice, { source, gain, level: volume });
    }
  }

  stop(): void {
    for (const { source, gain } of this.active.values()) {
      source.stop();
      source.disconnect();
      gain.disconnect();
    }
    this.active.clear();
    this.anchor = null;
  }

  destroy(): void {
    this.abort.abort();
    this.stop();
    void this.context?.close();
    this.context = null;
    this.buffers.clear();
  }
}
