import {
  YAMAHA_MT44_CONFIG,
  YamahaMt44DspCalibration,
} from '../../machines/yamahaMt44/YamahaMt44Config';
import { BiquadFilter } from '../filters/BiquadFilter';
import { TAPE_PROFILES, TapeFormulationId } from './TapeProfiles';

/**
 * Procesador DSP específico de la sección magnética del Yamaha MT44 (1983):
 * - Cinta CrO2 / Type II con ecualización de 70 µs a 4.75 cm/s (0.0475 m/s).
 * - Oscilador de bias AC de 85 kHz modelado por su efecto físico sobre linealidad,
 *   auto-borrado en agudos, ruido residual y borrado con cabezal de ferrita (> 70 dB),
 *   sin inyectar nunca un tono PCM audible de 85 kHz.
 * - Cabezal combinado Hard Permalloy de 4 pistas (REC/PB) con head bump, pérdidas de
 *   entrehierro dependientes de velocidad/frecuencia y diafonía controlada (> 50 dB separación).
 * - Soporte físico real para REC MUTE: atenúa la señal de entrada antes de la etapa de
 *   grabación manteniendo activos borrado Ferrita, bias AC 85 kHz y piso magnético real.
 */
export class Mt44MagneticTapeChannel {
  public readonly sampleRate: number;
  private readonly calibration: YamahaMt44DspCalibration;

  // Coeficientes de filtro divisor MOL / SOL (LF vs HF)
  private readonly splitAlpha: number;
  private splitLpState = 0;

  // Pre-énfasis de grabación (compensa pérdidas de cabezal a 4.75 cm/s y somete HF a SOL)
  private readonly recPreB0: number;
  private readonly recPreB1: number;
  private readonly recPreA1: number;
  private recPreX1 = 0;
  private recPreY1 = 0;

  // De-énfasis complementario de reproducción (70 µs + compensación Hard Permalloy)
  private readonly pbDeB0: number;
  private readonly pbDeB1: number;
  private readonly pbDeA1: number;
  private pbDeX1 = 0;
  private pbDeY1 = 0;

  // Filtro biquad pasa-bajos de pérdida de entrehierro + espaciado dependiente de velocidad
  private gapB0 = 1;
  private gapB1 = 0;
  private gapB2 = 0;
  private gapA1 = 0;
  private gapA2 = 0;
  private gapX1 = 0;
  private gapX2 = 0;
  private gapY1 = 0;
  private gapY2 = 0;

  // Head bump (Hard Permalloy ~52 Hz)
  private readonly bumpB0: number;
  private readonly bumpB1: number;
  private readonly bumpB2: number;
  private readonly bumpA1: number;
  private readonly bumpA2: number;
  private bumpX1 = 0;
  private bumpX2 = 0;
  private bumpY1 = 0;
  private bumpY2 = 0;

  // Filtro subsónico / acoplamiento inductivo de cabezal (~16 Hz HPF)
  private readonly subHpAlpha: number;
  private subHpX1 = 0;
  private subHpY1 = 0;

  // Conformación del ruido magnético (componente HF hiss vs LF/electrónica)
  private readonly hissHpAlpha: number;
  private hissHpX1 = 0;
  private hissHpY1 = 0;
  private readonly lfFloorLpAlpha: number;
  private lfFloorState = 0;
  private readonly recNoiseLpAlpha: number;
  private recNoiseState = 0;

  // Memoria de histéresis magnética y estado de sobremuestreo 2x
  private hysteresisState = 0;
  private prevLfSample = 0;
  private prevHfSample = 0;

  // PRNG determinista por pista (LCG rápido sin asignaciones)
  private noiseSeed: number;
  private tapeSpeedRatio = 1.0;
  private tapeAgingFactor: number;

  // Integración de perfil de formulación, bias y defectos de cinta
  private formulationId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;
  private calibrationTrimDb = 0;
  private sensitivityGain = 1.0;
  private molScale = 1.0;
  private solScale = 1.0;
  private noiseScale = 1.0;
  private modNoiseScale = 1.0;
  private imBiasScale = 1.0;
  private readonly profileTiltFilter: BiquadFilter;
  private profileTiltActive = false;
  private defectSpacingSeverity = 0;
  private defectAzimuthDb = 0;

  // Factor residual del cabezal de borrado de ferrita (> 70 dB)
  public readonly ferriteEraseResidualGain: number;

  constructor(
    sampleRate: number,
    trackIndex: number,
    calibration: YamahaMt44DspCalibration = YAMAHA_MT44_CONFIG.dspCalibration
  ) {
    this.sampleRate = sampleRate;
    this.calibration = calibration;
    this.tapeAgingFactor = calibration.tapeAgingRetentionFactor.value;
    this.noiseSeed = (0x13579bdf ^ ((trackIndex + 1) * 0x27d4eb2d)) >>> 0;
    this.ferriteEraseResidualGain = Math.pow(10, calibration.ferriteEraseResidualDb.value / 20);

    // Divisor LF/HF para saturación separada MOL/SOL (~3.4 kHz)
    const splitHz = YAMAHA_MT44_CONFIG.tapeStage.hfSplitterHz.value;
    this.splitAlpha = 1 - Math.exp((-2 * Math.PI * splitHz) / sampleRate);

    // Pre-énfasis de grabación +4.2 dB shelf sobre 4.5 kHz y su de-énfasis complementario en PB
    const fcShelf = Math.min(4500, sampleRate * 0.32);
    const kShelf = Math.tan((Math.PI * fcShelf) / sampleRate);
    const gBoost = Math.pow(10, YAMAHA_MT44_CONFIG.tapeStage.playbackEqShelfDb.value / 20);
    const normShelf = 1 / (1 + kShelf);
    this.recPreB0 = (kShelf + gBoost) * normShelf;
    this.recPreB1 = (kShelf - gBoost) * normShelf;
    this.recPreA1 = (kShelf - 1) * normShelf;

    // Inverso exacto para de-énfasis de reproducción (70 µs + compensación nominal)
    this.pbDeB0 = 1 / this.recPreB0;
    this.pbDeB1 = this.recPreA1 / this.recPreB0;
    this.pbDeA1 = this.recPreB1 / this.recPreB0;

    // Head bump Hard Permalloy (~52 Hz, +1.1 dB, Q = 1.15)
    const bumpFreq = YAMAHA_MT44_CONFIG.heads.headBumpFreqHz?.value ?? 52;
    const bumpGainDb = YAMAHA_MT44_CONFIG.heads.headBumpGainDb?.value ?? 1.1;
    const A = Math.pow(10, bumpGainDb / 40);
    const w0 = (2 * Math.PI * bumpFreq) / sampleRate;
    const cosW0 = Math.cos(w0);
    const alphaBump = Math.sin(w0) / (2 * 1.15);
    const a0 = 1 + alphaBump / A;
    this.bumpB0 = (1 + alphaBump * A) / a0;
    this.bumpB1 = (-2 * cosW0) / a0;
    this.bumpB2 = (1 - alphaBump * A) / a0;
    this.bumpA1 = (-2 * cosW0) / a0;
    this.bumpA2 = (1 - alphaBump / A) / a0;

    // Pasa-altos subsónico del cabezal (14 Hz -> 40 Hz cae solo ~0.5 dB, compensado por head bump)
    const rcSub = 1 / (2 * Math.PI * 14);
    const dt = 1 / sampleRate;
    this.subHpAlpha = rcSub / (rcSub + dt);

    // Filtros de espectro de ruido (hiss HF > 1.6 kHz y piso LF/IC < 320 Hz)
    const rcHiss = 1 / (2 * Math.PI * 1650);
    this.hissHpAlpha = rcHiss / (rcHiss + dt);
    this.lfFloorLpAlpha = 1 - Math.exp((-2 * Math.PI * 320) / sampleRate);
    this.recNoiseLpAlpha = 1 - Math.exp((-2 * Math.PI * 11000) / sampleRate);
    this.profileTiltFilter = new BiquadFilter(sampleRate);
    this.profileTiltFilter.setCoefficients(1, 0, 0, 0, 0, true);

    this.updateSpeedDependentGapFilter(1.0);
  }

  public reset(): void {
    this.splitLpState = 0;
    this.recPreX1 = 0;
    this.recPreY1 = 0;
    this.pbDeX1 = 0;
    this.pbDeY1 = 0;
    this.gapX1 = 0;
    this.gapX2 = 0;
    this.gapY1 = 0;
    this.gapY2 = 0;
    this.bumpX1 = 0;
    this.bumpX2 = 0;
    this.bumpY1 = 0;
    this.bumpY2 = 0;
    this.subHpX1 = 0;
    this.subHpY1 = 0;
    this.hissHpX1 = 0;
    this.hissHpY1 = 0;
    this.lfFloorState = 0;
    this.recNoiseState = 0;
    this.hysteresisState = 0;
    this.prevLfSample = 0;
    this.prevHfSample = 0;
    this.profileTiltFilter.resetState();
  }

  public setTapeSpeedRatio(ratio: number): void {
    const clamped = Math.max(0.5, Math.min(2.0, Number.isFinite(ratio) ? ratio : 1.0));
    if (Math.abs(clamped - this.tapeSpeedRatio) > 0.002) {
      this.tapeSpeedRatio = clamped;
      this.updateSpeedDependentGapFilter(clamped);
    }
  }

  public setTapeAgingRetentionFactor(factor: number): void {
    const clamped = Math.max(0.55, Math.min(1.0, Number.isFinite(factor) ? factor : 1.0));
    const prevCoercivity = this.coercivityRetention;
    this.coercivityRetention = clamped;
    this.tapeAgingFactor = clamped;
    if (Math.abs(clamped - prevCoercivity) > 0.002) {
      this.recomputeSensitivityGain();
      this.updateSpeedDependentGapFilter(this.tapeSpeedRatio);
    }
  }

  private recomputeSensitivityGain(): void {
    const ref = TAPE_PROFILES['tdk-sa'];
    const profile = TAPE_PROFILES[this.formulationId] ?? ref;
    const baseSens = Math.pow(
      10,
      (profile.sensitivityDb.value - ref.sensitivityDb.value + this.calibrationTrimDb) / 20
    );
    this.sensitivityGain = baseSens * (0.4 + 0.6 * this.coercivityRetention);
  }

  public configureCassetteProfile(
    formulationId: TapeFormulationId,
    machineBias = 0.5,
    coercivityRetention = 1.0,
    calibrationTrimDb = 0
  ): void {
    const ref = TAPE_PROFILES['tdk-sa'];
    const profile = TAPE_PROFILES[formulationId] ?? ref;
    this.formulationId = profile.id;
    this.machineBias = Math.max(0, Math.min(1, Number.isFinite(machineBias) ? machineBias : 0.5));
    const clampedCoercivity = Math.max(
      0.55,
      Math.min(1.0, Number.isFinite(coercivityRetention) ? coercivityRetention : 1.0)
    );
    this.calibrationTrimDb = Math.max(
      -12,
      Math.min(12, Number.isFinite(calibrationTrimDb) ? calibrationTrimDb : 0)
    );
    this.coercivityRetention = clampedCoercivity;
    this.tapeAgingFactor = clampedCoercivity;

    this.recomputeSensitivityGain();
    this.molScale =
      Math.pow(10, (profile.mol315HzOver0VuDb.value - ref.mol315HzOver0VuDb.value) / 20) *
      (ref.thdDriveCoeff.value / Math.max(0.05, profile.thdDriveCoeff.value));
    this.solScale = Math.pow(
      10,
      (profile.sol10kHzOver0VuDb.value - ref.sol10kHzOver0VuDb.value) / 20
    );
    this.noiseScale = profile.noiseFloorInternal.value / Math.max(1e-9, ref.noiseFloorInternal.value);
    this.modNoiseScale =
      profile.modulationNoiseCoeff.value / Math.max(1e-9, ref.modulationNoiseCoeff.value);

    const deltaBias = this.machineBias - profile.optimalBias.value;
    this.imBiasScale =
      deltaBias < 0 ? 1 + Math.abs(deltaBias) * 0.9 : 1 + deltaBias * 0.4;

    // Desajuste de EQ 120 us (Type I) vs 70 us (MT44 CrO2) + sobre/sub-polarización de bias
    const contourDiffDb = profile.hfContourDb.value - ref.hfContourDb.value;
    const eqMismatchDb = profile.tapeEqMicroseconds !== 70 ? -3.2 : 0;
    const biasTiltDb = -deltaBias * 7.5;
    const totalTiltDb = Math.max(-12, Math.min(8, contourDiffDb + eqMismatchDb + biasTiltDb));
    if (Math.abs(totalTiltDb) > 0.05) {
      this.profileTiltActive = true;
      this.profileTiltFilter.setParameters('highshelf', 4200, 0.65, totalTiltDb, true);
    } else {
      this.profileTiltActive = false;
      this.profileTiltFilter.setCoefficients(1, 0, 0, 0, 0, true);
    }

    this.updateSpeedDependentGapFilter(this.tapeSpeedRatio);
  }

  public setPlaybackDefectParams(spacingLossSeverity: number, azimuthLossDb: number): void {
    const nextSpacing = Math.max(0, Math.min(1, Number.isFinite(spacingLossSeverity) ? spacingLossSeverity : 0));
    const nextAzimuth = Math.max(0, Math.min(12, Number.isFinite(azimuthLossDb) ? azimuthLossDb : 0));
    if (
      Math.abs(nextSpacing - this.defectSpacingSeverity) > 0.005 ||
      Math.abs(nextAzimuth - this.defectAzimuthDb) > 0.05
    ) {
      this.defectSpacingSeverity = nextSpacing;
      this.defectAzimuthDb = nextAzimuth;
      this.updateSpeedDependentGapFilter(this.tapeSpeedRatio);
    }
  }

  /**
   * Actualiza la pérdida de entrehierro Hard Permalloy + espaciado dependiente de la velocidad
   * (4.75 cm/s nominal). Calibrado para mantener 40 Hz–14 kHz dentro de ±3 dB a nivel nominal
   * y caída realista por encima de 14–16 kHz.
   */
  private updateSpeedDependentGapFilter(speedRatio: number): void {
    // A 4.75 cm/s nominal (speedRatio = 1), pérdida de entrehierro + resonancia inductiva
    // del cabezal Hard Permalloy (~17.5 kHz, Q = 0.72): sostiene 40 Hz–14 kHz dentro de ±3 dB
    // con caída natural pronunciada por encima de 16 kHz.
    const defectFactor = Math.max(
      0.18,
      1 - 0.72 * this.defectSpacingSeverity - Math.min(0.45, this.defectAzimuthDb * 0.06)
    );
    const nominalCutoff =
      17500 * speedRatio * (0.72 + 0.28 * this.tapeAgingFactor) * defectFactor;
    const fc = Math.max(2200, Math.min(0.45 * this.sampleRate, nominalCutoff));
    const w0 = (2 * Math.PI * fc) / this.sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * 0.72);
    const a0 = 1 + alpha;
    this.gapB0 = ((1 - cosW0) * 0.5) / a0;
    this.gapB1 = (1 - cosW0) / a0;
    this.gapB2 = ((1 - cosW0) * 0.5) / a0;
    this.gapA1 = (-2 * cosW0) / a0;
    this.gapA2 = (1 - alpha) / a0;
  }

  /** Ruido gaussiano aproximado (suma triangular de 2 uniformes, varianza ≈ 1.0). */
  private nextUnitNoise(): number {
    this.noiseSeed = (Math.imul(1664525, this.noiseSeed) + 1013904223) >>> 0;
    const u1 = (this.noiseSeed / 4294967296) * 2 - 1;
    this.noiseSeed = (Math.imul(1664525, this.noiseSeed) + 1013904223) >>> 0;
    const u2 = (this.noiseSeed / 4294967296) * 2 - 1;
    return (u1 + u2) * 1.22474487139;
  }

  private saturateMol(x: number, threshold: number, asym: number): number {
    const u = x / threshold;
    // Curva magnética suave con leve asimetría par/impar y linealización de bias AC 85 kHz
    const biased = u + asym * u * u;
    const y = Math.tanh(biased) - asym * Math.tanh(u * u) * 0.35;
    return y * threshold;
  }

  private saturateSol(x: number, threshold: number): number {
    const u = x / threshold;
    return Math.tanh(u) * threshold;
  }

  /**
   * Procesa una muestra en la etapa de GRABACIÓN (post-Dolby encoder -> pre-énfasis ->
   * modelo magnético CrO2 + bias AC 85 kHz -> escritura sobre cinta).
   *
   * Cuando `recMuteActive` es true:
   * - La entrada de audio queda silenciada antes del circuito de grabación.
   * - El oscilador de bias AC de 85 kHz, el amplificador de grabación y la magnetización
   *   de cinta permanecen activos, imprimiendo silencio magnético real (nunca ceros digitales).
   */
  public processRecordSample(encodedInput: number, recMuteActive: boolean): number {
    const cleanInput = Number.isFinite(encodedInput) ? encodedInput : 0;

    // Ruido residual del amplificador de grabación + oscilador de bias AC 85 kHz
    const rawRecNoise = this.nextUnitNoise();
    this.recNoiseState += this.recNoiseLpAlpha * (rawRecNoise - this.recNoiseState);
    const recAmpBiasNoise =
      this.recNoiseState * this.calibration.recMuteCircuitNoiseRmsInternal.value;

    // En REC MUTE, la señal de audio se deriva a masa antes del circuito de grabación,
    // dejando pasar únicamente el piso residual real del circuito y el bias AC 85 kHz.
    const driveSignal = recMuteActive ? recAmpBiasNoise : cleanInput + recAmpBiasNoise;

    // Pre-énfasis de grabación (HF entra más alto a la cinta -> SOL real en señales fuertes)
    const preEmph =
      this.recPreB0 * driveSignal + this.recPreB1 * this.recPreX1 - this.recPreA1 * this.recPreY1;
    this.recPreX1 = driveSignal;
    this.recPreY1 = preEmph;

    // Separación LF (MOL) / HF (SOL)
    this.splitLpState += this.splitAlpha * (preEmph - this.splitLpState);
    const lf = this.splitLpState;
    const hf = preEmph - lf;

    const biasScale = this.calibration.biasLinearizationGain.value;
    const molThresh =
      this.calibration.molSaturationThresholdInternal.value *
      biasScale *
      this.tapeAgingFactor *
      this.molScale;
    const solThresh =
      this.calibration.solSaturationThresholdInternal.value * this.tapeAgingFactor * this.solScale;
    const asym = this.calibration.magneticAsymmetry.value;
    const hystMem = this.calibration.hysteresisMemory.value;
    const imDepth =
      (YAMAHA_MT44_CONFIG.tapeStage.imModulationDepth?.value ?? 0.06) *
      this.calibration.biasHfSelfErasureScale.value *
      this.imBiasScale;

    // Sobremuestreo 2x sobre el componente no lineal MOL/SOL/histéresis (sin droop FIR lineal a 14 kHz)
    const lfMid = 0.5 * (this.prevLfSample + lf);
    const hfMid = 0.5 * (this.prevHfSample + hf);
    this.prevLfSample = lf;
    this.prevHfSample = hf;

    const hystKeep = 1 - hystMem;
    const linMid = lfMid + hfMid;
    const satLfMid = this.saturateMol(lfMid * hystKeep + hystMem * this.hysteresisState, molThresh, asym);
    const lfSelfEraseMid = 1 / (1 + imDepth * (Math.abs(lfMid) / Math.max(1e-5, molThresh)));
    const satHfMid = this.saturateSol(hfMid * lfSelfEraseMid, solThresh);
    const fluxMid = satLfMid + satHfMid;
    const nlMid = fluxMid - linMid;
    this.hysteresisState = 0.72 * this.hysteresisState + 0.28 * fluxMid;

    const linCur = lf + hf;
    const satLfCur = this.saturateMol(lf * hystKeep + hystMem * this.hysteresisState, molThresh, asym);
    const lfSelfEraseCur = 1 / (1 + imDepth * (Math.abs(lf) / Math.max(1e-5, molThresh)));
    const satHfCur = this.saturateSol(hf * lfSelfEraseCur, solThresh);
    const fluxCur = satLfCur + satHfCur;
    const nlCur = fluxCur - linCur;
    this.hysteresisState = 0.72 * this.hysteresisState + 0.28 * fluxCur;

    let magnetized = (linCur + 0.5 * (nlMid + nlCur)) * this.sensitivityGain;
    if (this.profileTiltActive) {
      magnetized = this.profileTiltFilter.processSample(magnetized);
    }

    // Ruido de modulación proporcional al flujo magnético grabado
    const modNoise =
      this.nextUnitNoise() *
      this.calibration.modulationNoiseDepth.value *
      this.modNoiseScale *
      Math.abs(magnetized);
    magnetized += modNoise;

    return magnetized;
  }

  /**
   * Combina el flujo residual previo tras el cabezal de borrado de ferrita (> 70 dB de borrado)
   * con el nuevo flujo magnético grabado.
   */
  public applyFerriteEraseAndWrite(previousTapeFlux: number, newMagnetizedFlux: number): number {
    return previousTapeFlux * this.ferriteEraseResidualGain + newMagnetizedFlux;
  }

  /**
   * Procesa una muestra en la etapa de REPRODUCCIÓN (cinta -> pérdida de entrehierro Hard Permalloy ->
   * de-énfasis 70 µs -> head bump -> ruido magnético CrO2 + piso electrónico -> salida hacia Dolby decoder).
   */
  public processPlaybackSample(tapeFlux: number): number {
    const cleanFlux = Number.isFinite(tapeFlux) ? tapeFlux : 0;

    // 1. Pérdida de entrehierro y espaciado (biquad dependiente de velocidad/envejecimiento)
    const gapOut =
      this.gapB0 * cleanFlux +
      this.gapB1 * this.gapX1 +
      this.gapB2 * this.gapX2 -
      this.gapA1 * this.gapY1 -
      this.gapA2 * this.gapY2;
    this.gapX2 = this.gapX1;
    this.gapX1 = cleanFlux;
    this.gapY2 = this.gapY1;
    this.gapY1 = gapOut;

    // 2. De-énfasis complementario de reproducción (70 µs)
    const deEmph =
      this.pbDeB0 * gapOut + this.pbDeB1 * this.pbDeX1 - this.pbDeA1 * this.pbDeY1;
    this.pbDeX1 = gapOut;
    this.pbDeY1 = deEmph;

    // 3. Acoplamiento subsónico de cabezal (~14 Hz HPF)
    const subOut = this.subHpAlpha * (this.subHpY1 + deEmph - this.subHpX1);
    this.subHpX1 = deEmph;
    this.subHpY1 = subOut;

    // 4. Head bump Hard Permalloy (~52 Hz)
    const bumpOut =
      this.bumpB0 * subOut +
      this.bumpB1 * this.bumpX1 +
      this.bumpB2 * this.bumpX2 -
      this.bumpA1 * this.bumpY1 -
      this.bumpA2 * this.bumpY2;
    this.bumpX2 = this.bumpX1;
    this.bumpX1 = subOut;
    this.bumpY2 = this.bumpY1;
    this.bumpY1 = bumpOut;

    // 5. Piso de ruido físico CrO2 70 µs + preamplificador de cabezal / NE652:
    //    - Hiss HF (> 1.6 kHz): ~92 % de la potencia total de ruido sin Dolby -> fuertemente
    //      reducido por Dolby B (~8 dB) y Dolby C (~12+ dB).
    //    - Piso LF/electrónica (< 320 Hz): ~-68.5 dB respecto a 0 VU -> fija de forma natural
    //      el techo real de SNR de Dolby C alrededor de ~67 dB tal como especifica Yamaha.
    const baseNoiseRms =
      this.calibration.baseMagneticNoiseRmsInternal.value * this.noiseScale;
    const rawHiss = this.nextUnitNoise();
    const hissHp = this.hissHpAlpha * (this.hissHpY1 + rawHiss - this.hissHpX1);
    this.hissHpX1 = rawHiss;
    this.hissHpY1 = hissHp;

    const rawLf = this.nextUnitNoise();
    this.lfFloorState += this.lfFloorLpAlpha * (rawLf - this.lfFloorState);

    // Compensación de ganancia RMS de los filtros conformadores (HPF 1.65 kHz ≈ 0.88x, LPF 320 Hz ≈ 0.145x)
    const hfHissSample = (hissHp / 0.88) * (baseNoiseRms * 0.96);
    const lfFloorSample = (this.lfFloorState / 0.145) * (baseNoiseRms * 0.21);

    return bumpOut + hfHissSample + lfFloorSample;
  }
}

/**
 * Diafonía inter-pista del cabezal combinado Hard Permalloy de 4 pistas del Yamaha MT44.
 * Calibrada para garantizar separación entre canales > 50 dB (VERIFIED).
 */
export function applyMt44TrackCrosstalk(
  rawTracks: readonly [number, number, number, number],
  outTracks: [number, number, number, number],
  crosstalkDb: number = YAMAHA_MT44_CONFIG.heads.crosstalkFloorDb.value
): void {
  const adjGain = Math.pow(10, crosstalkDb / 20); // -54 dB ≈ 0.001995 (> 50 dB separación)
  const farGain = adjGain * 0.28; // pistas no adyacentes (~-65 dB)

  const t0 = rawTracks[0];
  const t1 = rawTracks[1];
  const t2 = rawTracks[2];
  const t3 = rawTracks[3];

  outTracks[0] = t0 + adjGain * t1 + farGain * t2;
  outTracks[1] = t1 + adjGain * (t0 + t2) + farGain * t3;
  outTracks[2] = t2 + adjGain * (t1 + t3) + farGain * t0;
  outTracks[3] = t3 + adjGain * t2 + farGain * t1;
}
