import { param } from '../../machines/Machine';
import type { EqualizerHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { ChannelEqualizer } from './ChannelEqualizer';

const DEFAULT_X15_BASS_HZ = 100;
const DEFAULT_X15_TREBLE_HZ = 10000;
const DEFAULT_X15_RANGE_DB = 12;

/**
 * Configuración hardware del ecualizador de 2 bandas del Fostex X-15 Multitracker (1983).
 *
 * Especificación documentada (VERIFIED):
 *  - BASS: 100 Hz, ±12 dB
 *  - TREBLE: 10 kHz, ±12 dB
 *  - Independiente de la ecualización de cinta de 3180/70 µs (función distinta del transporte).
 *  - Completamente distinto del EQ del Fostex 250 (shelf 300 Hz / pico 4 kHz) y del paramétrico TASCAM.
 */
export const FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG: EqualizerHardwareConfig = {
  topology: 'two-band-bass-treble',
  circuitModel: 'fostex-x15',
  lowMidMinHz: param(
    DEFAULT_X15_BASS_HZ,
    'VERIFIED',
    'Fostex X-15: banda BASS fija en 100 Hz'
  ),
  lowMidMaxHz: param(
    DEFAULT_X15_BASS_HZ,
    'VERIFIED',
    'Fostex X-15: banda BASS fija en 100 Hz'
  ),
  midHighMinHz: param(
    DEFAULT_X15_TREBLE_HZ,
    'VERIFIED',
    'Fostex X-15: banda TREBLE fija en 10 kHz'
  ),
  midHighMaxHz: param(
    DEFAULT_X15_TREBLE_HZ,
    'VERIFIED',
    'Fostex X-15: banda TREBLE fija en 10 kHz'
  ),
  lowShelfCornerHz: param(
    DEFAULT_X15_BASS_HZ,
    'VERIFIED',
    'Fostex X-15: frecuencia de control BASS 100 Hz'
  ),
  highShelfCornerHz: param(
    DEFAULT_X15_TREBLE_HZ,
    'VERIFIED',
    'Fostex X-15: frecuencia de control TREBLE 10 kHz'
  ),
  gainRangeDb: param(
    DEFAULT_X15_RANGE_DB,
    'VERIFIED',
    'Fostex X-15: rango ±12 dB en BASS y TREBLE'
  ),
  defaultQ: param(
    0.62,
    'APPROXIMATION',
    'Pendiente suave de red de tono activa RC sobre NJM4559DF (medición física PENDING)'
  ),
};

/**
 * Ecualizador de 2 bandas del canal de entrada A/B del Fostex X-15 Multitracker (1983):
 *  - BASS: 100 Hz ±12 dB
 *  - TREBLE: 10 kHz ±12 dB
 *  - En posición central (0 dB / 0 dB), respuesta plana unitaria exacta.
 *  - Modelado como etapa de tono RC activa con acoplamiento sutil en medios (característico
 *    de redes activas de 2 bandas con un solo operacional NJM4559DF), diferenciada del
 *    Fostex 250 (300 Hz / 4 kHz), TEAC 144 (Baxandall nodal) y Clarion XA-5500.
 */
export class EqFostexX15 implements ChannelEqualizer {
  public readonly topology = 'two-band-bass-treble' as const;

  private readonly sampleRate: number;
  private readonly lowShelf: BiquadFilter;
  private readonly midCoupling: BiquadFilter;
  private readonly highShelf: BiquadFilter;
  private readonly maxGainDb: number;
  private readonly baseSlopeQ: number;

  private lastLowGainDb = NaN;
  private lastHighGainDb = NaN;
  private currentLowGainDb = 0;
  private currentHighGainDb = 0;

  constructor(
    sampleRate: number,
    eqConfig: EqualizerHardwareConfig = FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG
  ) {
    this.sampleRate = sampleRate;
    this.lowShelf = new BiquadFilter(sampleRate);
    this.midCoupling = new BiquadFilter(sampleRate);
    this.highShelf = new BiquadFilter(sampleRate);
    this.maxGainDb = Math.max(1, eqConfig.gainRangeDb.value ?? DEFAULT_X15_RANGE_DB);
    this.baseSlopeQ = Math.max(0.42, Math.min(0.95, eqConfig.defaultQ.value ?? 0.62));
    this.update(DEFAULT_X15_BASS_HZ, 0, DEFAULT_X15_TREBLE_HZ, 0, true);
  }

  public update(
    _lowFreqHz: number,
    lowGainDb: number,
    _highFreqHz: number,
    highGainDb: number,
    immediate = false
  ): void {
    const gLow = Math.max(
      -this.maxGainDb,
      Math.min(this.maxGainDb, Number.isFinite(lowGainDb) ? lowGainDb : 0)
    );
    const gHigh = Math.max(
      -this.maxGainDb,
      Math.min(this.maxGainDb, Number.isFinite(highGainDb) ? highGainDb : 0)
    );

    this.currentLowGainDb = gLow;
    this.currentHighGainDb = gHigh;

    if (immediate || gLow !== this.lastLowGainDb || gHigh !== this.lastHighGainDb) {
      this.lastLowGainDb = gLow;
      this.lastHighGainDb = gHigh;

      if (Math.abs(gLow) < 1e-6) {
        this.lowShelf.setCoefficients(1, 0, 0, 0, 0, immediate);
      } else {
        // Esquina de estantería calibrada ~175 Hz para lograr ±12 dB efectivos en 100 Hz con pendiente RC suave
        this.lowShelf.setParameters(
          'lowshelf',
          Math.min(this.sampleRate * 0.25, 175),
          this.baseSlopeQ,
          gLow * 1.03,
          immediate
        );
      }

      if (Math.abs(gHigh) < 1e-6) {
        this.highShelf.setCoefficients(1, 0, 0, 0, 0, immediate);
      } else {
        // Esquina de estantería calibrada ~4.55 kHz para lograr ±12 dB efectivos en 10 kHz
        this.highShelf.setParameters(
          'highshelf',
          Math.min(this.sampleRate * 0.42, 4550),
          this.baseSlopeQ + 0.04,
          gHigh * 1.02,
          immediate
        );
      }

      // Interacción suave en banda media (~950 Hz) cuando ambas ramas RC están fuera del centro
      const interactionDb = -(gLow * 0.055 + gHigh * 0.045);
      if (Math.abs(interactionDb) < 0.05) {
        this.midCoupling.setCoefficients(1, 0, 0, 0, 0, immediate);
      } else {
        this.midCoupling.setParameters(
          'peaking',
          Math.min(this.sampleRate * 0.35, 950),
          0.75,
          interactionDb,
          immediate
        );
      }
    }
  }

  public getCurrentGainsDb(): { lowDb: number; highDb: number } {
    return { lowDb: this.currentLowGainDb, highDb: this.currentHighGainDb };
  }

  public reset(): void {
    this.lowShelf.resetState();
    this.midCoupling.resetState();
    this.highShelf.resetState();
  }

  public processSample(x: number): number {
    if (!Number.isFinite(x)) return 0;
    const y = this.highShelf.processSample(
      this.midCoupling.processSample(this.lowShelf.processSample(x))
    );
    // Techo de operacional NJM4559DF en bus de canal
    const opCeiling = 2.45;
    const knee = opCeiling * 0.9;
    if (y > knee || y < -knee) {
      const absY = Math.abs(y);
      const span = opCeiling - knee;
      return Math.sign(y) * (knee + span * Math.tanh((absY - knee) / span));
    }
    return y;
  }
}
