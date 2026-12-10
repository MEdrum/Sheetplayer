/** Plays pitch references independently of the score transport and its mixer. */
export class PitchPreview {
  private context?: AudioContext;
  private active = new Set<OscillatorNode>();
  private generation = 0;

  async play(pitches: number[], volume: number, spacing = 0.62, duration?: number, endingChord: number[] = []) {
    return this.playGroups(pitches.map((pitch) => [pitch]), volume, spacing, duration, endingChord);
  }

  async playGroups(groups: number[][], volume: number, spacing = 0.62, duration?: number, endingChord: number[] = []) {
    const sequence = groups.filter((group) => group.length > 0);
    this.stop();
    if ((!sequence.length && !endingChord.length) || volume <= 0) return;
    const generation = this.generation;
    const context = this.context ??= new AudioContext();
    if (context.state !== "running") await context.resume();
    if (generation !== this.generation) return;

    const start = context.currentTime + 0.015;
    const scheduled = sequence.flatMap((group, index) => group.map((pitch) => ({ pitch, group: index })));
    const referenceCount = scheduled.length;
    scheduled.push(...endingChord.map((pitch) => ({ pitch, group: sequence.length })));
    scheduled.forEach(({ pitch, group }) => {
      const chord = group === sequence.length;
      const onset = start + Math.min(group, sequence.length) * spacing;
      const end = onset + (duration ?? (spacing === 0 || sequence.length === 1 ? 0.32 : 0.44));
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "triangle";
      oscillator.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
      gain.gain.setValueAtTime(0.0001, onset);
      const voices = chord ? endingChord.length : spacing === 0 ? referenceCount : sequence[group].length;
      const level = volume / voices;
      const peak = Math.max(0.0001, level * 0.22);
      gain.gain.exponentialRampToValueAtTime(peak, onset + 0.02);
      if (duration !== undefined) gain.gain.setValueAtTime(peak, onset + duration * 0.75);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      oscillator.connect(gain).connect(context.destination);
      this.active.add(oscillator);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
        this.active.delete(oscillator);
      };
      oscillator.start(onset);
      oscillator.stop(end);
    });
  }

  stop() {
    this.generation++;
    for (const oscillator of this.active) oscillator.stop();
    this.active.clear();
  }

  async destroy() {
    this.stop();
    await this.context?.close();
  }
}
