import type { AlphaTabApi } from "@coderline/alphatab";

const makeup = 2;

function compressorFor(context: BaseAudioContext) {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -36;
  compressor.knee.value = 12;
  compressor.ratio.value = 3.5;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.22;
  return compressor;
}

export class PlaybackMix {
  readonly input: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly output: GainNode;
  private readonly compressor: DynamicsCompressorNode;

  constructor(readonly context: AudioContext) {
    this.input = context.createGain();
    this.dry = context.createGain();
    this.wet = context.createGain();
    this.output = context.createGain();
    this.compressor = compressorFor(context);
    this.wet.gain.value = 0;
    this.input.connect(this.dry).connect(this.output);
    this.input.connect(this.compressor).connect(this.wet).connect(this.output);
    this.output.connect(context.destination);
  }

  update(volume: number, leveling: boolean) {
    const now = this.context.currentTime;
    this.dry.gain.setTargetAtTime(leveling ? 0 : 1, now, 0.01);
    this.wet.gain.setTargetAtTime(leveling ? makeup : 0, now, 0.01);
    this.output.gain.setTargetAtTime(volume, now, 0.01);
  }

  disconnect() {
    this.input.disconnect();
    this.dry.disconnect();
    this.wet.disconnect();
    this.compressor.disconnect();
    this.output.disconnect();
  }
}

type SynthOutput = NonNullable<AlphaTabApi["player"]>["output"] & {
  context?: AudioContext;
  _audioNode?: AudioNode;
  _worklet?: AudioNode;
  _operations?: Promise<void>;
};

export function attachPlaybackMix(api: AlphaTabApi, signal: AbortSignal) {
  // AlphaTab 1.9 constructs a new output node on each play. Route that node to our mix.
  const output = api.player?.output as SynthOutput | undefined;
  const context = output?.context;
  if (!output || !context || signal.aborted) return;
  const mix = new PlaybackMix(context);
  const originalPlay = output.play;
  const routed = new WeakSet<AudioNode>();
  const route = () => {
    const node = output._worklet ?? output._audioNode;
    if (!node || routed.has(node) || signal.aborted) return;
    node.disconnect(context.destination);
    node.connect(mix.input);
    routed.add(node);
  };
  output.play = () => {
    originalPlay.call(output);
    if (output._operations) void output._operations.then(route);
    else route();
  };
  signal.addEventListener("abort", () => {
    output.play = originalPlay;
    mix.disconnect();
  }, { once: true });
  return mix;
}

export async function levelPlaybackSamples(samples: Float32Array<ArrayBuffer>, sampleRate: number) {
  const context = new OfflineAudioContext(1, samples.length, sampleRate);
  const buffer = context.createBuffer(1, samples.length, sampleRate);
  buffer.copyToChannel(samples, 0);
  const source = context.createBufferSource();
  const gain = context.createGain();
  gain.gain.value = makeup;
  source.buffer = buffer;
  source.connect(compressorFor(context)).connect(gain).connect(context.destination);
  source.start();
  return (await context.startRendering()).getChannelData(0);
}
