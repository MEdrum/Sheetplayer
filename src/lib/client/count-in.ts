/** Schedule a count-in independently of the score transport so it can be canceled. */
export async function playCountIn(beats: number, interval: number, volume: number, signal: AbortSignal) {
  const audio = new AudioContext();
  try {
    await audio.resume();
    signal.throwIfAborted();
    const start = audio.currentTime + 0.03;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    gain.gain.value = 0;
    oscillator.connect(gain).connect(audio.destination);
    for (let beat = 0; beat < beats; beat++) {
      const time = start + beat * interval;
      oscillator.frequency.setValueAtTime(beat ? 880 : 1320, time);
      gain.gain.setValueAtTime(volume * 0.18, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + Math.min(0.07, interval / 2));
      gain.gain.setValueAtTime(0, time + Math.min(0.08, interval * 0.75));
    }
    await new Promise<void>((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      oscillator.onended = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      oscillator.start(start);
      oscillator.stop(start + beats * interval);
    });
  } finally {
    await audio.close();
  }
}
