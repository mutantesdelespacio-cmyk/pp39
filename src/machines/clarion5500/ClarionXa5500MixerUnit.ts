import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { BaxandallEq144 } from '../../dsp/equalizers/BaxandallEq144';
import type { ChannelEqualizer } from '../../dsp/equalizers/ChannelEqualizer';
import {
  Clarion7BandGraphicEq,
  CLARION_5500_EQUALIZER_HARDWARE_CONFIG,
  EqClarion5500,
} from '../../dsp/equalizers/EqClarion5500';
import { EqFostex250 } from '../../dsp/equalizers/EqFostex250';
import { EqYamahaMm30 } from '../../dsp/equalizers/EqYamahaMm30';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import { ParametricEq246 } from '../../dsp/equalizers/ParametricEq246';
import { BiquadFilter } from '../../dsp/filters/BiquadFilter';
import {
  type ChannelPreamp,
  createChannelPreamp,
  NOMINAL_0VU_INTERNAL,
} from '../../dsp/preamps/TascamPreamp';
import {
  CLARION_5500_PREAMP_HARDWARE_CONFIG,
  PreampClarion5500,
} from '../../dsp/preamps/PreampClarion5500';
import {
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../HardwareModuleCatalog';
import type { MachineId } from '../Machine';
import type { EqualizerHardwareConfig } from '../MachineHardwareConfig';
import { CLARION_5500_CONFIG } from './Clarion5500Config';
import { ClarionXa5500EchoUnit } from './ClarionXa5500EchoUnit';
import { ClarionXa5500RhythmUnit } from './ClarionXa5500RhythmUnit';
import type {
  Xa5500ChannelState,
  Xa5500MixerAndMasterState,
} from './Clarion5500Types';

export interface ClarionCreativeDspHooks {
  beginSampleFrame?: () => void;
  applyDynamicAutomation?: (evaluator: import('../../session/CaseAutomation').AutomationCurveEvaluator) => void;
  processChannelPostPreamp?: (chIdx: number, sample: number) => number;
  processChannelPostEq?: (chIdx: number, sample: number) => number;
  getChannelPostFx1Tap?: (chIdx: number) => number;
  emitChannelSends?: (
    chIdx: number,
    postFaderPostInsert: number,
    preFaderPostInsert: number,
    preFaderPreInsert: number,
    postFaderPreInsert: number,
    postFx1PreFader: number,
    postFx1PostFader: number
  ) => void;
  processUniversalReturnsAndMaster?: (
    stereoInL: number,
    stereoInR: number,
    out: { left: number; right: number },
    preMasterInL?: number,
    preMasterInR?: number,
    preMasterOut?: { left: number; right: number }
  ) => void;
}

export interface Xa5500MixerInput {
  /** Salidas de pista 1–4 del XD-5500 */
  xdTrackOuts: readonly [number, number, number, number];
  /** Entradas MIC/LINE/Guitar Hi-Z externas de los canales 1–4 del XA-5500 */
  extLineIn: readonly [number, number, number, number];
  /** Bus Send proveniente del XD-5500 cuando algún canal XD está en modo 'send' */
  xdSendBusIn: number;
  /** Retorno de mezcla XD Mix Out hacia Aux */
  xdMixOutL: number;
  xdMixOutR: number;
  /** Indica si XD MIX OUT -> XA AUX está conectado en la interconexión */
  xdMixOutConnected?: boolean;
  /** Reproducción estéreo del deck cassette XA-5500 */
  stereoDeckPbL: number;
  stereoDeckPbR: number;
  /** Conmutar monitoreo desde deck estéreo del XA-5500 */
  monitorFromStereoDeck: boolean;
}

export interface Xa5500MixerStepOutput {
  /** Señal de entrada por canal para medidores LED de canal */
  channelInputTap: [number, number, number, number];
  /** Indicador de sobrecarga OL por canal */
  channelInputOverload: [boolean, boolean, boolean, boolean];
  /** Pre-master (para medidor Master PRE) */
  preMasterL: number;
  preMasterR: number;
  /** Salida Line Out / Master (no coloreada por parlantes XS-5500) */
  masterOutL: number;
  masterOutR: number;
  /** Salida de auriculares XA-5500 */
  phonesL: number;
  phonesR: number;
  /** Salida de amplificador de 30W / monitores XS-5500 opcionales */
  speakerOutL: number;
  speakerOutR: number;
}

function gainFromFader(fader01: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(fader01) ? fader01 : 0));
  if (c <= 0.002) return 0;
  return Math.pow(c / 0.75, 2.0);
}

/**
 * Sección mezcladora, EQ de canal (Bass/Treble), EQ gráfico estéreo de 7 bandas,
 * Eco analógico, Unidad de Ritmos (8 presets) y Amplificador 30 W / Monitores XS-5500
 * del Clarion XA-5500 (1983).
 */
export class ClarionXa5500MixerUnit {
  public readonly sampleRate: number;
  public readonly graphicEq: Clarion7BandGraphicEq;
  public readonly echoUnit: ClarionXa5500EchoUnit;
  public readonly rhythmUnit: ClarionXa5500RhythmUnit;

  private readonly preamps: [
    ChannelPreamp,
    ChannelPreamp,
    ChannelPreamp,
    ChannelPreamp,
  ];
  private readonly eqs: [
    ChannelEqualizer,
    ChannelEqualizer,
    ChannelEqualizer,
    ChannelEqualizer,
  ];
  private readonly preampCaches: [
    Map<string, ChannelPreamp>,
    Map<string, ChannelPreamp>,
    Map<string, ChannelPreamp>,
    Map<string, ChannelPreamp>,
  ];
  private readonly eqCaches: [
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
  ];
  private readonly activePreampKeys: [string, string, string, string] = [
    '__base__',
    '__base__',
    '__base__',
    '__base__',
  ];
  private readonly activeEqKeys: [string, string, string, string] = [
    '__base__',
    '__base__',
    '__base__',
    '__base__',
  ];

  // Simuladores acústicos XS-5500 de 3 vías 8 ohm (SOLO en salida de parlantes de monitorización)
  private readonly xs5500HpL: BiquadFilter;
  private readonly xs5500HpR: BiquadFilter;
  private readonly xs5500MidL: BiquadFilter;
  private readonly xs5500MidR: BiquadFilter;
  private readonly xs5500LpL: BiquadFilter;
  private readonly xs5500LpR: BiquadFilter;

  private powerOn = true;
  private channelStates: [
    Xa5500ChannelState,
    Xa5500ChannelState,
    Xa5500ChannelState,
    Xa5500ChannelState,
  ];
  private masterLevel = 0.8;
  private phonesLevel = 0.7;
  private smoothedMasterLevel = 0.8;
  private smoothedPhonesLevel = 0.7;
  private readonly smoothedFaders = new Float64Array([0.75, 0.75, 0.75, 0.75]);
  private readonly smoothedPans = new Float64Array([0, 0, 0, 0]);
  private readonly smoothedMonitorLevels = new Float64Array([0.7, 0.7, 0.7, 0.7]);
  private readonly smoothedMuteGains = new Float64Array([1, 1, 1, 1]);
  private speakerMonitorEnabled = false;
  private xs5500SpeakersEnabled = false;
  private lastGraphicEqEnabled = true;
  private readonly cachedGraphicEqBands = new Float64Array(7);

  private readonly masterScratch = { left: 0, right: 0 };
  private readonly preMasterScratch = { left: 0, right: 0 };

  public readonly outScratch: Xa5500MixerStepOutput = {
    channelInputTap: [0, 0, 0, 0],
    channelInputOverload: [false, false, false, false],
    preMasterL: 0,
    preMasterR: 0,
    masterOutL: 0,
    masterOutR: 0,
    phonesL: 0,
    phonesR: 0,
    speakerOutL: 0,
    speakerOutR: 0,
  };

  constructor(sampleRate: number = PROJECT_SAMPLE_RATE) {
    this.sampleRate = sampleRate;
    this.graphicEq = new Clarion7BandGraphicEq(sampleRate);
    this.echoUnit = new ClarionXa5500EchoUnit(sampleRate);
    this.rhythmUnit = new ClarionXa5500RhythmUnit(sampleRate);

    const basePre0 = new PreampClarion5500(sampleRate, CLARION_5500_PREAMP_HARDWARE_CONFIG);
    const basePre1 = new PreampClarion5500(sampleRate, CLARION_5500_PREAMP_HARDWARE_CONFIG);
    const basePre2 = new PreampClarion5500(sampleRate, CLARION_5500_PREAMP_HARDWARE_CONFIG);
    const basePre3 = new PreampClarion5500(sampleRate, CLARION_5500_PREAMP_HARDWARE_CONFIG);
    this.preamps = [basePre0, basePre1, basePre2, basePre3];

    const baseEq0 = new EqClarion5500(sampleRate, CLARION_5500_EQUALIZER_HARDWARE_CONFIG);
    const baseEq1 = new EqClarion5500(sampleRate, CLARION_5500_EQUALIZER_HARDWARE_CONFIG);
    const baseEq2 = new EqClarion5500(sampleRate, CLARION_5500_EQUALIZER_HARDWARE_CONFIG);
    const baseEq3 = new EqClarion5500(sampleRate, CLARION_5500_EQUALIZER_HARDWARE_CONFIG);
    this.eqs = [baseEq0, baseEq1, baseEq2, baseEq3];

    this.preampCaches = [
      new Map<string, ChannelPreamp>([['__base__', basePre0]]),
      new Map<string, ChannelPreamp>([['__base__', basePre1]]),
      new Map<string, ChannelPreamp>([['__base__', basePre2]]),
      new Map<string, ChannelPreamp>([['__base__', basePre3]]),
    ];
    this.eqCaches = [
      new Map<string, ChannelEqualizer>([['__base__', baseEq0]]),
      new Map<string, ChannelEqualizer>([['__base__', baseEq1]]),
      new Map<string, ChannelEqualizer>([['__base__', baseEq2]]),
      new Map<string, ChannelEqualizer>([['__base__', baseEq3]]),
    ];

    this.xs5500HpL = new BiquadFilter(sampleRate);
    this.xs5500HpR = new BiquadFilter(sampleRate);
    this.xs5500MidL = new BiquadFilter(sampleRate);
    this.xs5500MidR = new BiquadFilter(sampleRate);
    this.xs5500LpL = new BiquadFilter(sampleRate);
    this.xs5500LpR = new BiquadFilter(sampleRate);

    const lowFc = CLARION_5500_CONFIG.xa5500.xs5500LowCornerHz.value;
    const hiFc = Math.min(
      sampleRate * 0.42,
      CLARION_5500_CONFIG.xa5500.xs5500HighRolloffHz.value
    );
    this.xs5500HpL.setParameters('highpass', lowFc, 0.8, 0, true);
    this.xs5500HpR.setParameters('highpass', lowFc, 0.8, 0, true);
    this.xs5500MidL.setParameters('peaking', 2600, 1.1, 2.2, true);
    this.xs5500MidR.setParameters('peaking', 2600, 1.1, 2.2, true);
    this.xs5500LpL.setParameters('lowpass', hiFc, 0.707, 0, true);
    this.xs5500LpR.setParameters('lowpass', hiFc, 0.707, 0, true);

    const mkCh = (ch: 1 | 2 | 3 | 4): Xa5500ChannelState => ({
      channelNumber: ch,
      inputSource: 'xd-tape',
      inputTrimDb: 0,
      bassDb: 0,
      trebleDb: 0,
      pan: 0,
      monitorLevel: 0.7,
      effectAssign: false,
      fader: 0.75,
      mute: false,
      solo: false,
      preampModelId: 'clarion-5500',
      eqModelId: 'clarion-5500',
    });
    this.channelStates = [mkCh(1), mkCh(2), mkCh(3), mkCh(4)];
  }

  private createEqualizerInstance(eqConfig: EqualizerHardwareConfig): ChannelEqualizer {
    if (eqConfig.topology === 'two-band-shelving') {
      return new BaxandallEq144(this.sampleRate, eqConfig);
    }
    if (eqConfig.topology === 'two-band-shelf-peak') {
      return new EqFostex250(this.sampleRate, eqConfig);
    }
    if (eqConfig.topology === 'single-band-high-shelf') {
      return new EqYamahaMm30(this.sampleRate, eqConfig);
    }
    if (eqConfig.topology === 'two-band-bass-treble') {
      return new EqClarion5500(this.sampleRate, eqConfig);
    }
    if (eqConfig.circuitModel === 'tascam-246') {
      return new ParametricEq246(this.sampleRate, eqConfig);
    }
    return new ParametricEq244(this.sampleRate, eqConfig);
  }

  private resolvePreampInstance(idx: number, preampModelId?: MachineId): void {
    const key =
      !preampModelId || preampModelId === 'clarion-5500' ? '__base__' : preampModelId;
    if (key === this.activePreampKeys[idx]) return;

    const cache = this.preampCaches[idx];
    let inst = cache.get(key);
    if (!inst) {
      const resolved = resolvePreampModuleConfig(
        preampModelId,
        CLARION_5500_PREAMP_HARDWARE_CONFIG
      );
      inst =
        resolved.modelId === 'clarion-5500'
          ? cache.get('__base__')!
          : createChannelPreamp(this.sampleRate, resolved.config);
      cache.set(key, inst);
    }
    this.preamps[idx] = inst;
    this.activePreampKeys[idx] = key;
  }

  private resolveEqInstance(idx: number, eqModelId?: MachineId): void {
    const key = !eqModelId || eqModelId === 'clarion-5500' ? '__base__' : eqModelId;
    if (key === this.activeEqKeys[idx]) return;

    const cache = this.eqCaches[idx];
    let inst = cache.get(key);
    if (!inst) {
      const resolved = resolveEqualizerModuleConfig(
        eqModelId,
        CLARION_5500_EQUALIZER_HARDWARE_CONFIG
      );
      inst =
        resolved.modelId === 'clarion-5500'
          ? cache.get('__base__')!
          : this.createEqualizerInstance(resolved.config);
      cache.set(key, inst);
    }
    this.eqs[idx] = inst;
    this.activeEqKeys[idx] = key;
  }

  public reset(): void {
    for (let i = 0; i < 4; i++) {
      this.preamps[i].reset();
      this.eqs[i].reset();
    }
    this.graphicEq.reset();
    this.echoUnit.reset();
    this.rhythmUnit.reset();
    this.xs5500HpL.resetState();
    this.xs5500HpR.resetState();
    this.xs5500MidL.resetState();
    this.xs5500MidR.resetState();
    this.xs5500LpL.resetState();
    this.xs5500LpR.resetState();
  }

  public applyState(state: Xa5500MixerAndMasterState, immediate = false): void {
    this.powerOn = state.powerOn !== false;
    this.masterLevel = Math.max(0, Math.min(1, state.masterLevel));
    this.phonesLevel = Math.max(0, Math.min(1, state.phonesLevel));
    this.speakerMonitorEnabled = Boolean(state.speakerMonitorEnabled);
    this.xs5500SpeakersEnabled = Boolean(state.xs5500SpeakersEnabled);

    this.lastGraphicEqEnabled = state.graphicEqEnabled !== false;
    this.graphicEq.setEnabled(this.lastGraphicEqEnabled);
    for (let i = 0; i < 7; i++) {
      this.cachedGraphicEqBands[i] = state.graphicEqBandsDb[i] ?? 0;
    }
    this.graphicEq.setAllBands(state.graphicEqBandsDb, immediate);
    this.echoUnit.applyState(state.echo, immediate);
    this.rhythmUnit.applyState(state.rhythm);

    for (let i = 0; i < 4; i++) {
      const ch = state.channels[i];
      if (!ch) continue;
      this.channelStates[i] = { ...ch };
      this.resolvePreampInstance(i, ch.preampModelId);
      this.resolveEqInstance(i, ch.eqModelId);
      this.preamps[i].setTrimDb(ch.inputTrimDb, immediate);
      this.eqs[i].update(
        ch.eqLowMidFreqHz ?? 100,
        ch.bassDb,
        ch.eqMidHighFreqHz ?? 10000,
        ch.trebleDb,
        immediate
      );
      if (immediate) {
        this.smoothedFaders[i] = Math.max(0, Math.min(1, ch.fader));
        this.smoothedPans[i] = Math.max(-1, Math.min(1, ch.pan));
        this.smoothedMonitorLevels[i] = Math.max(0, Math.min(1, ch.monitorLevel));
      }
    }
    if (immediate) {
      this.smoothedMasterLevel = this.masterLevel;
      this.smoothedPhonesLevel = this.phonesLevel;
      let anySoloInit = false;
      for (let i = 0; i < 4; i++) {
        if (this.channelStates[i].solo) {
          anySoloInit = true;
          break;
        }
      }
      for (let i = 0; i < 4; i++) {
        const isMuted = this.channelStates[i].mute || (anySoloInit && !this.channelStates[i].solo);
        this.smoothedMuteGains[i] = isMuted ? 0 : 1;
      }
    }
  }

  public setAutomationMasterLevel(level: number): void {
    this.masterLevel = Math.max(0, Math.min(1, level));
  }

  public setAutomationPhonesLevel(level: number): void {
    this.phonesLevel = Math.max(0, Math.min(1, level));
  }

  public setAutomationGraphicEq(enabled?: boolean, bandIdx?: number, gainDb?: number): void {
    if (enabled !== undefined && this.lastGraphicEqEnabled !== enabled) {
      this.lastGraphicEqEnabled = enabled;
      this.graphicEq.setEnabled(enabled);
    }
    if (
      bandIdx !== undefined &&
      gainDb !== undefined &&
      bandIdx >= 0 &&
      bandIdx < 7 &&
      Number.isFinite(gainDb)
    ) {
      const geqRange = CLARION_5500_CONFIG.xa5500.graphicEqRangeDb.value;
      const clamped = Math.max(-geqRange, Math.min(geqRange, gainDb));
      if (Math.abs(clamped - this.cachedGraphicEqBands[bandIdx]) > 1e-4) {
        this.cachedGraphicEqBands[bandIdx] = clamped;
        this.graphicEq.setBandGainDb(bandIdx, clamped, false);
      }
    }
  }

  public setAutomationExtendedChannelScalar(
    channelIdx: number,
    paramCode: number,
    value: number
  ): void {
    if (channelIdx < 0 || channelIdx >= 4 || !Number.isFinite(value)) return;
    const ch = this.channelStates[channelIdx];
    if (!ch) return;
    if (paramCode === 1) {
      ch.solo = value >= 0.5;
    } else if (paramCode === 2) {
      const maxTrimDb = resolvePreampModuleConfig(
        ch.preampModelId ?? 'clarion-5500',
        CLARION_5500_PREAMP_HARDWARE_CONFIG
      ).config.trimRangeDb.value;
      const clamped = Math.max(0, Math.min(maxTrimDb, value));
      if (Math.abs(clamped - ch.inputTrimDb) > 1e-5) {
        ch.inputTrimDb = clamped;
        this.preamps[channelIdx].setTrimDb(clamped, false);
      }
    } else if (paramCode === 8 || paramCode === 9) {
      if (paramCode === 8) {
        const prev = ch.eqLowMidFreqHz ?? 100;
        if (Math.abs(value - prev) <= 1e-3) return;
        ch.eqLowMidFreqHz = value;
      } else {
        const prev = ch.eqMidHighFreqHz ?? 10000;
        if (Math.abs(value - prev) <= 1e-3) return;
        ch.eqMidHighFreqHz = value;
      }
      this.eqs[channelIdx].update(
        ch.eqLowMidFreqHz ?? 100,
        ch.bassDb,
        ch.eqMidHighFreqHz ?? 10000,
        ch.trebleDb,
        false
      );
    } else if (paramCode === 14) {
      ch.monitorLevel = Math.max(0, Math.min(1, value));
    } else if (paramCode === 22) {
      ch.effectAssign = value >= 0.5;
    }
  }

  public setAutomationScalars(
    channelIdx: number,
    fader?: number,
    pan?: number,
    mute?: boolean,
    echoSend?: number,
    bassDb?: number,
    trebleDb?: number
  ): void {
    if (channelIdx < 0 || channelIdx >= 4) return;
    const ch = this.channelStates[channelIdx];
    if (!ch) return;
    if (fader !== undefined) ch.fader = Math.max(0, Math.min(1, fader));
    if (pan !== undefined) ch.pan = Math.max(-1, Math.min(1, pan));
    if (mute !== undefined) ch.mute = mute;
    if (echoSend !== undefined) ch.effectAssign = echoSend >= 0.5;
    if (bassDb !== undefined || trebleDb !== undefined) {
      const eqMaxDb = resolveEqualizerModuleConfig(
        ch.eqModelId ?? 'clarion-5500',
        CLARION_5500_EQUALIZER_HARDWARE_CONFIG
      ).config.gainRangeDb.value;
      const nextBass =
        bassDb !== undefined ? Math.max(-eqMaxDb, Math.min(eqMaxDb, bassDb)) : ch.bassDb;
      const nextTreble =
        trebleDb !== undefined ? Math.max(-eqMaxDb, Math.min(eqMaxDb, trebleDb)) : ch.trebleDb;
      if (Math.abs(nextBass - ch.bassDb) > 1e-4 || Math.abs(nextTreble - ch.trebleDb) > 1e-4) {
        ch.bassDb = nextBass;
        ch.trebleDb = nextTreble;
        this.eqs[channelIdx].update(
          ch.eqLowMidFreqHz ?? 100,
          ch.bassDb,
          ch.eqMidHighFreqHz ?? 10000,
          ch.trebleDb,
          false
        );
      }
    }
  }

  public processSample(
    input: Xa5500MixerInput,
    hooks?: ClarionCreativeDspHooks
  ): Xa5500MixerStepOutput {
    if (!this.powerOn) {
      this.outScratch.channelInputTap[0] = 0;
      this.outScratch.channelInputTap[1] = 0;
      this.outScratch.channelInputTap[2] = 0;
      this.outScratch.channelInputTap[3] = 0;
      this.outScratch.channelInputOverload[0] = false;
      this.outScratch.channelInputOverload[1] = false;
      this.outScratch.channelInputOverload[2] = false;
      this.outScratch.channelInputOverload[3] = false;
      this.outScratch.preMasterL = 0;
      this.outScratch.preMasterR = 0;
      this.outScratch.masterOutL = 0;
      this.outScratch.masterOutR = 0;
      this.outScratch.phonesL = 0;
      this.outScratch.phonesR = 0;
      this.outScratch.speakerOutL = 0;
      this.outScratch.speakerOutR = 0;
      return this.outScratch;
    }

    hooks?.beginSampleFrame?.();

    let anySolo = false;
    for (let i = 0; i < 4; i++) {
      if (this.channelStates[i].solo) {
        anySolo = true;
        break;
      }
    }

    let mixL = 0;
    let mixR = 0;
    let monSendSum = 0;
    let echoSendSum = input.xdSendBusIn;

    for (let i = 0; i < 4; i++) {
      const st = this.channelStates[i];
      let rawIn = 0;
      let usePreamp = false;

      if (st.inputSource === 'xd-tape') {
        rawIn = input.xdTrackOuts[i];
      } else if (st.inputSource === 'mic-line') {
        rawIn = input.extLineIn[i];
        usePreamp = true;
      } else if (st.inputSource === 'guitar-hi-z') {
        // Guitar Hi-Z recibe ligera impedancia alta / calidez de entrada + preamp activo
        rawIn = input.extLineIn[i] * 1.18;
        usePreamp = true;
      } else if (st.inputSource === 'aux') {
        const useXdMixOut =
          input.xdMixOutConnected !== undefined
            ? input.xdMixOutConnected
            : input.xdMixOutL !== 0 || input.xdMixOutR !== 0;
        if (useXdMixOut) {
          rawIn =
            i === 0
              ? input.xdMixOutL
              : i === 1
              ? input.xdMixOutR
              : (input.xdMixOutL + input.xdMixOutR) * 0.5;
        } else {
          rawIn = input.extLineIn[i];
        }
      } else {
        rawIn = 0;
      }

      const preOut = usePreamp ? this.preamps[i].processSample(rawIn, true) : rawIn;
      this.outScratch.channelInputTap[i] = preOut;
      this.outScratch.channelInputOverload[i] =
        this.preamps[i].isOverloadLedLit() ||
        Math.abs(preOut) >= NOMINAL_0VU_INTERNAL * 4.5;

      // C.A.S.E. Insert Post-Preamp
      const postAccess = hooks?.processChannelPostPreamp
        ? hooks.processChannelPostPreamp(i, preOut)
        : preOut;

      // Canal EQ (Bass & Treble o módulo EQ intercambiable de otro modelo)
      const postEq = this.eqs[i].processSample(postAccess);

      // C.A.S.E. Inserts Post-EQ (1 & 2)
      const postChannelInserts = hooks?.processChannelPostEq
        ? hooks.processChannelPostEq(i, postEq)
        : postEq;
      const postFx1Pre = hooks?.getChannelPostFx1Tap
        ? hooks.getChannelPostFx1Tap(i)
        : postEq;

      if (this.smoothedFaders[i] !== st.fader) {
        const diff = st.fader - this.smoothedFaders[i];
        this.smoothedFaders[i] =
          Math.abs(diff) < 1e-6 ? st.fader : this.smoothedFaders[i] + diff * 0.015;
      }
      if (this.smoothedPans[i] !== st.pan) {
        const diff = st.pan - this.smoothedPans[i];
        this.smoothedPans[i] =
          Math.abs(diff) < 1e-6 ? st.pan : this.smoothedPans[i] + diff * 0.015;
      }
      if (this.smoothedMonitorLevels[i] !== st.monitorLevel) {
        const diff = st.monitorLevel - this.smoothedMonitorLevels[i];
        this.smoothedMonitorLevels[i] =
          Math.abs(diff) < 1e-6 ? st.monitorLevel : this.smoothedMonitorLevels[i] + diff * 0.015;
      }
      const isMuted = st.mute || (anySolo && !st.solo);
      const targetMuteGain = isMuted ? 0 : 1;
      if (this.smoothedMuteGains[i] !== targetMuteGain) {
        const diff = targetMuteGain - this.smoothedMuteGains[i];
        this.smoothedMuteGains[i] =
          Math.abs(diff) < 1e-6 ? targetMuteGain : this.smoothedMuteGains[i] + diff * 0.015;
      }
      const faderGain = gainFromFader(this.smoothedFaders[i]);
      const activeGain = faderGain * this.smoothedMuteGains[i];

      const postFaderPostInsert = postChannelInserts * activeGain;
      const postFaderPreInsert = postEq * activeGain;
      const postFx1PostFader = postFx1Pre * activeGain;

      hooks?.emitChannelSends?.(
        i,
        postFaderPostInsert,
        postChannelInserts * this.smoothedMuteGains[i],
        preOut,
        preOut * activeGain,
        postFx1Pre * this.smoothedMuteGains[i],
        postFx1PostFader
      );

      if (this.smoothedMuteGains[i] > 1e-6) {
        const angle = (this.smoothedPans[i] + 1) * 0.25 * Math.PI;
        mixL += postFaderPostInsert * Math.cos(angle);
        mixR += postFaderPostInsert * Math.sin(angle);
        monSendSum +=
          postChannelInserts *
          this.smoothedMuteGains[i] *
          gainFromFader(this.smoothedMonitorLevels[i]) *
          0.55;
        if (st.effectAssign) {
          echoSendSum += postFaderPostInsert * 0.72;
        }
      }
    }

    if (this.smoothedMasterLevel !== this.masterLevel) {
      const diff = this.masterLevel - this.smoothedMasterLevel;
      this.smoothedMasterLevel =
        Math.abs(diff) < 1e-6 ? this.masterLevel : this.smoothedMasterLevel + diff * 0.015;
    }
    if (this.smoothedPhonesLevel !== this.phonesLevel) {
      const diff = this.phonesLevel - this.smoothedPhonesLevel;
      this.smoothedPhonesLevel =
        Math.abs(diff) < 1e-6 ? this.phonesLevel : this.smoothedPhonesLevel + diff * 0.015;
    }

    // Eco analógico y Unidad de Ritmos (8 presets fijos)
    const echoWet = this.echoUnit.processSample(echoSendSum);
    const rhythmOut = this.rhythmUnit.processSample();

    const rawBusL = mixL + echoWet + rhythmOut;
    const rawBusR = mixR + echoWet + rhythmOut;

    // Ecualizador gráfico estéreo de 7 bandas
    const geqPair = this.graphicEq.processStereoSample(rawBusL, rawBusR);

    // Master PRE + Retornos universales FX A/B + Master Inserts C.A.S.E.
    const masterGain = gainFromFader(this.smoothedMasterLevel);
    let preMasterL = geqPair[0];
    let preMasterR = geqPair[1];
    let postInsertL = geqPair[0] * masterGain;
    let postInsertR = geqPair[1] * masterGain;

    if (hooks?.processUniversalReturnsAndMaster) {
      hooks.processUniversalReturnsAndMaster(
        geqPair[0] * masterGain,
        geqPair[1] * masterGain,
        this.masterScratch,
        geqPair[0],
        geqPair[1],
        this.preMasterScratch
      );
      preMasterL = this.preMasterScratch.left;
      preMasterR = this.preMasterScratch.right;
      postInsertL = this.masterScratch.left;
      postInsertR = this.masterScratch.right;
    }

    this.outScratch.preMasterL = preMasterL;
    this.outScratch.preMasterR = preMasterR;
    this.outScratch.masterOutL = postInsertL;
    this.outScratch.masterOutR = postInsertR;

    // Monitorización: puede mezclar deck estéreo maestro del XA-5500 y bus de monitorización
    const deckMonL = input.monitorFromStereoDeck ? input.stereoDeckPbL : 0;
    const deckMonR = input.monitorFromStereoDeck ? input.stereoDeckPbR : 0;
    const monBaseL =
      (input.monitorFromStereoDeck ? deckMonL : postInsertL) + monSendSum;
    const monBaseR =
      (input.monitorFromStereoDeck ? deckMonR : postInsertR) + monSendSum;

    const phonesGain = gainFromFader(this.smoothedPhonesLevel);
    this.outScratch.phonesL = monBaseL * phonesGain;
    this.outScratch.phonesR = monBaseR * phonesGain;

    // Amplificador integrado de 30W + simulación acústica opcional XS-5500 (SOLO monitores)
    if (this.speakerMonitorEnabled) {
      if (this.xs5500SpeakersEnabled) {
        const fL = this.xs5500LpL.processSample(
          this.xs5500MidL.processSample(this.xs5500HpL.processSample(monBaseL))
        );
        const fR = this.xs5500LpR.processSample(
          this.xs5500MidR.processSample(this.xs5500HpR.processSample(monBaseR))
        );
        this.outScratch.speakerOutL = fL;
        this.outScratch.speakerOutR = fR;
      } else {
        this.outScratch.speakerOutL = monBaseL;
        this.outScratch.speakerOutR = monBaseR;
      }
    } else {
      this.outScratch.speakerOutL = 0;
      this.outScratch.speakerOutR = 0;
    }

    return this.outScratch;
  }
}
