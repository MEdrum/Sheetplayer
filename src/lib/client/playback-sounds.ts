export const metronomeSounds = [
  { id: "default", label: "Classic click" },
  { id: "wood", label: "Woodblock" },
  { id: "beep", label: "Electronic beep" }
] as const;

export type MetronomeSound = typeof metronomeSounds[number]["id"];

export const synthSounds = [
  { program: -1, label: "Score instruments" },
  { program: 0, label: "Piano" },
  { program: 11, label: "Vibraphone" },
  { program: 19, label: "Organ" },
  { program: 52, label: "Choir" },
  { program: 53, label: "Voice oohs" },
  { program: 73, label: "Flute" }
] as const;

export function clickSamples(sound: Exclude<MetronomeSound, "default">, accent: boolean, rate: number) {
  const wood = sound === "wood";
  const length = Math.round(rate * (wood ? 0.045 : 0.075));
  const frequency = (wood ? 820 : 660) * (accent ? 1.5 : 1);
  return Float32Array.from({ length }, (_, index) => {
    const t = index / rate;
    const phase = 2 * Math.PI * frequency * t;
    const wave = wood ? (Math.sin(phase) + 0.35 * Math.sin(phase * 2.73)) / 1.35 : Math.sin(phase);
    const envelope = Math.min(1, t / 0.002) * Math.exp(-t * (wood ? 105 : 55)) * (1 - index / length);
    return wave * envelope * (accent ? 0.25 : 0.19);
  });
}

export function scheduleClick(
  context: AudioContext, samples: Float32Array<ArrayBuffer>, volume: number, when = context.currentTime, destination: AudioNode = context.destination
) {
  const buffer = context.createBuffer(1, samples.length, context.sampleRate);
  buffer.copyToChannel(samples, 0);
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = buffer;
  gain.gain.value = volume;
  source.connect(gain).connect(destination);
  source.onended = () => { source.disconnect(); gain.disconnect(); };
  source.start(when);
}
