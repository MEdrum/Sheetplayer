import { clickSamples, scheduleClick, type MetronomeSound } from "./playback-sounds";

/** Schedule a count-in independently of the score transport so it can be canceled. */
export async function playCountIn(beats: number, interval: number, volume: number, signal: AbortSignal, pitches: readonly number[] = [], sound: MetronomeSound = "default", metronomeVolume = 1) {
  const audio = new AudioContext();
  try {
    await audio.resume();
    signal.throwIfAborted();
    const start = audio.currentTime + 0.03;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    gain.gain.value = 0;
    oscillator.connect(gain).connect(audio.destination);
    const clickVolume = volume * metronomeVolume;
    for (let beat = 0; beat < beats; beat++) {
      const time = start + beat * interval;
      oscillator.frequency.setValueAtTime(beat ? 880 : 1320, time);
      if (clickVolume > 0 && sound !== "default") scheduleClick(audio, clickSamples(sound, beat === 0, audio.sampleRate), clickVolume, time);
      if (clickVolume > 0 && sound === "default") {
        gain.gain.setValueAtTime(clickVolume * 0.18, time);
        gain.gain.exponentialRampToValueAtTime(0.0001, time + Math.min(0.07, interval / 2));
        gain.gain.setValueAtTime(0, time + Math.min(0.08, interval * 0.75));
      }
    }
    const duration = beats * interval;
    if (volume > 0) for (const pitch of pitches) {
      const tone = audio.createOscillator();
      const envelope = audio.createGain();
      const level = Math.max(0.0001, volume * 0.16 / pitches.length);
      tone.type = "triangle";
      tone.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
      envelope.gain.setValueAtTime(0.0001, start);
      envelope.gain.exponentialRampToValueAtTime(level, start + Math.min(0.02, duration * 0.15));
      envelope.gain.setValueAtTime(level, start + duration * 0.65);
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration * 0.86);
      tone.connect(envelope).connect(audio.destination);
      tone.start(start);
      tone.stop(start + duration * 0.9);
    }
    await new Promise<void>((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      oscillator.onended = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      oscillator.start(start);
      oscillator.stop(start + duration);
    });
  } finally {
    await audio.close();
  }
}
