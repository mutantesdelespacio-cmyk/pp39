export const SPECTRUM_BAND_COUNT = 16;
export const SPECTRUM_FFT_SIZE = 2048;

export type MasterSpectrumTuple = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface SpectrumBandDef {
  id: string;
  label: string;
  centerHz: number;
  minHz: number;
  maxHz: number;
}

export const SPECTRUM_BAND_DEFS: ReadonlyArray<SpectrumBandDef> = [
  { id: '45', label: '45', centerHz: 45, minHz: 32, maxHz: 56 },
  { id: '70', label: '70', centerHz: 70, minHz: 56, maxHz: 85 },
  { id: '100', label: '100', centerHz: 100, minHz: 85, maxHz: 122 },
  { id: '150', label: '150', centerHz: 150, minHz: 122, maxHz: 182 },
  { id: '220', label: '220', centerHz: 220, minHz: 182, maxHz: 270 },
  { id: '330', label: '330', centerHz: 330, minHz: 270, maxHz: 400 },
  { id: '500', label: '500', centerHz: 500, minHz: 400, maxHz: 600 },
  { id: '750', label: '750', centerHz: 750, minHz: 600, maxHz: 900 },
  { id: '1.1k', label: '1.1k', centerHz: 1100, minHz: 900, maxHz: 1350 },
  { id: '1.7k', label: '1.7k', centerHz: 1700, minHz: 1350, maxHz: 2050 },
  { id: '2.5k', label: '2.5k', centerHz: 2500, minHz: 2050, maxHz: 3100 },
  { id: '3.8k', label: '3.8k', centerHz: 3800, minHz: 3100, maxHz: 4600 },
  { id: '5.6k', label: '5.6k', centerHz: 5600, minHz: 4600, maxHz: 6900 },
  { id: '8.2k', label: '8.2k', centerHz: 8200, minHz: 6900, maxHz: 10200 },
  { id: '12k', label: '12k', centerHz: 12000, minHz: 10200, maxHz: 14500 },
  { id: '16k', label: '16k', centerHz: 16000, minHz: 14500, maxHz: 19500 },
];

export function createIdleMasterSpectrum(): MasterSpectrumTuple {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
}

export function masterSpectrumEqual(
  a: ReadonlyArray<number>,
  b: ReadonlyArray<number>
): boolean {
  for (let i = 0; i < SPECTRUM_BAND_COUNT; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function copyMasterSpectrum(
  target: MasterSpectrumTuple,
  src: ReadonlyArray<number>
): void {
  for (let i = 0; i < SPECTRUM_BAND_COUNT; i++) {
    target[i] = src[i] ?? 0;
  }
}

const MIN_SPECTRUM_DB = -54;
const HANN_ENBW = 1.5;

/**
 * Zero-allocation 16-band real-time FFT spectrum analyzer for the post-Master-fader bus.
 */
export class PostMasterSpectrumAnalyzer {
  private readonly sampleRate: number;
  private readonly ring = new Float32Array(SPECTRUM_FFT_SIZE);
  private readonly fftRe = new Float32Array(SPECTRUM_FFT_SIZE);
  private readonly fftIm = new Float32Array(SPECTRUM_FFT_SIZE);
  private readonly hann = new Float32Array(SPECTRUM_FFT_SIZE);
  private readonly bitRev = new Uint16Array(SPECTRUM_FFT_SIZE);
  private readonly cosTable = new Float32Array(SPECTRUM_FFT_SIZE >> 1);
  private readonly sinTable = new Float32Array(SPECTRUM_FFT_SIZE >> 1);
  private readonly bandBinStart = new Uint16Array(SPECTRUM_BAND_COUNT);
  private readonly bandBinEnd = new Uint16Array(SPECTRUM_BAND_COUNT);
  private readonly smoothedBands = new Float32Array(SPECTRUM_BAND_COUNT);

  private writeIdx = 0;
  private silentSamples = SPECTRUM_FFT_SIZE;
  private dirty = false;
  private anyActiveBand = false;

  constructor(sampleRate: number) {
    this.sampleRate = Math.max(8000, sampleRate);

    const N = SPECTRUM_FFT_SIZE;
    const logN = Math.round(Math.log2(N));
    for (let i = 0; i < N; i++) {
      this.hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
      let rev = 0;
      let v = i;
      for (let b = 0; b < logN; b++) {
        rev = (rev << 1) | (v & 1);
        v >>= 1;
      }
      this.bitRev[i] = rev;
    }

    const half = N >> 1;
    for (let k = 0; k < half; k++) {
      const ang = (-2 * Math.PI * k) / N;
      this.cosTable[k] = Math.cos(ang);
      this.sinTable[k] = Math.sin(ang);
    }

    const df = this.sampleRate / N;
    const maxBin = half - 1;
    for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
      const def = SPECTRUM_BAND_DEFS[b];
      const rawStart = Math.round(def.minHz / df);
      const rawEnd = Math.round(def.maxHz / df);
      const centerBin = Math.max(1, Math.min(maxBin, Math.round(def.centerHz / df)));
      const start = Math.max(1, Math.min(maxBin, rawStart));
      const end = Math.max(start, Math.min(maxBin, rawEnd));
      if (rawEnd < rawStart || start > maxBin) {
        this.bandBinStart[b] = centerBin;
        this.bandBinEnd[b] = centerBin;
      } else {
        this.bandBinStart[b] = start;
        this.bandBinEnd[b] = end;
      }
    }
  }

  public pushSample(sample: number): void {
    this.ring[this.writeIdx] = sample;
    this.writeIdx = (this.writeIdx + 1) & (SPECTRUM_FFT_SIZE - 1);
    if (Math.abs(sample) > 1e-7) {
      this.silentSamples = 0;
      this.dirty = true;
    } else if (this.silentSamples < SPECTRUM_FFT_SIZE) {
      this.silentSamples++;
      this.dirty = true;
    }
  }

  public reset(): void {
    this.ring.fill(0);
    this.smoothedBands.fill(0);
    this.writeIdx = 0;
    this.silentSamples = SPECTRUM_FFT_SIZE;
    this.dirty = false;
    this.anyActiveBand = false;
  }

  public hasPendingUpdate(): boolean {
    return this.dirty || this.anyActiveBand;
  }

  /**
   * Copia la ventana lineal cronológica actual de 2048 muestras sin ejecutar la FFT.
   * Diseñado para el hilo de audio (O(N) memcpy sin trigonometría ni asignaciones).
   */
  public captureWindowTo(outLinear: Float32Array): 'active' | 'silent' {
    if (this.silentSamples >= SPECTRUM_FFT_SIZE) {
      this.dirty = false;
      return 'silent';
    }
    const N = SPECTRUM_FFT_SIZE;
    const firstLen = N - this.writeIdx;
    outLinear.set(this.ring.subarray(this.writeIdx, N), 0);
    if (this.writeIdx > 0) {
      outLinear.set(this.ring.subarray(0, this.writeIdx), firstLen);
    }
    this.dirty = false;
    return 'active';
  }

  /**
   * Decae únicamente las bandas suavizadas tras silencio sostenido sin ejecutar FFT.
   */
  public decayBandsOnly(out: MasterSpectrumTuple): boolean {
    let stillActive = false;
    for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
      const decayed = this.smoothedBands[b] * 0.62;
      const nextVal = decayed < 0.005 ? 0 : Math.round(decayed * 1000) / 1000;
      this.smoothedBands[b] = nextVal;
      out[b] = nextVal;
      if (nextVal > 0) stillActive = true;
    }
    this.anyActiveBand = stillActive;
    this.dirty = false;
    return stillActive;
  }

  /**
   * Calcula las 16 bandas de espectro a partir de una ventana lineal capturada en el hilo principal.
   */
  public computeBandsFromLinearWindow(
    linearWindow: Float32Array,
    out: MasterSpectrumTuple
  ): void {
    const N = SPECTRUM_FFT_SIZE;
    const len = Math.min(N, linearWindow.length);
    for (let i = 0; i < len; i++) {
      const dst = this.bitRev[i];
      this.fftRe[dst] = linearWindow[i] * this.hann[i];
      this.fftIm[dst] = 0;
    }
    for (let i = len; i < N; i++) {
      const dst = this.bitRev[i];
      this.fftRe[dst] = 0;
      this.fftIm[dst] = 0;
    }
    this.runFftAndSmoothBands(out);
  }

  public fillBands(out: MasterSpectrumTuple): void {
    if (!this.dirty && !this.anyActiveBand) {
      return;
    }

    if (this.silentSamples >= SPECTRUM_FFT_SIZE) {
      this.decayBandsOnly(out);
      return;
    }

    const N = SPECTRUM_FFT_SIZE;
    const mask = N - 1;
    let idx = this.writeIdx;
    for (let i = 0; i < N; i++) {
      const dst = this.bitRev[i];
      this.fftRe[dst] = this.ring[idx] * this.hann[i];
      this.fftIm[dst] = 0;
      idx = (idx + 1) & mask;
    }

    this.runFftAndSmoothBands(out);
  }

  private runFftAndSmoothBands(out: MasterSpectrumTuple): void {
    const N = SPECTRUM_FFT_SIZE;

    // Iterative radix-2 Cooley-Tukey FFT
    for (let size = 2; size <= N; size <<= 1) {
      const halfSize = size >> 1;
      const step = N / size;
      for (let start = 0; start < N; start += size) {
        let tableIdx = 0;
        for (let k = 0; k < halfSize; k++) {
          const iEven = start + k;
          const iOdd = iEven + halfSize;
          const wr = this.cosTable[tableIdx];
          const wi = this.sinTable[tableIdx];
          const or = this.fftRe[iOdd];
          const oi = this.fftIm[iOdd];
          const tr = wr * or - wi * oi;
          const ti = wr * oi + wi * or;
          const er = this.fftRe[iEven];
          const ei = this.fftIm[iEven];
          this.fftRe[iEven] = er + tr;
          this.fftIm[iEven] = ei + ti;
          this.fftRe[iOdd] = er - tr;
          this.fftIm[iOdd] = ei - ti;
          tableIdx += step;
        }
      }
    }

    const magScale = 4 / N;
    const magScaleSq = magScale * magScale;
    let stillActive = false;

    for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
      const bStart = this.bandBinStart[b];
      const bEnd = this.bandBinEnd[b];
      let powerSum = 0;
      for (let bin = bStart; bin <= bEnd; bin++) {
        const re = this.fftRe[bin];
        const im = this.fftIm[bin];
        powerSum += (re * re + im * im) * magScaleSq;
      }
      const amp = Math.sqrt(powerSum / HANN_ENBW);
      const db = amp > 1e-6 ? 20 * Math.log10(amp) : -120;
      const targetNorm = Math.max(0, Math.min(1, (db - MIN_SPECTRUM_DB) / -MIN_SPECTRUM_DB));

      const prev = this.smoothedBands[b];
      const alpha = targetNorm >= prev ? 0.78 : 0.42;
      const nextRaw = prev + (targetNorm - prev) * alpha;
      const nextVal = nextRaw < 0.005 ? 0 : Math.round(nextRaw * 1000) / 1000;
      this.smoothedBands[b] = nextVal;
      out[b] = nextVal;
      if (nextVal > 0) stillActive = true;
    }

    this.anyActiveBand = stillActive;
    this.dirty = false;
  }
}
