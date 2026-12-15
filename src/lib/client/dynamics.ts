/** Mild downward compression with limited makeup gain. Silence is never raised by more than 3 dB. */
export function recordingCompressor(context: BaseAudioContext) {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.knee.value = 12;
  compressor.ratio.value = 2.5;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.18;
  return compressor;
}

export const compressionMakeup = Math.SQRT2;
