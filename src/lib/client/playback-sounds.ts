export const metronomeSounds = [
  { id: "default", label: "Classic click" },
  { id: "wood", label: "Woodblock" },
  { id: "claves", label: "Claves" },
  { id: "rim", label: "Rim click" },
  { id: "bell", label: "Cowbell" },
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

const clickTones = {
  wood: { duration: 0.045, frequency: 820, decay: 105, overtone: 2.73, overtoneLevel: 0.35 },
  claves: { duration: 0.032, frequency: 1550, decay: 155, overtone: 1.67, overtoneLevel: 0.18 },
  rim: { duration: 0.024, frequency: 1180, decay: 185, overtone: 3.2, overtoneLevel: 0.7 },
  bell: { duration: 0.095, frequency: 570, decay: 48, overtone: 1.49, overtoneLevel: 0.85 },
  beep: { duration: 0.075, frequency: 660, decay: 55, overtone: 1, overtoneLevel: 0 }
};

export function clickSamples(sound: Exclude<MetronomeSound, "default">, accent: boolean, rate: number) {
  const { duration, frequency, decay, overtone, overtoneLevel } = clickTones[sound];
  const length = Math.round(rate * duration);
  const angularFrequency = 2 * Math.PI * frequency * (accent ? 1.5 : 1);
  return Float32Array.from({ length }, (_, index) => {
    const t = index / rate;
    const phase = angularFrequency * t;
    const wave = (Math.sin(phase) + overtoneLevel * Math.sin(phase * overtone)) / (1 + overtoneLevel);
    const envelope = Math.min(1, t / 0.002) * Math.exp(-t * decay) * (1 - index / length);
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
