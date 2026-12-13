export function fftSize(minimum: number) {
  return 2 ** Math.ceil(Math.log2(Math.max(2, minimum)));
}

/** In-place radix-2 FFT with a reusable plan. */
export class AlignmentFFT {
  private reverse: Uint32Array;
  private cosine: Float64Array;
  private sine: Float64Array;

  constructor(private size: number) {
    this.reverse = new Uint32Array(size);
    this.cosine = new Float64Array(size / 2);
    this.sine = new Float64Array(size / 2);
    for (let i = 1; i < size; i++) this.reverse[i] = (this.reverse[i >> 1] >> 1) | ((i & 1) * (size >> 1));
    for (let i = 0; i < size / 2; i++) {
      const angle = 2 * Math.PI * i / size;
      this.cosine[i] = Math.cos(angle);
      this.sine[i] = -Math.sin(angle);
    }
  }

  transform(real: Float64Array, imaginary: Float64Array, inverse = false) {
    const { size, reverse, cosine, sine } = this;
    for (let i = 0; i < size; i++) {
      const j = reverse[i];
      if (j <= i) continue;
      const r = real[i], im = imaginary[i];
      real[i] = real[j]; imaginary[i] = imaginary[j];
      real[j] = r; imaginary[j] = im;
    }
    for (let span = 2; span <= size; span *= 2) {
      const half = span / 2, step = size / span;
      for (let start = 0; start < size; start += span) {
        for (let i = 0; i < half; i++) {
          const left = start + i, right = left + half;
          const c = cosine[i * step], s = sine[i * step] * (inverse ? -1 : 1);
          const r = c * real[right] - s * imaginary[right];
          const im = s * real[right] + c * imaginary[right];
          real[right] = real[left] - r; imaginary[right] = imaginary[left] - im;
          real[left] += r; imaginary[left] += im;
        }
      }
    }
    if (inverse) for (let i = 0; i < size; i++) {
      real[i] /= size;
      imaginary[i] /= size;
    }
  }
}
