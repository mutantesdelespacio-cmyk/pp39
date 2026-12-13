import type { TapeStageHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import { TAPE_PROFILES, TapeFormulationId } from './TapeProfiles';

/**
 * Separates frequency-dependent SOL (HF self-erasure), MOL (LF/mid hysteresis & THD),
 * bias deviation (deltaBias), magnetic compression, and modulation/magnetic noise
 * per Spec 11.1–11.4.
 * Uses selective 2x oversampling in the non-linear hysteresis/saturation stage.
 */
export class MagneticTapeStage {
  private readonly sampleRate: number;
  private profileId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;

  private readonly solDriveScale: number;
  private readonly noiseScale: number;
  private readonly hysteresisMemory: number;
  private readonly imModulationDepth: number;
  private tapeSpeedRatio = 1.0;
  private deckEqMicroseconds: 70 | 120 | null = null;
  private calibrationTrimDb = 0;

  // Separate frequency bands to model MOL (low/mid) vs SOL (HF self-erasure) independently
  private readonly hfSplitterLp: BiquadFilter;
  private readonly biasTiltFilter: BiquadFilter;
  private readonly playback70usFilter: BiquadFilter;
  private readonly contourFilter: BiquadFilter;

  private prevLowSample = 0;
  private prevHighSample = 0;
  private hysteresisFlux = 0;
  private noiseSeed = 2441982;

  private sensGain = 1;
  private effectiveDrive = 0.2;
  private molCeiling = NOMINAL_0VU_INTERNAL;
  private solCeiling = NOMINAL_0VU_INTERNAL;
  private invMolCeiling = 1 / NOMINAL_0VU_INTERNAL;
  private invSolCeiling = 1 / NOMINAL_0VU_INTERNAL;
  private molKPlusDivCeil = 1 / NOMINAL_0VU_INTERNAL;
  private molKMinusDivCeil = 1 / NOMINAL_0VU_INTERNAL;
  private molScalePlus = NOMINAL_0VU_INTERNAL;
  private molScaleMinus = NOMINAL_0VU_INTERNAL;
  private solBaseDrive = 0.29;
  private solKPlusDivCeil = 1 / NOMINAL_0VU_INTERNAL;
  private solKMinusDivCeil = 1 / NOMINAL_0VU_INTERNAL;
  private solScalePlus = NOMINAL_0VU_INTERNAL;
  private solScaleMinus = NOMINAL_0VU_INTERNAL;
  private baseNoiseAmp = 0;
  private modNoiseAmp = 0;

  constructor(sampleRate: number, stageConfig?: TapeStageHardwareConfig, trackIndex = 0) {
    this.sampleRate = sampleRate;
    // Track 0 preserves legacy 2441982 seed while tracks 1..3 use uncorrelated deterministic seeds
    this.noiseSeed = trackIndex === 0 ? 2441982 : (2441982 + trackIndex * 2654435761) >>> 0;
    const hfSplitterHz = stageConfig?.hfSplitterHz.value ?? 3200;
    const playbackEqCornerHz = stageConfig?.playbackEqCornerHz.value ?? 2274;
    const playbackEqShelfDb = stageConfig?.playbackEqShelfDb.value ?? -1.5;
    this.solDriveScale = stageConfig?.solDriveScale.value ?? 1.45;
    this.noiseScale = stageConfig?.noiseScale.value ?? 1.0;
    this.hysteresisMemory = stageConfig?.hysteresisMemory?.value ?? 0;
    this.imModulationDepth = stageConfig?.imModulationDepth?.value ?? 0;

    this.hfSplitterLp = new BiquadFilter(sampleRate);
    this.biasTiltFilter = new BiquadFilter(sampleRate);
    this.playback70usFilter = new BiquadFilter(sampleRate);
    this.contourFilter = new BiquadFilter(sampleRate);

    this.hfSplitterLp.setParameters('lowpass', hfSplitterHz, 0.707, 0, true);
    // 70 µs tape EQ: subtle calibrated shelf balancing record pre-emphasis & Permalloy head response
    this.playback70usFilter.setParameters('highshelf', playbackEqCornerHz, 0.707, playbackEqShelfDb, true);
    this.reconfigureBiasAndProfile(true);
  }

  public configure(
    profileId: TapeFormulationId,
    machineBias: number,
    coercivityRetention = 1.0,
    deckEqMicroseconds?: 70 | 120 | null,
    calibrationTrimDb?: number
  ): void {
    const nextDeckEq = deckEqMicroseconds === undefined ? this.deckEqMicroseconds : deckEqMicroseconds;
    const nextCalTrim =
      calibrationTrimDb === undefined
        ? this.calibrationTrimDb
        : Math.max(-12, Math.min(12, Number.isFinite(calibrationTrimDb) ? calibrationTrimDb : 0));
    const changed =
      this.profileId !== profileId ||
      Math.abs(this.machineBias - machineBias) > 1e-4 ||
      Math.abs(this.coercivityRetention - coercivityRetention) > 1e-4 ||
      this.deckEqMicroseconds !== nextDeckEq ||
      Math.abs(this.calibrationTrimDb - nextCalTrim) > 1e-4;
    this.profileId = profileId;
    this.machineBias = Math.max(0, Math.min(1, machineBias));
    this.coercivityRetention = Math.max(0.25, Math.min(1.0, coercivityRetention));
    this.deckEqMicroseconds = nextDeckEq;
    this.calibrationTrimDb = nextCalTrim;
    if (changed) {
      this.reconfigureBiasAndProfile(false);
    }
  }

  public setTapeSpeedRatio(ratio: number): void {
    const clamped = Math.max(0.45, Math.min(1.5, ratio));
    if (Math.abs(clamped - this.tapeSpeedRatio) > 1e-4) {
      this.tapeSpeedRatio = clamped;
      this.reconfigureBiasAndProfile(false);
    }
  }

  public getTapeSpeedRatio(): number {
    return this.tapeSpeedRatio;
  }

  public setTapeAgingRetentionFactor(factor: number): void {
    const clamped = Math.max(0.25, Math.min(1.0, Number.isFinite(factor) ? factor : 1.0));
    if (Math.abs(clamped - this.coercivityRetention) > 1e-4) {
      this.coercivityRetention = clamped;
      this.reconfigureBiasAndProfile(false);
    }
  }

  private reconfigureBiasAndProfile(immediate: boolean): void {
    const profile = TAPE_PROFILES[this.profileId] ?? TAPE_PROFILES['tdk-sa'];
    const deltaBias = this.machineBias - profile.optimalBias.value;
    // Under-bias boosts HF slightly (+dB) while increasing distortion; over-bias softens HF (-dB)
    const biasHfDb = -deltaBias * 9.0;
    const activeDeckEq = this.deckEqMicroseconds ?? 70;
    // Matched 120 µs or 70 µs yields 0 dB mismatch; 120 µs tape on 70 µs deck rolls HF (-1.4 dB), reverse lifts HF (+1.4 dB)
    const eqMismatchDb =
      activeDeckEq === profile.tapeEqMicroseconds
        ? 0
        : activeDeckEq === 70
        ? -1.4
        : 1.4;
    // APPROXIMATION: at half speed (1-7/8 ips = 0.5x), slower oxide velocity lowers HF headroom and adds ~2.8 dB HF rolloff contour
    const speedContourDb = this.tapeSpeedRatio < 0.75 ? -2.8 * (1 - this.tapeSpeedRatio) * 2 : 0;
    const speedSolMultiplier = this.tapeSpeedRatio < 0.75 ? 1.25 : 1.0;
    const speedNoiseMultiplier = this.tapeSpeedRatio < 0.75 ? 1.12 : 1.0;

    this.biasTiltFilter.setParameters('highshelf', 5500, 0.707, biasHfDb, immediate);
    this.contourFilter.setParameters(
      'highshelf',
      3800,
      0.707,
      profile.hfContourDb.value + eqMismatchDb + speedContourDb,
      immediate
    );
    this.sensGain =
      Math.pow(10, (profile.sensitivityDb.value + this.calibrationTrimDb) / 20) *
      this.coercivityRetention;
    // Type I ferric oxide recorded at 70 µs High Bias keeps elevated saturation nonlinearity
    const ferricDriveFactor =
      profile.tapeType === 'I' && activeDeckEq === 70
        ? 1.0
        : Math.max(0.55, 1 - deltaBias * 0.85);
    this.effectiveDrive = Math.max(0.08, profile.thdDriveCoeff.value * ferricDriveFactor);
    this.molCeiling = NOMINAL_0VU_INTERNAL * Math.pow(10, profile.mol315HzOver0VuDb.value / 20);
    this.solCeiling = NOMINAL_0VU_INTERNAL * Math.pow(10, profile.sol10kHzOver0VuDb.value / 20);
    this.invMolCeiling = 1 / this.molCeiling;
    this.invSolCeiling = 1 / this.solCeiling;

    const molK = 1 + this.effectiveDrive;
    const molAsym = Math.min(0.28, 0.045 * this.effectiveDrive);
    const molKPlus = molK * (1 + molAsym);
    const molKMinus = molK * (1 - molAsym);
    this.molKPlusDivCeil = molKPlus * this.invMolCeiling;
    this.molKMinusDivCeil = molKMinus * this.invMolCeiling;
    this.molScalePlus = this.molCeiling / molKPlus;
    this.molScaleMinus = this.molCeiling / molKMinus;

    this.solBaseDrive = this.effectiveDrive * this.solDriveScale * speedSolMultiplier;
    const solK = 1 + this.solBaseDrive;
    const solAsym = Math.min(0.28, 0.045 * this.solBaseDrive);
    const solKPlus = solK * (1 + solAsym);
    const solKMinus = solK * (1 - solAsym);
    this.solKPlusDivCeil = solKPlus * this.invSolCeiling;
    this.solKMinusDivCeil = solKMinus * this.invSolCeiling;
    this.solScalePlus = this.solCeiling / solKPlus;
    this.solScaleMinus = this.solCeiling / solKMinus;

    this.baseNoiseAmp = profile.noiseFloorInternal.value * this.noiseScale * speedNoiseMultiplier;
    this.modNoiseAmp = profile.modulationNoiseCoeff.value * this.noiseScale * speedNoiseMultiplier;
  }

  public reset(): void {
    this.hfSplitterLp.resetState();
    this.biasTiltFilter.resetState();
    this.playback70usFilter.resetState();
    this.contourFilter.resetState();
    this.prevLowSample = 0;
    this.prevHighSample = 0;
    this.hysteresisFlux = 0;
  }

  private nextNoise(): number {
    this.noiseSeed = (this.noiseSeed * 1664525 + 1013904223) >>> 0;
    return (this.noiseSeed / 0xffffffff) * 2 - 1;
  }

  private saturatingCurvePrecomputed(
    x: number,
    kPlusDivCeil: number,
    kMinusDivCeil: number,
    scalePlus: number,
    scaleMinus: number
  ): number {
    if (x === 0) return 0;
    if (x >= 0) {
      const u = x * kPlusDivCeil;
      if (u < 1e-6) return x;
      return Math.tanh(u) * scalePlus;
    }
    const u = x * kMinusDivCeil;
    if (u > -1e-6) return x;
    return Math.tanh(u) * scaleMinus;
  }

  private saturatingCurveWithDrive(x: number, ceiling: number, invCeiling: number, driveCoeff: number): number {
    if (x === 0) return 0;
    const norm = x * invCeiling;
    const k = 1 + driveCoeff;
    const asym = Math.min(0.28, 0.045 * driveCoeff);
    const kBranch = norm >= 0 ? k * (1 + asym) : k * (1 - asym);
    const u = norm * kBranch;
    if (u > -1e-6 && u < 1e-6) return x;
    return (Math.tanh(u) / kBranch) * ceiling;
  }

  /**
   * Record-side magnetic imprint onto tape medium (after DBX Encoder & Record Amp).
   */
  public processRecordSample(input: number): number {
    const preTilted = this.biasTiltFilter.processSample(input * this.sensGain);
    const lowBand = this.hfSplitterLp.processSample(preTilted);
    const highBand = preTilted - lowBand;

    // 2x oversampled MOL saturation (low/mid)
    const midLow = 0.5 * (this.prevLowSample + lowBand);
    const satLowRaw =
      0.5 *
      (this.saturatingCurvePrecomputed(
        midLow,
        this.molKPlusDivCeil,
        this.molKMinusDivCeil,
        this.molScalePlus,
        this.molScaleMinus
      ) +
        this.saturatingCurvePrecomputed(
          lowBand,
          this.molKPlusDivCeil,
          this.molKMinusDivCeil,
          this.molScalePlus,
          this.molScaleMinus
        ));
    this.prevLowSample = lowBand;

    // Optional magnetic hysteresis remanence memory when enabled by machine stageConfig
    let satLow = satLowRaw;
    if (this.hysteresisMemory > 0) {
      this.hysteresisFlux =
        this.hysteresisFlux * (1 - this.hysteresisMemory) + satLowRaw * this.hysteresisMemory;
      satLow = satLowRaw * (1 - this.hysteresisMemory * 0.25) + this.hysteresisFlux * (this.hysteresisMemory * 0.25);
    }

    // 2x oversampled SOL level-dependent HF compression / self-erasure + LF flux IM
    const midHigh = 0.5 * (this.prevHighSample + highBand);
    let satHigh: number;
    if (this.imModulationDepth > 0) {
      const solDrive = this.solBaseDrive * (1 + Math.abs(satLow) * this.invMolCeiling * this.imModulationDepth);
      satHigh =
        0.5 *
        (this.saturatingCurveWithDrive(midHigh, this.solCeiling, this.invSolCeiling, solDrive) +
          this.saturatingCurveWithDrive(highBand, this.solCeiling, this.invSolCeiling, solDrive));
    } else {
      satHigh =
        0.5 *
        (this.saturatingCurvePrecomputed(
          midHigh,
          this.solKPlusDivCeil,
          this.solKMinusDivCeil,
          this.solScalePlus,
          this.solScaleMinus
        ) +
          this.saturatingCurvePrecomputed(
            highBand,
            this.solKPlusDivCeil,
            this.solKMinusDivCeil,
            this.solScalePlus,
            this.solScaleMinus
          ));
    }
    this.prevHighSample = highBand;

    return satLow + satHigh;
  }

  /**
   * Playback-side tape medium output (magnetic noise + modulation noise + 70us de-emphasis),
   * strictly BEFORE DBX Decoder (Spec 5.2 & 10.4).
   */
  public processPlaybackSample(rawTapeSample: number, isTapeMoving: boolean): number {
    if (!isTapeMoving) return 0;

    // Base magnetic noise + signal-correlated modulation noise (Spec 11.1 & 11.3)
    const baseNoise = this.nextNoise() * this.baseNoiseAmp;
    const modNoise =
      this.nextNoise() * Math.abs(rawTapeSample) * this.modNoiseAmp;

    const eqSignal = this.playback70usFilter.processSample(
      this.contourFilter.processSample(rawTapeSample)
    );

    return eqSignal + baseNoise + modNoise;
  }

  public getSampleRate(): number {
    return this.sampleRate;
  }

  public getMolCeiling(): number {
    return this.molCeiling;
  }
}
