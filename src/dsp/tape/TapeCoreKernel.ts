import { CassetteState, SparseTapeMedium, TapeDefect } from '../../cassette/Cassette';
import type { ExperimentalLabConfig } from '../../cassette/TapeCompatibility';
import { metersToSampleIndex } from '../../cassette/TapePosition';
import { MonitoringEngine } from '../../engine/MonitoringEngine';
import {
  DEFAULT_PERFORMANCE_PROFILE,
  PerformanceProfileId,
  resolvePerformanceProfile,
} from '../../engine/PerformanceProfile';
import { TransportEngine } from '../../engine/TransportEngine';
import {
  ChannelMonitorSource,
  FostexMeterMode,
  FostexPhonesSource,
  isExternalChannelInput,
  MonitoringMode,
  RecordingMode,
  TrackRecordState,
} from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import {
  getFostexChannelBusGroup,
  resolveFostex250RecordingRouting,
} from '../../machines/fostex250/Fostex250Routing';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import type { Pb44AccessoryProcessor } from '../../machines/yamahaMt44/Pb44PatchbayUnit';
import {
  YamahaMt44CreativeDspHooks,
  YamahaMt44System,
  YamahaMt44SystemBlockInput,
} from '../../machines/yamahaMt44/YamahaMt44System';
import type {
  Mt44TrackIndex,
  YamahaMt44SystemSessionExtension,
} from '../../machines/yamahaMt44/YamahaMt44Types';
import type {
  Clarion5500SystemSessionExtension,
  Clarion5500TelemetryData,
} from '../../machines/clarion5500/Clarion5500Types';
import {
  Clarion5500System,
  Clarion5500SystemBlockInput,
  ClarionStereoDeckCommand,
} from '../../machines/clarion5500/Clarion5500System';
import type { ClarionCreativeDspHooks } from '../../machines/clarion5500/ClarionXa5500MixerUnit';
import { FostexX15System } from '../../machines/fostexX15/FostexX15System';
import type {
  FostexX15SystemSessionExtension,
  FostexX15TelemetryData,
} from '../../machines/fostexX15/FostexX15Types';
import { AuxSystem } from '../../mixer/Aux';
import { StereoBusPair } from '../../mixer/Bus';
import { AccessInsertType, MixerChannel } from '../../mixer/Channel';
import { MasterSection } from '../../mixer/Master';
import { TapeCueMixer } from '../../mixer/TapeCue';
import {
  SOURCE_IDX_AUX_1,
  SOURCE_IDX_AUX_2,
  SOURCE_IDX_BUS_L,
  SOURCE_IDX_BUS_R,
  SOURCE_IDX_CH_BASE,
  SOURCE_IDX_IN_BASE,
  SOURCE_IDX_TAPE_BASE,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import { UniversalRoutingGraphConfig } from '../../routing/UniversalRoutingTypes';
import {
  AutomationCurveEvaluator,
  CaseAutomationState,
} from '../../session/CaseAutomation';
import type { ChannelMixerState, TransportSnapshot } from '../../session/Session';
import { StereoSamplePair, UniversalProcessorType } from '../effects/UniversalProcessorCatalog';
import { applyTrackCrosstalk, HEAD_CALIBRATION, PermalloyHeadStage } from '../heads/HeadStage';
import {
  PhysicalHeadCouplerSnapshot,
  PhysicalTapeHeadCoupler,
} from '../heads/PhysicalTapeHeadCoupler';
import { DefectEvaluation, evaluateTapeDefectsAtPosition } from '../noise/TapeDefectProcessor';
import { DbxTypeIIDecoder, DbxTypeIIEncoder } from '../noise-reduction/DbxTypeII';
import { DolbyBDecoder, DolbyBEncoder } from '../noise-reduction/DolbyB';
import { DolbyCDecoder, DolbyCEncoder } from '../noise-reduction/DolbyC';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import {
  ChannelMeterAccumulator,
  ChannelTripleMeterTelemetry,
  copyStageMeterTelemetry,
  createIdleChannelTripleMeterTelemetry,
  createIdleStageMeterTelemetry,
  METER_CALIBRATION,
  StageMeterTelemetry,
  stageMeterTelemetryEqual,
} from '../metering/ChannelMeter';
import {
  copyMasterSpectrum,
  createIdleMasterSpectrum,
  MasterSpectrumTuple,
  masterSpectrumEqual,
  PostMasterSpectrumAnalyzer,
} from '../metering/SpectrumAnalyzer';
import { MagneticTapeStage } from './MagneticTapeStage';
import { TapeFormulationId } from './TapeProfiles';

export interface DspBlockContext {
  inputs: readonly Float32Array[];
  outputs: [Float32Array, Float32Array]; // Monitor output L/R (or Line Out when monitor matches)
  lineOut?: [Float32Array, Float32Array]; // Optional dedicated stereo Line Out L/R
  trackOutputs?: [Float32Array, Float32Array, Float32Array, Float32Array]; // Optional 4-ch TAPE OUT
  auxOutputs?: [Float32Array, Float32Array]; // Optional stereo AUX SEND OUT
  auxOutputs2?: [Float32Array, Float32Array]; // Optional stereo AUX 2 / EFF 2 OUT
  blockSize: number;
}

export interface KernelTelemetrySnapshot {
  trackLevels: [number, number, number, number];
  masterInputLevelL: number;
  masterInputLevelR: number;
  masterLevelL: number;
  masterLevelR: number;
  channelOverloadLeds: boolean[];
  busOverloadL: boolean;
  busOverloadR: boolean;
  channelMeters: ChannelTripleMeterTelemetry[];
  busMeters: [StageMeterTelemetry, StageMeterTelemetry, StageMeterTelemetry, StageMeterTelemetry];
  masterMeters: [StageMeterTelemetry, StageMeterTelemetry];
  masterPreFaderMeters: [StageMeterTelemetry, StageMeterTelemetry];
  masterSpectrum: MasterSpectrumTuple;
  reelTapeMeter: StageMeterTelemetry;
  clarionTelemetry?: Clarion5500TelemetryData;
  fostexX15Telemetry?: FostexX15TelemetryData;
}

export function createIdleTelemetrySnapshot(channelCount = 4): KernelTelemetrySnapshot {
  const count = Math.max(2, Math.min(6, Math.floor(channelCount)));
  const channelOverloadLeds: boolean[] = [];
  const channelMeters: ChannelTripleMeterTelemetry[] = [];
  for (let i = 0; i < count; i++) {
    channelOverloadLeds.push(false);
    channelMeters.push(createIdleChannelTripleMeterTelemetry());
  }
  return {
    trackLevels: [0, 0, 0, 0],
    masterInputLevelL: 0,
    masterInputLevelR: 0,
    masterLevelL: 0,
    masterLevelR: 0,
    channelOverloadLeds,
    busOverloadL: false,
    busOverloadR: false,
    channelMeters,
    busMeters: [
      createIdleStageMeterTelemetry(),
      createIdleStageMeterTelemetry(),
      createIdleStageMeterTelemetry(),
      createIdleStageMeterTelemetry(),
    ],
    masterMeters: [
      createIdleStageMeterTelemetry(),
      createIdleStageMeterTelemetry(),
    ],
    masterPreFaderMeters: [
      createIdleStageMeterTelemetry(),
      createIdleStageMeterTelemetry(),
    ],
    masterSpectrum: createIdleMasterSpectrum(),
    reelTapeMeter: createIdleStageMeterTelemetry(),
  };
}

function createIdleClarionTelemetry(): Clarion5500TelemetryData {
  return {
    xd12SegLevels: [0, 0, 0, 0],
    xd12SegPeaks: [0, 0, 0, 0],
    xdRecordWaitingFlash: false,
    xaStereoDeckMeters: [0, 0],
    xaApcActive: false,
    xaApcDetectedGaps: 0,
    rhythmDownbeatBarLed: false,
    rhythmCurrentStep: 0,
    xaStereoDeckTransport: {
      state: 'STOP',
      positionMeters: 0,
      linearVelocityMetersPerSec: 0,
      headEngagement: 0,
      pitchFraction: 0,
      zeroReferenceMeters: 0,
    },
  };
}

function clarionTelemetryEqual(
  a?: Clarion5500TelemetryData,
  b?: Clarion5500TelemetryData
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (
    a.xdRecordWaitingFlash !== b.xdRecordWaitingFlash ||
    a.xaApcActive !== b.xaApcActive ||
    a.xaApcDetectedGaps !== b.xaApcDetectedGaps ||
    a.rhythmDownbeatBarLed !== b.rhythmDownbeatBarLed ||
    a.rhythmCurrentStep !== b.rhythmCurrentStep ||
    a.xaStereoDeckMeters[0] !== b.xaStereoDeckMeters[0] ||
    a.xaStereoDeckMeters[1] !== b.xaStereoDeckMeters[1]
  ) {
    return false;
  }
  for (let i = 0; i < 4; i++) {
    if (
      a.xd12SegLevels[i] !== b.xd12SegLevels[i] ||
      a.xd12SegPeaks[i] !== b.xd12SegPeaks[i]
    ) {
      return false;
    }
  }
  const ta = a.xaStereoDeckTransport;
  const tb = b.xaStereoDeckTransport;
  if (Boolean(ta) !== Boolean(tb)) return false;
  if (
    ta &&
    tb &&
    (ta.state !== tb.state ||
      ta.positionMeters !== tb.positionMeters ||
      ta.linearVelocityMetersPerSec !== tb.linearVelocityMetersPerSec ||
      ta.headEngagement !== tb.headEngagement ||
      ta.pitchFraction !== tb.pitchFraction ||
      ta.zeroReferenceMeters !== tb.zeroReferenceMeters)
  ) {
    return false;
  }
  return true;
}

function copyClarionTelemetry(
  target: Clarion5500TelemetryData,
  src: Clarion5500TelemetryData
): void {
  for (let i = 0; i < 4; i++) {
    target.xd12SegLevels[i] = src.xd12SegLevels[i];
    target.xd12SegPeaks[i] = src.xd12SegPeaks[i];
  }
  target.xdRecordWaitingFlash = src.xdRecordWaitingFlash;
  target.xaStereoDeckMeters[0] = src.xaStereoDeckMeters[0];
  target.xaStereoDeckMeters[1] = src.xaStereoDeckMeters[1];
  target.xaApcActive = src.xaApcActive;
  target.xaApcDetectedGaps = src.xaApcDetectedGaps;
  target.rhythmDownbeatBarLed = src.rhythmDownbeatBarLed;
  target.rhythmCurrentStep = src.rhythmCurrentStep;
  if (src.xaStereoDeckTransport) {
    if (!target.xaStereoDeckTransport) {
      target.xaStereoDeckTransport = { ...src.xaStereoDeckTransport };
    } else {
      target.xaStereoDeckTransport.state = src.xaStereoDeckTransport.state;
      target.xaStereoDeckTransport.positionMeters = src.xaStereoDeckTransport.positionMeters;
      target.xaStereoDeckTransport.linearVelocityMetersPerSec =
        src.xaStereoDeckTransport.linearVelocityMetersPerSec;
      target.xaStereoDeckTransport.headEngagement = src.xaStereoDeckTransport.headEngagement;
      target.xaStereoDeckTransport.pitchFraction = src.xaStereoDeckTransport.pitchFraction;
      target.xaStereoDeckTransport.zeroReferenceMeters =
        src.xaStereoDeckTransport.zeroReferenceMeters;
    }
  } else {
    target.xaStereoDeckTransport = undefined;
  }
}

function createIdleFostexX15Telemetry(): FostexX15TelemetryData {
  return {
    channelMeters: [createIdleStageMeterTelemetry(), createIdleStageMeterTelemetry()],
    channelLedLevels: [0, 0],
    channelLedPeaks: [0, 0],
    feedbackLoopActive: false,
    feedbackTracks: [false, false, false, false],
  };
}

function fostexX15TelemetryEqual(
  a?: FostexX15TelemetryData,
  b?: FostexX15TelemetryData
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (
    a.feedbackLoopActive !== b.feedbackLoopActive ||
    a.channelLedLevels[0] !== b.channelLedLevels[0] ||
    a.channelLedLevels[1] !== b.channelLedLevels[1] ||
    a.channelLedPeaks[0] !== b.channelLedPeaks[0] ||
    a.channelLedPeaks[1] !== b.channelLedPeaks[1] ||
    !stageMeterTelemetryEqual(a.channelMeters[0], b.channelMeters[0]) ||
    !stageMeterTelemetryEqual(a.channelMeters[1], b.channelMeters[1])
  ) {
    return false;
  }
  for (let i = 0; i < 4; i++) {
    if (a.feedbackTracks[i] !== b.feedbackTracks[i]) return false;
  }
  return true;
}

function copyFostexX15Telemetry(
  target: FostexX15TelemetryData,
  src: FostexX15TelemetryData
): void {
  copyStageMeterTelemetry(target.channelMeters[0], src.channelMeters[0]);
  copyStageMeterTelemetry(target.channelMeters[1], src.channelMeters[1]);
  target.channelLedLevels[0] = src.channelLedLevels[0];
  target.channelLedLevels[1] = src.channelLedLevels[1];
  target.channelLedPeaks[0] = src.channelLedPeaks[0];
  target.channelLedPeaks[1] = src.channelLedPeaks[1];
  target.feedbackLoopActive = src.feedbackLoopActive;
  for (let i = 0; i < 4; i++) {
    target.feedbackTracks[i] = src.feedbackTracks[i];
  }
}

export function telemetrySnapshotsEqual(
  a: KernelTelemetrySnapshot,
  b: KernelTelemetrySnapshot,
  spectrumOverrideB?: ReadonlyArray<number>
): boolean {
  if (
    a.masterInputLevelL !== b.masterInputLevelL ||
    a.masterInputLevelR !== b.masterInputLevelR ||
    a.masterLevelL !== b.masterLevelL ||
    a.masterLevelR !== b.masterLevelR ||
    a.busOverloadL !== b.busOverloadL ||
    a.busOverloadR !== b.busOverloadR ||
    a.trackLevels[0] !== b.trackLevels[0] ||
    a.trackLevels[1] !== b.trackLevels[1] ||
    a.trackLevels[2] !== b.trackLevels[2] ||
    a.trackLevels[3] !== b.trackLevels[3] ||
    a.channelOverloadLeds.length !== b.channelOverloadLeds.length ||
    a.channelMeters.length !== b.channelMeters.length ||
    !stageMeterTelemetryEqual(a.busMeters[0], b.busMeters[0]) ||
    !stageMeterTelemetryEqual(a.busMeters[1], b.busMeters[1]) ||
    !stageMeterTelemetryEqual(a.busMeters[2], b.busMeters[2]) ||
    !stageMeterTelemetryEqual(a.busMeters[3], b.busMeters[3]) ||
    !stageMeterTelemetryEqual(a.masterMeters[0], b.masterMeters[0]) ||
    !stageMeterTelemetryEqual(a.masterMeters[1], b.masterMeters[1]) ||
    !stageMeterTelemetryEqual(a.masterPreFaderMeters[0], b.masterPreFaderMeters[0]) ||
    !stageMeterTelemetryEqual(a.masterPreFaderMeters[1], b.masterPreFaderMeters[1]) ||
    !masterSpectrumEqual(a.masterSpectrum, spectrumOverrideB ?? b.masterSpectrum) ||
    !stageMeterTelemetryEqual(a.reelTapeMeter, b.reelTapeMeter) ||
    !clarionTelemetryEqual(a.clarionTelemetry, b.clarionTelemetry) ||
    !fostexX15TelemetryEqual(a.fostexX15Telemetry, b.fostexX15Telemetry)
  ) {
    return false;
  }
  for (let ch = 0; ch < a.channelMeters.length; ch++) {
    if (
      a.channelOverloadLeds[ch] !== b.channelOverloadLeds[ch] ||
      !stageMeterTelemetryEqual(a.channelMeters[ch].input, b.channelMeters[ch].input) ||
      !stageMeterTelemetryEqual(a.channelMeters[ch].record, b.channelMeters[ch].record) ||
      !stageMeterTelemetryEqual(a.channelMeters[ch].tapePlayback, b.channelMeters[ch].tapePlayback)
    ) {
      return false;
    }
  }
  return true;
}

export function copyTelemetrySnapshot(
  target: KernelTelemetrySnapshot,
  src: KernelTelemetrySnapshot,
  spectrumOverride?: ReadonlyArray<number>
): KernelTelemetrySnapshot {
  target.trackLevels[0] = src.trackLevels[0];
  target.trackLevels[1] = src.trackLevels[1];
  target.trackLevels[2] = src.trackLevels[2];
  target.trackLevels[3] = src.trackLevels[3];
  target.masterInputLevelL = src.masterInputLevelL;
  target.masterInputLevelR = src.masterInputLevelR;
  target.masterLevelL = src.masterLevelL;
  target.masterLevelR = src.masterLevelR;
  target.busOverloadL = src.busOverloadL;
  target.busOverloadR = src.busOverloadR;
  const copyChCount = Math.min(target.channelMeters.length, src.channelMeters.length);
  for (let ch = 0; ch < copyChCount; ch++) {
    target.channelOverloadLeds[ch] = Boolean(src.channelOverloadLeds[ch]);
    copyStageMeterTelemetry(target.channelMeters[ch].input, src.channelMeters[ch].input);
    copyStageMeterTelemetry(target.channelMeters[ch].record, src.channelMeters[ch].record);
    copyStageMeterTelemetry(target.channelMeters[ch].tapePlayback, src.channelMeters[ch].tapePlayback);
  }
  for (let b = 0; b < 4; b++) {
    copyStageMeterTelemetry(target.busMeters[b], src.busMeters[b]);
  }
  copyStageMeterTelemetry(target.masterMeters[0], src.masterMeters[0]);
  copyStageMeterTelemetry(target.masterMeters[1], src.masterMeters[1]);
  copyStageMeterTelemetry(target.masterPreFaderMeters[0], src.masterPreFaderMeters[0]);
  copyStageMeterTelemetry(target.masterPreFaderMeters[1], src.masterPreFaderMeters[1]);
  copyMasterSpectrum(target.masterSpectrum, spectrumOverride ?? src.masterSpectrum);
  copyStageMeterTelemetry(target.reelTapeMeter, src.reelTapeMeter);
  if (src.clarionTelemetry) {
    if (!target.clarionTelemetry) {
      target.clarionTelemetry = createIdleClarionTelemetry();
    }
    copyClarionTelemetry(target.clarionTelemetry, src.clarionTelemetry);
  } else {
    target.clarionTelemetry = undefined;
  }
  if (src.fostexX15Telemetry) {
    if (!target.fostexX15Telemetry) {
      target.fostexX15Telemetry = createIdleFostexX15Telemetry();
    }
    copyFostexX15Telemetry(target.fostexX15Telemetry, src.fostexX15Telemetry);
  } else {
    target.fostexX15Telemetry = undefined;
  }
  return target;
}

const MAX_SCRATCH_SAMPLES = 4096;

function makeDefaultChannelState(
  id: 1 | 2 | 3 | 4 | 5 | 6,
  lowFreqHz = 250,
  highFreqHz = 3000,
  machineId?: string,
  trackCount = 4
): ChannelMixerState {
  return {
    id,
    preampModelId: machineId,
    eqModelId: machineId,
    inputSelect: id > trackCount ? 'off' : 'tape',
    monitorEnabled: false,
    monitorSource: 'channel',
    monitorLevel: 0,
    trimDb: 0,
    eqLowMidFreqHz: lowFreqHz,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: highFreqHz,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    busAssignGroup: 'off',
    directOutToRecordIn: false,
    monmixLevel: 0.7,
    tapeCueGain: 0.7,
    tapeCuePan: 0,
  };
}

/**
 * Pure TypeScript DOM-free DSP kernel shared across AudioWorklet (realtime),
 * OfflineRenderer, and headless Vitest acceptance tests.
 * Zero heap allocations inside processBlock(); handles arbitrary blockSize <= 4096.
 */
export class Tascam244DspKernel {
  public readonly sampleRate: number;
  public readonly hardwareConfig: PortastudioHardwareConfig;
  public readonly channelCount: number;
  private readonly tape: SparseTapeMedium;
  private readonly secondaryTape: SparseTapeMedium | null;
  private readonly transport: TransportEngine;

  public readonly channels: MixerChannel[];
  public readonly buses: StereoBusPair;
  public readonly aux: AuxSystem;
  public readonly aux2: AuxSystem;
  public readonly tapeCue: TapeCueMixer;
  public readonly master: MasterSection;
  public readonly monitoring: MonitoringEngine;
  public readonly routingEngine: UniversalRoutingEngine;

  private readonly dbxEncoders: [DbxTypeIIEncoder, DbxTypeIIEncoder, DbxTypeIIEncoder, DbxTypeIIEncoder];
  private readonly dbxDecoders: [DbxTypeIIDecoder, DbxTypeIIDecoder, DbxTypeIIDecoder, DbxTypeIIDecoder];
  private readonly dolbyEncoders: [DolbyBEncoder, DolbyBEncoder];
  private readonly dolbyDecoders: [DolbyBDecoder, DolbyBDecoder, DolbyBDecoder, DolbyBDecoder];
  private readonly dolbyCEncoders: [DolbyCEncoder, DolbyCEncoder, DolbyCEncoder, DolbyCEncoder];
  private readonly dolbyCDecoders: [DolbyCDecoder, DolbyCDecoder, DolbyCDecoder, DolbyCDecoder];
  private readonly tapeStages: [MagneticTapeStage, MagneticTapeStage, MagneticTapeStage, MagneticTapeStage];
  private readonly headStages: [PermalloyHeadStage, PermalloyHeadStage, PermalloyHeadStage, PermalloyHeadStage];
  // Isolated pre-allocated preview stages for RECORD metering prior to active tape write
  private readonly previewDbxEncoders: [DbxTypeIIEncoder, DbxTypeIIEncoder, DbxTypeIIEncoder, DbxTypeIIEncoder];
  private readonly previewDolbyEncoders: [DolbyBEncoder, DolbyBEncoder];
  private readonly previewDolbyCEncoders: [DolbyCEncoder, DolbyCEncoder, DolbyCEncoder, DolbyCEncoder];
  private readonly previewTapeStages: [MagneticTapeStage, MagneticTapeStage, MagneticTapeStage, MagneticTapeStage];

  private readonly channelStates: ChannelMixerState[];
  private recordingMode: RecordingMode;
  private availablePhysicalInputs = 4;
  private dbxEnabled: boolean;
  private dbxTracks12Enabled = true;
  private dbxTracks34Enabled = true;
  private dbxTrack4SyncBypass = false;
  private dolbyCServiceBypass = false;
  private readonly isFostex250: boolean;
  private readonly yamahaMt44System: YamahaMt44System | null = null;
  private readonly yamahaPb44AccessoryBridge: Pb44AccessoryProcessor | null = null;
  private readonly yamahaCreativeDspHooks: YamahaMt44CreativeDspHooks | null = null;
  private readonly yamahaMicLineInScratch: [
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
  ] = [null, null, null, null];
  private readonly yamahaBlockInputScratch: YamahaMt44SystemBlockInput = {
    micLineIn: this.yamahaMicLineInScratch,
    auxInL: null,
    auxInR: null,
    accessory: undefined,
    creativeHooks: undefined,
  };
  private readonly yamahaPostSnapScratch: TransportSnapshot = {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
  private readonly yamahaTrackRecMeterActive = new Uint8Array(4);
  private readonly clarion5500System: Clarion5500System | null = null;
  private readonly clarionCreativeDspHooks: ClarionCreativeDspHooks | null = null;
  private readonly clarionChannelOverloads: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly clarionExtLineInScratch: [
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
  ] = [null, null, null, null];
  private readonly clarionBlockInputScratch: Clarion5500SystemBlockInput = {
    extLineIn: this.clarionExtLineInScratch,
    creativeHooks: undefined,
  };
  private readonly fostexX15System: FostexX15System | null = null;
  private readonly fostexX15ChannelOverloads: [boolean, boolean] = [false, false];
  private readonly clarionStereoDeckSnapScratch: TransportSnapshot = {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
  private lastSyncedMt44State = 'STOP';
  private lastSyncedMt44Pos = 0;
  private lastSyncedMt44Pitch = 0;
  private lastSyncedMt44ZeroRef = 0;
  private readonly fostexTrackRecStates: [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState] = [
    'safe',
    'safe',
    'safe',
    'safe',
  ];
  private fostexPhonesSource: FostexPhonesSource = 'monmix';
  private fostexMeterMode: FostexMeterMode = 'recorder';
  private readonly fostexAuxInLevels: [number, number] = [0.7, 0.7];
  private readonly fostexAuxInSmoothed: [number, number] = [0.7, 0.7];
  private readonly fostexAuxInCachedGain: [number, number] = [1, 1];
  private lastTapeSpeedRatio = 1.0;
  private defects: readonly TapeDefect[] = [];
  private offlineTapeReadMuted = false;
  private offlineTapeReadGain = 1.0;

  // Pre-allocated scratch arrays (zero GC pressure in audio thread)
  private readonly rawTapeBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly crosstalkBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly reproTrackBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly toRecordBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly isArmedLookup: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly effectiveRecActive: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly dolbyEncoderIndexForTrack: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly armedSourceType: ['none' | 'bus-l' | 'bus-r' | 'direct', 'none' | 'bus-l' | 'bus-r' | 'direct', 'none' | 'bus-l' | 'bus-r' | 'direct', 'none' | 'bus-l' | 'bus-r' | 'direct'] = ['none', 'none', 'none', 'none'];
  private readonly chPgmAssignMask: Uint8Array;
  private readonly pgmRecTrackSum = new Float64Array(4);
  private readonly pgmCleanRecTrackSum = new Float64Array(4);
  private readonly fostexBusGroup = new Uint8Array(4);
  private readonly fostexBusRaw = new Float64Array(4);
  private readonly fostexCleanBusRaw = new Float64Array(4);
  private readonly fostexBusPost = new Float64Array(4);
  private readonly fostexCleanBusPost = new Float64Array(4);
  private readonly fostexTrackRecFeed = new Float64Array(4);
  private readonly fostexTrackRecActive: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly fostexMonmixTarget = new Float64Array(4);
  private readonly fostexMonmixSmoothed = new Float64Array(4);
  private readonly fostexMonmixCachedGain = new Float64Array(4);
  private readonly inputMeterSampleBuf: Float64Array;
  private readonly inputMeterClipBuf: boolean[];
  private readonly recordMeterSampleBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly recordMeterClipBuf: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly adcConsecutiveRailSamples: Int32Array;
  private readonly inputMeters: ChannelMeterAccumulator[];
  private readonly recordMeters: [
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
  ];
  private readonly tapePlaybackMeters: [
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
  ];
  private readonly busMeterAccumulators: [
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
  ];
  private readonly masterMeterL: ChannelMeterAccumulator;
  private readonly masterMeterR: ChannelMeterAccumulator;
  private readonly masterPreFaderMeterL: ChannelMeterAccumulator;
  private readonly masterPreFaderMeterR: ChannelMeterAccumulator;
  private readonly masterSpectrumAnalyzer: PostMasterSpectrumAnalyzer;
  private readonly masterInsertScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly mainPdcScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly lastRecordSampleIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastRecordSampleVal: [number, number, number, number] = [0, 0, 0, 0];
  private loopCrossfadeTotalSamples = 128;
  private loopCrossfadeRemaining = 0;
  private loopCrossfadeOutExactSample = 0;
  private readonly stepSnapScratch: TransportSnapshot = {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
  private readonly defectScratch: DefectEvaluation = {
    amplitudeGain: 1,
    spacingLossSeverity: 0,
    azimuthLossDb: 0,
    transientThump: 0,
  };
  private readonly crosstalkLin: number;
  private readonly chMonEnabled: boolean[];
  private readonly chMonSource: ChannelMonitorSource[];
  private readonly chMonTargetLevel: Float64Array;
  private readonly chMonSmoothedLevel: Float64Array;
  private readonly chMonCachedGain: Float64Array;
  private anyChannelMonitorActive = false;
  private readonly channelMuteFlag: boolean[];
  private readonly channelSoloFlag: boolean[];
  private readonly channelActiveGainTarget: Float64Array;
  private readonly channelActiveGainSmoothed: Float64Array;
  private hasCachedTelemetry = false;
  private activeTelemetryCacheSlot = 0;
  private readonly telemetryCacheSlots: [KernelTelemetrySnapshot, KernelTelemetrySnapshot];
  private inspectedReelTapeSlotId: string | null = null;
  private readonly reelTapeMeterScratch: StageMeterTelemetry = createIdleStageMeterTelemetry();
  private performanceProfile: PerformanceProfileId = DEFAULT_PERFORMANCE_PROFILE;
  private useCubicTapeInterp = false;
  private readonly headCoupler: PhysicalTapeHeadCoupler;
  private primaryWriteProtected = false;
  private readonly automationEvaluator = new AutomationCurveEvaluator();

  constructor(
    sampleRate: number,
    tape: SparseTapeMedium,
    transport: TransportEngine,
    hardwareConfig: PortastudioHardwareConfig = TASCAM_244_HARDWARE_CONFIG,
    secondaryTape: SparseTapeMedium | null = null
  ) {
    this.sampleRate = sampleRate;
    this.hardwareConfig = hardwareConfig;
    this.channelCount = Math.max(2, Math.min(6, hardwareConfig.controls.channelCount));
    this.tape = tape;
    this.secondaryTape = secondaryTape;
    this.transport = transport;
    this.recordingMode = hardwareConfig.recording.defaultMode;
    this.isFostex250 = Boolean(hardwareConfig.controls.hasChannelBus12Off34Switch);
    this.dbxEnabled =
      hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      hardwareConfig.noiseReduction.enabledByDefault;
    const crosstalkDb = Math.abs(hardwareConfig.heads.crosstalkFloorDb.value);
    this.crosstalkLin =
      crosstalkDb !== 70
        ? Math.pow(10, -crosstalkDb / 20)
        : HEAD_CALIBRATION.adjacentCrosstalkLinear.value;
    this.routingEngine = new UniversalRoutingEngine(sampleRate, hardwareConfig.capabilities);
    this.headCoupler = new PhysicalTapeHeadCoupler(sampleRate);
    this.setPerformanceProfile(DEFAULT_PERFORMANCE_PROFILE);

    if (hardwareConfig.identity.machineId === 'yamaha-mt44') {
      this.yamahaMt44System = new YamahaMt44System({
        sampleRate,
        tapeMedium: tape,
      });
      this.yamahaMt44System.setHeadCoupler(this.headCoupler);
      this.yamahaMt44System.setAutomationEvaluator(this.automationEvaluator);
      this.yamahaPb44AccessoryBridge = {
        hasExternalRecordingInsert: (trackIndex: number) =>
          this.routingEngine.shouldPrintChannelInsertsToRecord() &&
          this.routingEngine.hasActiveInsertionAt(`ch-${trackIndex + 1}:pre-record-bus`),
        processRecordingAccessory: (trackIndex: number, sample: number) =>
          this.routingEngine.shouldPrintChannelInsertsToRecord()
            ? this.routingEngine.processChannelPoint(trackIndex, 6, sample)
            : sample,
        hasExternalReplayInsert: (trackIndex: number) =>
          this.routingEngine.hasActiveInsertionAt(`tape-${trackIndex + 1}:tape-playback`),
        processReplayAccessory: (trackIndex: number, sample: number) =>
          this.routingEngine.processTapePlaybackInsert(trackIndex, sample),
      };
      this.yamahaCreativeDspHooks = {
        beginSampleFrame: () => this.routingEngine.beginSampleFrame(),
        applyDynamicAutomation: (evaluator) =>
          this.applyDynamicAutomationToRoutingAndMaster(evaluator, true),
        processChannelPrePreamp: (chIdx: number, sample: number) =>
          this.routingEngine.processChannelPoint(chIdx, 0, sample),
        processChannelPostPreamp: (chIdx: number, sample: number) =>
          this.routingEngine.processChannelPoint(chIdx, 1, sample),
        processChannelPreEq: (chIdx: number, sample: number) =>
          this.routingEngine.processChannelPoint(chIdx, 2, sample),
        processChannelPostEq: (chIdx: number, sample: number) =>
          this.routingEngine.processChannelPoint(chIdx, 3, sample),
        getChannelPostFx1Tap: (chIdx: number) =>
          this.routingEngine.getChannelPostFx1Tap(chIdx),
        processChannelPreFader: (chIdx: number, sample: number) =>
          this.routingEngine.processChannelPoint(chIdx, 4, sample),
        processChannelPostFader: (chIdx: number, sample: number) =>
          this.routingEngine.processChannelPoint(chIdx, 5, sample),
        shouldPrintChannelInsertsToRecord: () =>
          this.routingEngine.shouldPrintChannelInsertsToRecord(),
        hasChannelPreEqInserts: (chNum: number) =>
          this.routingEngine.hasChannelPreEqInserts(chNum),
        processMachineBusInsert: (isRight: boolean, sample: number) => {
          const postMain = this.routingEngine.processMachineBusInsert(isRight, sample);
          const legacyId = isRight
            ? 'machine-bus-2:pre-record-bus'
            : 'machine-bus-1:pre-record-bus';
          return this.routingEngine.hasActiveInsertionAt(legacyId)
            ? this.routingEngine.processMonoInsertionPoint(legacyId, postMain)
            : postMain;
        },
        processMachineAuxInsert: (inL: number, inR: number, out) =>
          this.routingEngine.processMachineAuxInsert(inL, inR, out),
        emitSourceSignal: (
          sourceIndex: number,
          sampleL: number,
          sampleR: number,
          format: 'mono' | 'stereo'
        ) => {
          this.routingEngine.emitIndexedSourceSignal(sourceIndex, sampleL, sampleR, format);
        },
        isTrackFedByRecordBus: (trackNumber: number) =>
          this.routingEngine.isTrackFedByRecordBus(trackNumber),
        getTrackRecordBusContribution: (trackNumber: number) =>
          this.routingEngine.getTrackRecordBusContribution(trackNumber),
        emitChannelSends: (
          chIdx: number,
          postFaderPostInsert: number,
          preFaderPostInsert: number,
          preFaderPreInsert: number,
          postFaderPreInsert: number,
          postFx1PreFader: number,
          postFx1PostFader: number
        ) => {
          this.routingEngine.emitIndexedSourceSignal(
            SOURCE_IDX_CH_BASE + chIdx,
            postFaderPostInsert,
            postFaderPostInsert,
            'mono',
            preFaderPostInsert,
            preFaderPreInsert,
            postFaderPreInsert,
            postFx1PreFader,
            postFx1PostFader
          );
        },
        processMasterBusAndReturns: (eqL, eqR, masterGain, out) => {
          const univBusOut = this.routingEngine.processUniversalBusesAndReturnsSample();
          this.routingEngine.compensateMainBusPair(eqL, eqR, this.mainPdcScratch);
          const printReturns = this.routingEngine.shouldPrintReturnsToMixdown();
          const extraL =
            univBusOut.subgroupMasterL + (printReturns ? univBusOut.auxReturnL : 0);
          const extraR =
            univBusOut.subgroupMasterR + (printReturns ? univBusOut.auxReturnR : 0);
          out.preMasterL = eqL + extraL;
          out.preMasterR = eqR + extraR;
          const fadedL = (this.mainPdcScratch.left + extraL) * masterGain;
          const fadedR = (this.mainPdcScratch.right + extraR) * masterGain;
          this.routingEngine.processMasterChainSample(
            fadedL,
            fadedR,
            this.masterInsertScratch
          );
          out.stereoL = this.masterInsertScratch.left;
          out.stereoR = this.masterInsertScratch.right;
        },
      };
    } else if (hardwareConfig.identity.machineId === 'clarion-5500') {
      this.clarion5500System = new Clarion5500System({
        sampleRate,
        tapeMedium: tape,
        transport,
        secondaryTapeMedium: secondaryTape,
      });
      this.clarion5500System.setHeadCoupler(this.headCoupler);
      this.clarion5500System.setAutomationEvaluator(this.automationEvaluator);
      this.clarionCreativeDspHooks = {
        beginSampleFrame: () => this.routingEngine.beginSampleFrame(),
        applyDynamicAutomation: (evaluator) =>
          this.applyDynamicAutomationToRoutingAndMaster(evaluator, true),
        processChannelPostPreamp: (chIdx: number, sample: number) =>
          this.routingEngine.processChannelPoint(chIdx, 1, sample),
        processChannelPostEq: (chIdx: number, sample: number) =>
          this.routingEngine.processChannelPoint(chIdx, 3, sample),
        getChannelPostFx1Tap: (chIdx: number) =>
          this.routingEngine.getChannelPostFx1Tap(chIdx),
        emitChannelSends: (
          chIdx: number,
          postFaderPostInsert: number,
          preFaderPostInsert: number,
          preFaderPreInsert: number,
          postFaderPreInsert: number,
          postFx1PreFader: number,
          postFx1PostFader: number
        ) => {
          this.routingEngine.emitIndexedSourceSignal(
            SOURCE_IDX_CH_BASE + chIdx,
            postFaderPostInsert,
            postFaderPostInsert,
            'mono',
            preFaderPostInsert,
            preFaderPreInsert,
            postFaderPreInsert,
            postFx1PreFader,
            postFx1PostFader
          );
        },
        processUniversalReturnsAndMaster: (
          stereoInL,
          stereoInR,
          out,
          preMasterInL = stereoInL,
          preMasterInR = stereoInR,
          preMasterOut
        ) => {
          const univBusOut = this.routingEngine.processUniversalBusesAndReturnsSample();
          this.routingEngine.compensateMainBusPair(stereoInL, stereoInR, this.mainPdcScratch);
          const printReturns = this.routingEngine.shouldPrintReturnsToMixdown();
          const extraL =
            univBusOut.subgroupMasterL + (printReturns ? univBusOut.auxReturnL : 0);
          const extraR =
            univBusOut.subgroupMasterR + (printReturns ? univBusOut.auxReturnR : 0);
          if (preMasterOut) {
            preMasterOut.left = preMasterInL + extraL;
            preMasterOut.right = preMasterInR + extraR;
          }
          const preMasterL = this.mainPdcScratch.left + extraL;
          const preMasterR = this.mainPdcScratch.right + extraR;
          this.routingEngine.processMasterChainSample(
            preMasterL,
            preMasterR,
            this.masterInsertScratch
          );
          out.left = this.masterInsertScratch.left;
          out.right = this.masterInsertScratch.right;
        },
      };
    } else if (hardwareConfig.identity.machineId === 'fostex-x15') {
      this.fostexX15System = new FostexX15System({
        sampleRate,
        tapeMedium: tape,
        transport,
      });
      this.fostexX15System.setHeadCoupler(this.headCoupler);
      this.fostexX15System.setAutomationEvaluator(this.automationEvaluator);
    }

    const isShelvingEq = hardwareConfig.equalizer.topology === 'two-band-shelving';
    const isBassTrebleEq = hardwareConfig.equalizer.topology === 'two-band-bass-treble';
    const isFostexEq = hardwareConfig.equalizer.topology === 'two-band-shelf-peak';
    const defaultLowHz =
      isShelvingEq || isBassTrebleEq
        ? hardwareConfig.equalizer.lowShelfCornerHz?.value ?? 100
        : isFostexEq
        ? hardwareConfig.equalizer.lowShelfCornerHz?.value ?? 300
        : 250;
    const defaultHighHz =
      isShelvingEq || isBassTrebleEq
        ? hardwareConfig.equalizer.highShelfCornerHz?.value ?? 10000
        : isFostexEq
        ? hardwareConfig.equalizer.highPeakCenterHz?.value ?? 4000
        : 3000;

    const hostMachineId = hardwareConfig.identity.machineId;
    const channelHardware = {
      machineId: hostMachineId,
      preamp: hardwareConfig.preamp,
      equalizer: hardwareConfig.equalizer,
      auxFormat: hardwareConfig.busesAndInserts.auxFormat,
    };

    this.channelStates = [];
    this.channels = [];
    this.inputMeters = [];
    this.inputMeterClipBuf = [];
    this.chMonEnabled = [];
    this.chMonSource = [];
    this.channelMuteFlag = [];
    this.channelSoloFlag = [];
    this.chPgmAssignMask = new Uint8Array(this.channelCount);
    this.inputMeterSampleBuf = new Float64Array(this.channelCount);
    this.adcConsecutiveRailSamples = new Int32Array(this.channelCount);
    this.chMonTargetLevel = new Float64Array(this.channelCount);
    this.chMonSmoothedLevel = new Float64Array(this.channelCount);
    this.chMonCachedGain = new Float64Array(this.channelCount);
    this.channelActiveGainTarget = new Float64Array(this.channelCount);
    this.channelActiveGainSmoothed = new Float64Array(this.channelCount);

    for (let c = 0; c < this.channelCount; c++) {
      const chState = makeDefaultChannelState(
        (c + 1) as 1 | 2 | 3 | 4 | 5 | 6,
        defaultLowHz,
        defaultHighHz,
        hostMachineId,
        hardwareConfig.controls.trackCount
      );
      this.channelStates.push(chState);
      this.channels.push(new MixerChannel(sampleRate, chState, channelHardware));
      this.inputMeters.push(new ChannelMeterAccumulator(sampleRate));
      this.inputMeterClipBuf.push(false);
      this.chMonEnabled.push(false);
      this.chMonSource.push('channel');
      this.channelMuteFlag.push(false);
      this.channelSoloFlag.push(false);
      this.channelActiveGainTarget[c] = 1;
      this.channelActiveGainSmoothed[c] = 1;
    }

    this.telemetryCacheSlots = [
      createIdleTelemetrySnapshot(this.channelCount),
      createIdleTelemetrySnapshot(this.channelCount),
    ];

    this.buses = new StereoBusPair(hardwareConfig.preamp);
    this.aux = new AuxSystem();
    this.aux2 = new AuxSystem();
    this.tapeCue = new TapeCueMixer();
    this.master = new MasterSection();
    this.monitoring = new MonitoringEngine();

    this.dbxEncoders = [
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
    ];
    this.dbxDecoders = [
      new DbxTypeIIDecoder(sampleRate),
      new DbxTypeIIDecoder(sampleRate),
      new DbxTypeIIDecoder(sampleRate),
      new DbxTypeIIDecoder(sampleRate),
    ];
    this.dolbyEncoders = [new DolbyBEncoder(sampleRate), new DolbyBEncoder(sampleRate)];
    this.dolbyDecoders = [
      new DolbyBDecoder(sampleRate),
      new DolbyBDecoder(sampleRate),
      new DolbyBDecoder(sampleRate),
      new DolbyBDecoder(sampleRate),
    ];
    this.dolbyCEncoders = [
      new DolbyCEncoder(sampleRate),
      new DolbyCEncoder(sampleRate),
      new DolbyCEncoder(sampleRate),
      new DolbyCEncoder(sampleRate),
    ];
    this.dolbyCDecoders = [
      new DolbyCDecoder(sampleRate),
      new DolbyCDecoder(sampleRate),
      new DolbyCDecoder(sampleRate),
      new DolbyCDecoder(sampleRate),
    ];
    this.tapeStages = [
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage, 0),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage, 1),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage, 2),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage, 3),
    ];
    this.previewDbxEncoders = [
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
    ];
    this.previewDolbyEncoders = [new DolbyBEncoder(sampleRate), new DolbyBEncoder(sampleRate)];
    this.previewDolbyCEncoders = [
      new DolbyCEncoder(sampleRate),
      new DolbyCEncoder(sampleRate),
      new DolbyCEncoder(sampleRate),
      new DolbyCEncoder(sampleRate),
    ];
    this.previewTapeStages = [
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage, 0),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage, 1),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage, 2),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage, 3),
    ];
    const headParams = {
      nominalSpeedMetersPerSec: hardwareConfig.transport.nominalSpeedCmPerSec.value / 100,
      effectiveGapMeters:
        hardwareConfig.heads.effectiveGapMeters.value ??
        hardwareConfig.heads.prototypeGapMeters?.value,
      headBumpFreqHz: hardwareConfig.heads.headBumpFreqHz?.value,
      headBumpGainDb: hardwareConfig.heads.headBumpGainDb?.value,
      nominalAzimuthLossDb: hardwareConfig.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: hardwareConfig.heads.azimuthSensitivityScale?.value,
    };
    this.headStages = [
      new PermalloyHeadStage(sampleRate, headParams),
      new PermalloyHeadStage(sampleRate, headParams),
      new PermalloyHeadStage(sampleRate, headParams),
      new PermalloyHeadStage(sampleRate, headParams),
    ];

    this.recordMeters = [
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
    ];
    this.tapePlaybackMeters = [
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
    ];
    this.busMeterAccumulators = [
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
    ];
    this.fostexMonmixTarget.fill(0.7);
    this.fostexMonmixSmoothed.fill(0.7);
    this.fostexMonmixCachedGain.fill(1);
    this.masterMeterL = new ChannelMeterAccumulator(sampleRate);
    this.masterMeterR = new ChannelMeterAccumulator(sampleRate);
    this.masterPreFaderMeterL = new ChannelMeterAccumulator(sampleRate);
    this.masterPreFaderMeterR = new ChannelMeterAccumulator(sampleRate);
    this.masterSpectrumAnalyzer = new PostMasterSpectrumAnalyzer(sampleRate);

    this.refreshArmedLookup();
  }

  public setUniversalRoutingConfig(config: UniversalRoutingGraphConfig, immediate = false): void {
    this.routingEngine.applyConfig(config, immediate);
  }

  public getUniversalRoutingConfig(): UniversalRoutingGraphConfig {
    return this.routingEngine.getConfig();
  }

  public setInspectedReelTapeSlot(slotId: string | null): void {
    this.inspectedReelTapeSlotId = slotId;
  }

  public setPrimaryWriteProtected(protectedFlag: boolean): void {
    this.primaryWriteProtected = Boolean(protectedFlag);
    this.yamahaMt44System?.setPrimaryWriteProtected(this.primaryWriteProtected);
    this.clarion5500System?.setPrimaryWriteProtected(this.primaryWriteProtected);
    this.fostexX15System?.setPrimaryWriteProtected(this.primaryWriteProtected);
    if (this.primaryWriteProtected) {
      const st = this.transport.getState();
      if (st === 'RECORD') {
        this.transport.punchOutToPlay();
      } else if (st === 'RECORD_READY' || st === 'RECORD_PAUSE') {
        this.transport.pressStop();
      }
    }
  }

  public isPrimaryWriteProtected(): boolean {
    return this.primaryWriteProtected;
  }

  public configureHeadCoupling(params: {
    cassette: CassetteState;
    activeMachineSpeedMps?: number;
    experimentalLab?: Partial<ExperimentalLabConfig> | null;
  }): void {
    this.headCoupler.configure({
      cassette: params.cassette,
      hardwareConfig: this.hardwareConfig,
      activeMachineSpeedMps: params.activeMachineSpeedMps,
      experimentalLab: params.experimentalLab,
    });
  }

  public setAutomationState(state?: CaseAutomationState | null): void {
    this.automationEvaluator.loadState(state);
  }

  public setOfflineTapeReadMuted(muted: boolean): void {
    this.offlineTapeReadMuted = muted;
    if (!muted) {
      this.offlineTapeReadGain = 1.0;
    }
  }

  private applyDynamicAutomationToRoutingAndMaster(
    evaluator: AutomationCurveEvaluator,
    includeChannelFxSends: boolean
  ): void {
    const dynCount = evaluator.dynamicLaneCount;
    if (dynCount <= 0) return;
    const dKinds = evaluator.dynamicKinds;
    const dActive = evaluator.dynamicActiveMask;
    const dVals = evaluator.dynamicValues;
    const dArg0 = evaluator.dynamicArg0;
    const dArg1 = evaluator.dynamicArg1;
    const dStr0 = evaluator.dynamicStr0;
    const dStr1 = evaluator.dynamicStr1;

    for (let d = 0; d < dynCount; d++) {
      if (!dActive[d]) continue;
      const kind = dKinds[d];
      const v = dVals[d];
      if (kind === 1 && includeChannelFxSends) {
        const paramCode = dArg1[d];
        if (paramCode === 23 || paramCode === 24) {
          this.routingEngine.applyAutomatedChannelFxSend(
            dArg0[d] + 1,
            paramCode === 23 ? 1 : 2,
            v
          );
        }
      } else if (kind === 3 && dStr0[d]) {
        this.routingEngine.applyAutomatedReturnScalar(dStr0[d], dArg0[d], v);
      } else if (kind === 4) {
        const code = dArg0[d];
        if (code === 13) {
          this.routingEngine.applyAutomatedMasterInsertChainBypass(v >= 0.5);
        } else if (code === 14 && dStr0[d]) {
          this.routingEngine.applyAutomatedReturnScalar(dStr0[d], 4, v);
        }
      } else if (kind === 5 && dStr0[d]) {
        this.routingEngine.applyAutomatedBusScalar(dStr0[d], dArg0[d], v);
      } else if (kind === 6 && dStr0[d]) {
        this.routingEngine.applyAutomatedSlotBypass(dStr0[d], v >= 0.5);
      } else if (kind === 7 && dStr0[d] && dStr1[d]) {
        this.routingEngine.applyAutomatedSlotParam(dStr0[d], dStr1[d], v);
      }
    }
  }

  public getHeadCouplerSnapshot(): PhysicalHeadCouplerSnapshot {
    return this.headCoupler.getSnapshot();
  }

  public getHeadCoupler(): PhysicalTapeHeadCoupler {
    return this.headCoupler;
  }

  public getYamahaMt44System(): YamahaMt44System | null {
    return this.yamahaMt44System;
  }

  public applyYamahaMt44Extension(ext: YamahaMt44SystemSessionExtension): void {
    if (!this.yamahaMt44System) return;
    this.yamahaMt44System.applyLiveSessionExtension(ext);
    this.hasCachedTelemetry = false;
  }

  public getSecondaryTape(): SparseTapeMedium | null {
    return this.secondaryTape;
  }

  public getClarion5500System(): Clarion5500System | null {
    return this.clarion5500System;
  }

  public isClarionSpeakerMonitorActive(): boolean {
    return Boolean(this.clarion5500System?.isSpeakerMonitorEnabled());
  }

  public getClarionStereoDeckTransportSnapshot(): TransportSnapshot | null {
    if (!this.clarion5500System) return null;
    return this.clarion5500System.getStereoDeckTransportSnapshot(this.clarionStereoDeckSnapScratch);
  }

  public dispatchClarionStereoDeckCommand(
    command: ClarionStereoDeckCommand,
    value?: number
  ): void {
    if (!this.clarion5500System) return;
    this.clarion5500System.dispatchStereoDeckCommand(command, value);
    this.hasCachedTelemetry = false;
  }

  public applyClarion5500Extension(
    ext: Clarion5500SystemSessionExtension,
    restoreDeckTransport = false
  ): void {
    if (!this.clarion5500System) return;
    this.clarion5500System.applyLiveSessionExtension(ext, restoreDeckTransport);
    this.hasCachedTelemetry = false;
  }

  public getFostexX15System(): FostexX15System | null {
    return this.fostexX15System;
  }

  public applyFostexX15Extension(
    ext: FostexX15SystemSessionExtension,
    immediate = false
  ): void {
    if (!this.fostexX15System) return;
    this.fostexX15System.applySessionExtension(ext, immediate);
    this.monitoring.setPhonesLevel(ext.phonesLevel, immediate);
    for (let idx = 0; idx < 2 && idx < this.channelCount; idx++) {
      const ch = ext.channels[idx];
      const nextState: ChannelMixerState = {
        ...this.channelStates[idx],
        id: (idx + 1) as 1 | 2,
        preampModelId: ch.preampModelId ?? 'fostex-x15',
        eqModelId: ch.eqModelId ?? 'fostex-x15',
        inputSelect: ch.inputSelect === 'remix' ? 'tape' : 'mic-line',
        trimDb: ch.inputSelect === 'line' ? 0 : ch.trimDb,
        eqLowMidFreqHz: ch.eqLowMidFreqHz ?? 100,
        eqLowMidGainDb: ch.bassDb,
        eqMidHighFreqHz: ch.eqMidHighFreqHz ?? 10000,
        eqMidHighGainDb: ch.trebleDb,
        fader: ch.fader,
        pan: idx === 0 ? -1 : 1,
        busLAssign: idx === 0 && (ch.recAssign === 1 || ch.recAssign === 3) ? ch.recAssign : 'off',
        busRAssign: idx === 1 && (ch.recAssign === 2 || ch.recAssign === 4) ? ch.recAssign : 'off',
        recArmed: ch.recAssign !== 'safe',
      };
      this.channelStates[idx] = nextState;
      this.channels[idx].applyState(nextState, immediate);
    }
    this.refreshArmedLookup();
    this.hasCachedTelemetry = false;
  }

  public setChannelState(index: number, next: ChannelMixerState, immediate = false): void {
    if (index < 0 || index >= this.channelCount) return;
    this.channelStates[index] = { ...next };
    this.channels[index].applyState(next, immediate);
    if (this.fostexX15System && index < 2) {
      this.fostexX15System.applyChannelMixerStates(this.channelStates, immediate);
    }
    if (index < 4) {
      this.tapeCue.setTrackCue(index, next.tapeCueGain, next.tapeCuePan, immediate);
    }

    if (this.isFostex250 && index < 4) {
      const grp = getFostexChannelBusGroup(next);
      this.fostexBusGroup[index] = grp === '1-2' ? 1 : grp === '3-4' ? 2 : 0;
      const mmLvl =
        typeof next.monmixLevel === 'number' && Number.isFinite(next.monmixLevel)
          ? Math.max(0, Math.min(1, next.monmixLevel))
          : 0.7;
      this.fostexMonmixTarget[index] = mmLvl;
      if (immediate) {
        this.fostexMonmixSmoothed[index] = mmLvl;
        this.fostexMonmixCachedGain[index] =
          mmLvl <= 0.005 ? 0 : Math.pow(mmLvl / 0.7, 1.5);
      }
      this.chPgmAssignMask[index] = grp === '1-2' ? 3 : grp === '3-4' ? 12 : 0;
    } else {
      let pgmMask = 0;
      if (Array.isArray(next.pgmAssign) && next.pgmAssign.length >= 4) {
        if (next.pgmAssign[0]) pgmMask |= 1;
        if (next.pgmAssign[1]) pgmMask |= 2;
        if (next.pgmAssign[2]) pgmMask |= 4;
        if (next.pgmAssign[3]) pgmMask |= 8;
      } else {
        if (next.busLAssign === 1) pgmMask |= 1;
        if (next.busRAssign === 2) pgmMask |= 2;
        if (next.busLAssign === 3) pgmMask |= 4;
        if (next.busRAssign === 4) pgmMask |= 8;
      }
      this.chPgmAssignMask[index] = pgmMask;
    }

    const monEnabled = Boolean(next.monitorEnabled);
    const monSource: ChannelMonitorSource =
      next.monitorSource === 'input' ? 'input' : 'channel';
    const monLevel =
      typeof next.monitorLevel === 'number' && Number.isFinite(next.monitorLevel)
        ? Math.max(0, Math.min(1, next.monitorLevel))
        : 0;
    this.chMonEnabled[index] = monEnabled;
    this.chMonSource[index] = monSource;
    this.chMonTargetLevel[index] = monEnabled ? monLevel : 0;
    if (immediate) {
      this.chMonSmoothedLevel[index] = this.chMonTargetLevel[index];
      this.chMonCachedGain[index] =
        this.chMonSmoothedLevel[index] <= 0.005
          ? 0
          : Math.pow(this.chMonSmoothedLevel[index] / 0.7, 1.5);
    }
    let anyMon = false;
    for (let c = 0; c < this.channelCount; c++) {
      if (this.chMonEnabled[c] || this.chMonSmoothedLevel[c] > 0) {
        anyMon = true;
        break;
      }
    }
    this.anyChannelMonitorActive = anyMon;

    this.channelMuteFlag[index] = Boolean(next.mute);
    this.channelSoloFlag[index] = Boolean(next.solo);
    this.refreshChannelMuteTargets(immediate);

    this.refreshArmedLookup();
  }

  private refreshChannelMuteTargets(immediate = false): void {
    let anySolo = false;
    for (let c = 0; c < this.channelCount; c++) {
      if (this.channelSoloFlag[c]) {
        anySolo = true;
        break;
      }
    }
    for (let ch = 0; ch < this.channelCount; ch++) {
      const effectivelyMuted =
        this.channelMuteFlag[ch] || (anySolo && !this.channelSoloFlag[ch]);
      const target = effectivelyMuted ? 0 : 1;
      this.channelActiveGainTarget[ch] = target;
      if (immediate) {
        this.channelActiveGainSmoothed[ch] = target;
      }
    }
  }

  public setChannelAccessInsert(index: number, insert: AccessInsertType | UniversalProcessorType): void {
    if (index < 0 || index >= this.channelCount) return;
    if (insert === 'bypass' || insert === 'hpf-80hz' || insert === 'soft-limiter' || insert === 'warm-tilt') {
      this.channels[index].setAccessInsert(insert as AccessInsertType);
    }
    this.routingEngine.setChannelAccessInsertProcessor(index + 1, insert);
  }

  public setRecordingMode(mode: RecordingMode): void {
    if (!this.hardwareConfig.recording.supportedModes.includes(mode)) {
      this.recordingMode = this.hardwareConfig.recording.defaultMode;
    } else {
      this.recordingMode = mode;
    }
    this.refreshArmedLookup();
  }

  public getRecordingMode(): RecordingMode {
    return this.recordingMode;
  }

  public setAvailablePhysicalInputs(count: number): void {
    this.availablePhysicalInputs = Math.max(0, Math.floor(count));
    this.refreshArmedLookup();
  }

  public setDbxEnabled(enabled: boolean): void {
    if (this.hardwareConfig.noiseReduction.system !== 'dbx-type-ii') {
      this.dbxEnabled = false;
      return;
    }
    this.dbxEnabled = enabled;
  }

  public setDbxTrackSwitches(
    tracks12Enabled: boolean,
    tracks34Enabled: boolean,
    track4SyncBypass: boolean
  ): void {
    this.dbxTracks12Enabled = Boolean(tracks12Enabled);
    this.dbxTracks34Enabled = Boolean(tracks34Enabled);
    this.dbxTrack4SyncBypass = Boolean(track4SyncBypass);
  }

  public setDolbyCServiceBypass(bypass: boolean): void {
    this.dolbyCServiceBypass = Boolean(bypass);
  }

  public isDolbyCEnabled(): boolean {
    return (
      this.hardwareConfig.noiseReduction.system === 'dolby-c' &&
      !this.dolbyCServiceBypass
    );
  }

  public setFostexTrackRecStates(states: readonly TrackRecordState[]): void {
    for (let i = 0; i < 4; i++) {
      const s = states[i];
      this.fostexTrackRecStates[i] =
        s === 'record' || s === 'record-ready' || s === 'safe' ? s : 'safe';
    }
    this.refreshArmedLookup();
  }

  public setFostexPhonesSource(source: FostexPhonesSource): void {
    this.fostexPhonesSource = source;
  }

  public isFostexPhonesOff(): boolean {
    return this.isFostex250 && this.fostexPhonesSource === 'off';
  }

  public setFostexMeterMode(mode: FostexMeterMode): void {
    this.fostexMeterMode = mode === 'mixer' ? 'mixer' : 'recorder';
  }

  public setFostexAuxInLevels(auxIn1: number, auxIn2: number, immediate = false): void {
    const a1 = Number.isFinite(auxIn1) ? Math.max(0, Math.min(1, auxIn1)) : 0.7;
    const a2 = Number.isFinite(auxIn2) ? Math.max(0, Math.min(1, auxIn2)) : 0.7;
    this.fostexAuxInLevels[0] = a1;
    this.fostexAuxInLevels[1] = a2;
    if (immediate) {
      this.fostexAuxInSmoothed[0] = a1;
      this.fostexAuxInSmoothed[1] = a2;
      this.fostexAuxInCachedGain[0] = a1 <= 0.002 ? 0 : Math.pow(a1 / 0.7, 1.5);
      this.fostexAuxInCachedGain[1] = a2 <= 0.002 ? 0 : Math.pow(a2 / 0.7, 1.5);
    }
  }

  public isDbxEnabled(): boolean {
    return this.dbxEnabled;
  }

  public isDolbyBEnabled(): boolean {
    if (this.clarion5500System) {
      return this.clarion5500System.xd5500.isDolbyBEnabled();
    }
    if (this.fostexX15System) {
      return this.fostexX15System.getSessionExtension().dolbyBEnabled !== false;
    }
    return (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    );
  }

  public getDolbyHardwareTopology(): { encoderCount: number; decoderCount: number } {
    if (this.hardwareConfig.noiseReduction.system === 'dolby-c') {
      return {
        encoderCount: this.dolbyCEncoders.length,
        decoderCount: this.dolbyCDecoders.length,
      };
    }
    return {
      encoderCount: this.dolbyEncoders.length,
      decoderCount: this.dolbyDecoders.length,
    };
  }

  public setMonitoringMode(mode: MonitoringMode): void {
    this.monitoring.setMode(mode);
  }

  public setMasterFader(value: number, immediate = false): void {
    this.master.setMasterFader(value, immediate);
  }

  public setAuxReturnGain(value: number, immediate = false): void {
    this.aux.setAuxReturnGain(value, immediate);
    this.aux2.setAuxReturnGain(value, immediate);
  }

  public setPhonesLevel(value: number, immediate = false): void {
    this.monitoring.setPhonesLevel(value, immediate);
    if (this.yamahaMt44System) {
      this.yamahaMt44System.mm30.setPhonesLevel(value);
      this.yamahaMt44System.mt44.setPhonesLevel(value);
    }
    if (this.fostexX15System) {
      this.fostexX15System.setPhonesLevel(value);
    }
  }

  public setCassetteProfile(
    formulationId: TapeFormulationId,
    machineBias = 0.5,
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = [],
    calibrationTrimDb = 0,
    writeProtected?: boolean
  ): void {
    this.defects = defects;
    if (typeof writeProtected === 'boolean') {
      this.setPrimaryWriteProtected(writeProtected);
    }
    for (let i = 0; i < 4; i++) {
      this.tapeStages[i].configure(
        formulationId,
        machineBias,
        coercivityRetention,
        undefined,
        calibrationTrimDb
      );
      this.previewTapeStages[i].configure(
        formulationId,
        machineBias,
        coercivityRetention,
        undefined,
        calibrationTrimDb
      );
    }
    this.yamahaMt44System?.setCassetteProfile(
      formulationId,
      machineBias,
      coercivityRetention,
      defects,
      calibrationTrimDb
    );
    this.clarion5500System?.setCassetteProfile(
      formulationId,
      machineBias,
      coercivityRetention,
      defects,
      calibrationTrimDb
    );
    this.fostexX15System?.setCassetteProfile(
      formulationId,
      machineBias,
      coercivityRetention,
      defects,
      calibrationTrimDb
    );
  }

  public setSecondaryCassetteProfile(
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = [],
    writeProtected?: boolean,
    calibrationTrimDb = 0
  ): void {
    this.clarion5500System?.setSecondaryCassetteProfile(
      coercivityRetention,
      defects,
      writeProtected,
      calibrationTrimDb
    );
  }

  public setPerformanceProfile(profileId: PerformanceProfileId): void {
    const spec = resolvePerformanceProfile(profileId);
    this.performanceProfile = spec.id;
    this.useCubicTapeInterp =
      spec.tapeInterpolationMode === 'cubic' ||
      (spec.tapeInterpolationMode === 'machine-default' && this.isFostex250);
    this.routingEngine.setOversamplingCeiling(spec.maxOversamplingFactor);
  }

  public getPerformanceProfile(): PerformanceProfileId {
    return this.performanceProfile;
  }

  public isCubicTapeInterpolationActive(): boolean {
    return this.useCubicTapeInterp;
  }

  public resetAllDspStates(): void {
    this.dolbyEncoders[0].reset();
    this.dolbyEncoders[1].reset();
    this.previewDolbyEncoders[0].reset();
    this.previewDolbyEncoders[1].reset();
    for (let i = 0; i < this.channelCount; i++) {
      this.channels[i].reset();
      this.inputMeters[i].reset();
      this.inputMeterSampleBuf[i] = 0;
      this.inputMeterClipBuf[i] = false;
      this.adcConsecutiveRailSamples[i] = 0;
    }
    for (let i = 0; i < 4; i++) {
      this.dbxEncoders[i].reset();
      this.dbxDecoders[i].reset();
      this.dolbyDecoders[i].reset();
      this.dolbyCEncoders[i].reset();
      this.dolbyCDecoders[i].reset();
      this.previewDolbyCEncoders[i].reset();
      this.tapeStages[i].reset();
      this.previewDbxEncoders[i].reset();
      this.previewTapeStages[i].reset();
      this.headStages[i].reset();
      this.recordMeters[i].reset();
      this.tapePlaybackMeters[i].reset();
      this.busMeterAccumulators[i].reset();
      this.recordMeterSampleBuf[i] = 0;
      this.recordMeterClipBuf[i] = false;
      this.lastRecordSampleIdx[i] = -1;
      this.lastRecordSampleVal[i] = 0;
    }
    this.masterMeterL.reset();
    this.masterMeterR.reset();
    this.masterPreFaderMeterL.reset();
    this.masterPreFaderMeterR.reset();
    this.masterSpectrumAnalyzer.reset();
    this.routingEngine.resetAllStates();
    this.headCoupler.resetFilterStates();
    if (this.yamahaMt44System) {
      this.yamahaMt44System.reset();
    }
    if (this.clarion5500System) {
      this.clarion5500System.reset();
    }
    if (this.fostexX15System) {
      this.fostexX15System.reset();
    }
    this.hasCachedTelemetry = false;
  }

  private refreshArmedLookup(): void {
    this.isArmedLookup.fill(false);
    this.armedSourceType.fill('none');
    const resolved = this.hardwareConfig.controls.hasTrackRecStateMachine
      ? resolveFostex250RecordingRouting(
          this.recordingMode,
          this.channelStates,
          this.availablePhysicalInputs,
          this.fostexTrackRecStates
        )
      : this.hardwareConfig.recording.resolveRouting(
          this.recordingMode,
          this.channelStates,
          this.availablePhysicalInputs
        );
    if (!resolved.valid) return;
    for (let i = 0; i < resolved.assignments.length; i++) {
      const a = resolved.assignments[i];
      this.isArmedLookup[a.trackIndex] = true;
      this.armedSourceType[a.trackIndex] = a.sourceType;
    }
  }

  private syncEffectiveRecActive(isFostex: boolean, useDolbyB: boolean): void {
    const maxRecTracks = Math.max(
      0,
      Math.min(4, this.hardwareConfig.recording.maxSimultaneousRecordings[this.recordingMode] ?? 2)
    );
    let activeRecCount = 0;
    let dolbyEnc0InUse = false;
    let dolbyEnc1InUse = false;
    this.dolbyEncoderIndexForTrack[0] = -1;
    this.dolbyEncoderIndexForTrack[1] = -1;
    this.dolbyEncoderIndexForTrack[2] = -1;
    this.dolbyEncoderIndexForTrack[3] = -1;

    for (let ch = 0; ch < 4; ch++) {
      const want = isFostex
        ? this.fostexTrackRecStates[ch] !== 'safe'
        : this.isArmedLookup[ch] || this.routingEngine.isTrackFedByRecordBus(ch + 1);
      if (want && activeRecCount < maxRecTracks) {
        this.effectiveRecActive[ch] = true;
        activeRecCount++;
        if (useDolbyB) {
          const preferBusR =
            this.armedSourceType[ch] === 'bus-r' ||
            (this.armedSourceType[ch] !== 'bus-l' && ch % 2 === 1);
          if (!preferBusR && !dolbyEnc0InUse) {
            this.dolbyEncoderIndexForTrack[ch] = 0;
            dolbyEnc0InUse = true;
          } else if (preferBusR && !dolbyEnc1InUse) {
            this.dolbyEncoderIndexForTrack[ch] = 1;
            dolbyEnc1InUse = true;
          } else if (!dolbyEnc0InUse) {
            this.dolbyEncoderIndexForTrack[ch] = 0;
            dolbyEnc0InUse = true;
          } else if (!dolbyEnc1InUse) {
            this.dolbyEncoderIndexForTrack[ch] = 1;
            dolbyEnc1InUse = true;
          }
        }
      } else {
        this.effectiveRecActive[ch] = false;
      }
    }
  }

  private getPrimaryTrackVuLevel(ch: number): number {
    if (ch >= 4) {
      return isExternalChannelInput(this.channelStates[ch].inputSelect)
        ? this.inputMeters[ch].getVuLevel()
        : 0;
    }
    if (this.isFostex250) {
      if (this.fostexMeterMode === 'mixer') {
        return this.busMeterAccumulators[ch].getVuLevel();
      }
      const trState = this.transport.getState();
      const recState = this.fostexTrackRecStates[ch];
      const isActiveRecMeter =
        (trState === 'PLAY' && recState === 'record') ||
        (recState !== 'safe' &&
          (trState === 'RECORD' ||
            trState === 'STOP' ||
            trState === 'RECORD_READY' ||
            trState === 'RECORD_PAUSE' ||
            this.transport.isHeadingToRecord()));
      if (isActiveRecMeter) {
        return this.recordMeters[ch].getVuLevel();
      }
      return this.tapePlaybackMeters[ch].getVuLevel();
    }
    const trState = this.transport.getState();
    const isRecordingFocus =
      trState === 'RECORD' ||
      trState === 'RECORD_READY' ||
      trState === 'RECORD_PAUSE' ||
      this.transport.isHeadingToRecord();
    if (isRecordingFocus && this.effectiveRecActive[ch]) {
      return this.recordMeters[ch].getVuLevel();
    }
    if (this.fostexX15System) {
      return this.tapePlaybackMeters[ch].getVuLevel();
    }
    if (ch < this.channelStates.length && isExternalChannelInput(this.channelStates[ch].inputSelect)) {
      return this.inputMeters[ch].getVuLevel();
    }
    return this.tapePlaybackMeters[ch].getVuLevel();
  }

  public captureMasterSpectrumWindow(outLinear: Float32Array): 'active' | 'silent' {
    return this.masterSpectrumAnalyzer.captureWindowTo(outLinear);
  }

  private isChannelOverloadLedLit(ch: number): boolean {
    if (this.clarion5500System && ch < 4) {
      return this.clarionChannelOverloads[ch];
    }
    if (this.fostexX15System && ch < 2) {
      return this.fostexX15ChannelOverloads[ch];
    }
    if (this.yamahaMt44System && ch < 4) {
      return this.yamahaMt44System.mm30.isChannelOverloadLit(ch);
    }
    return this.channels[ch]?.preamp.isOverloadLedLit() ?? false;
  }

  public fillTelemetrySnapshot(
    target: KernelTelemetrySnapshot,
    skipSpectrumFft = false
  ): KernelTelemetrySnapshot {
    const invNominal = 1 / NOMINAL_0VU_INTERNAL;
    const telChCount = Math.min(this.channelCount, target.channelMeters.length);
    for (let ch = 0; ch < telChCount; ch++) {
      this.inputMeters[ch].fillSnapshot(target.channelMeters[ch].input);
      if (ch < 4) {
        this.recordMeters[ch].fillSnapshot(target.channelMeters[ch].record);
        this.tapePlaybackMeters[ch].fillSnapshot(target.channelMeters[ch].tapePlayback);
        this.busMeterAccumulators[ch].fillSnapshot(target.busMeters[ch]);
        target.trackLevels[ch] = this.getPrimaryTrackVuLevel(ch);
      }
      target.channelOverloadLeds[ch] = this.isChannelOverloadLedLit(ch);
    }
    if (this.fostexX15System && telChCount < 4) {
      for (let t = telChCount; t < 4; t++) {
        target.trackLevels[t] = this.getPrimaryTrackVuLevel(t);
        this.busMeterAccumulators[t].fillSnapshot(target.busMeters[t]);
      }
    }
    this.masterMeterL.fillSnapshot(target.masterMeters[0]);
    this.masterMeterR.fillSnapshot(target.masterMeters[1]);
    this.masterPreFaderMeterL.fillSnapshot(target.masterPreFaderMeters[0]);
    this.masterPreFaderMeterR.fillSnapshot(target.masterPreFaderMeters[1]);
    target.masterInputLevelL = this.routingEngine.getMasterInputLevelL() * invNominal;
    target.masterInputLevelR = this.routingEngine.getMasterInputLevelR() * invNominal;
    target.masterLevelL = target.masterMeters[0].vu;
    target.masterLevelR = target.masterMeters[1].vu;
    target.busOverloadL = this.buses.isLeftOverloaded();
    target.busOverloadR = this.buses.isRightOverloaded();
    if (!skipSpectrumFft) {
      this.masterSpectrumAnalyzer.fillBands(target.masterSpectrum);
    }
    this.routingEngine.fillPrimaryReelTapeVuTelemetry(
      target.reelTapeMeter,
      this.inspectedReelTapeSlotId
    );
    if (this.clarion5500System) {
      if (!target.clarionTelemetry) {
        target.clarionTelemetry = createIdleClarionTelemetry();
      }
      this.clarion5500System.fillTelemetryData(target.clarionTelemetry);
    } else {
      target.clarionTelemetry = undefined;
    }
    if (this.fostexX15System) {
      if (!target.fostexX15Telemetry) {
        target.fostexX15Telemetry = createIdleFostexX15Telemetry();
      }
      this.fostexX15System.fillTelemetryData(target.fostexX15Telemetry);
    } else {
      target.fostexX15Telemetry = undefined;
    }
    return target;
  }

  private matchesCachedTelemetry(): boolean {
    if (this.masterSpectrumAnalyzer.hasPendingUpdate()) {
      return false;
    }
    const c = this.telemetryCacheSlots[this.activeTelemetryCacheSlot];
    if (this.fostexX15System && !c.fostexX15Telemetry) {
      return false;
    }
    const invNominal = 1 / NOMINAL_0VU_INTERNAL;
    for (let ch = 0; ch < this.channelCount; ch++) {
      if (
        c.channelOverloadLeds[ch] !== this.isChannelOverloadLedLit(ch) ||
        !this.inputMeters[ch].matchesSnapshot(c.channelMeters[ch].input)
      ) {
        return false;
      }
      if (
        ch < 4 &&
        (c.trackLevels[ch] !== this.getPrimaryTrackVuLevel(ch) ||
          !this.busMeterAccumulators[ch].matchesSnapshot(c.busMeters[ch]) ||
          !this.recordMeters[ch].matchesSnapshot(c.channelMeters[ch].record) ||
          !this.tapePlaybackMeters[ch].matchesSnapshot(c.channelMeters[ch].tapePlayback))
      ) {
        return false;
      }
    }
    this.routingEngine.fillPrimaryReelTapeVuTelemetry(
      this.reelTapeMeterScratch,
      this.inspectedReelTapeSlotId
    );
    return (
      this.masterMeterL.matchesSnapshot(c.masterMeters[0]) &&
      this.masterMeterR.matchesSnapshot(c.masterMeters[1]) &&
      this.masterPreFaderMeterL.matchesSnapshot(c.masterPreFaderMeters[0]) &&
      this.masterPreFaderMeterR.matchesSnapshot(c.masterPreFaderMeters[1]) &&
      c.masterInputLevelL === this.routingEngine.getMasterInputLevelL() * invNominal &&
      c.masterInputLevelR === this.routingEngine.getMasterInputLevelR() * invNominal &&
      c.masterLevelL === c.masterMeters[0].vu &&
      c.masterLevelR === c.masterMeters[1].vu &&
      c.busOverloadL === this.buses.isLeftOverloaded() &&
      c.busOverloadR === this.buses.isRightOverloaded() &&
      stageMeterTelemetryEqual(c.reelTapeMeter, this.reelTapeMeterScratch)
    );
  }

  public getTelemetrySnapshot(): KernelTelemetrySnapshot {
    if (this.hasCachedTelemetry && this.matchesCachedTelemetry()) {
      return this.telemetryCacheSlots[this.activeTelemetryCacheSlot];
    }
    const nextIdx = 1 - this.activeTelemetryCacheSlot;
    const next = this.fillTelemetrySnapshot(this.telemetryCacheSlots[nextIdx]);
    this.activeTelemetryCacheSlot = nextIdx;
    this.hasCachedTelemetry = true;
    return next;
  }

  public processBlock(ctx: DspBlockContext): void {
    if (this.yamahaMt44System) {
      this.processYamahaMt44Block(ctx);
      return;
    }
    if (this.clarion5500System) {
      this.processClarion5500Block(ctx);
      return;
    }
    if (this.fostexX15System) {
      this.processFostexX15Block(ctx);
      return;
    }

    const count = Math.min(MAX_SCRATCH_SAMPLES, ctx.blockSize);
    const outL = ctx.outputs[0];
    const outR = ctx.outputs[1];

    const nominalSpeed = this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec;
    const activeSpeedRatio = this.transport.getActiveNominalSpeedMetersPerSec() / nominalSpeed;
    if (Math.abs(activeSpeedRatio - this.lastTapeSpeedRatio) > 1e-4) {
      this.lastTapeSpeedRatio = activeSpeedRatio;
      for (let t = 0; t < 4; t++) {
        this.tapeStages[t].setTapeSpeedRatio(activeSpeedRatio);
        this.previewTapeStages[t].setTapeSpeedRatio(activeSpeedRatio);
      }
    }
    const eraseLeadMeters = this.hardwareConfig.heads.eraseToRecGapMeters.value;
    const useDbx =
      this.dbxEnabled && this.hardwareConfig.noiseReduction.system === 'dbx-type-ii';
    const hasRearDbxSwitches = Boolean(this.hardwareConfig.controls.hasRearDbxSwitches);
    const useDbxTrack0 = useDbx && (!hasRearDbxSwitches || this.dbxTracks12Enabled);
    const useDbxTrack1 = useDbx && (!hasRearDbxSwitches || this.dbxTracks12Enabled);
    const useDbxTrack2 = useDbx && (!hasRearDbxSwitches || this.dbxTracks34Enabled);
    const useDbxTrack3 =
      useDbx && (!hasRearDbxSwitches || (this.dbxTracks34Enabled && !this.dbxTrack4SyncBypass));
    const useDolbyB =
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault;
    const useDolbyC =
      this.hardwareConfig.noiseReduction.system === 'dolby-c' &&
      !this.dolbyCServiceBypass;
    const isFostex = this.isFostex250;
    const hasAux2 = (this.hardwareConfig.controls.auxSendCount ?? 1) >= 2;
    const hasPgm4 = (this.hardwareConfig.controls.trackAssignButtonCount ?? 2) === 4;
    const dtPerSample = 1 / this.sampleRate;

    // External output scale converts internal 0.1 = 0 VU reference up to comfortable Web Audio output
    const internalToAudioScale = 2.5;
    const snap = this.stepSnapScratch;
    this.syncEffectiveRecActive(isFostex, useDolbyB);

    const isRemixMode = this.monitoring.getMode() === 'remix';
    const skipRemixDedup = !isRemixMode || this.routingEngine.hasActiveMasterInserts();

    const useCoupler = this.headCoupler.isActive();
    const effectiveReadSpeed = useCoupler
      ? this.headCoupler.getEffectiveReadSpeedMps()
      : nominalSpeed;
    const nrOverride = useCoupler
      ? this.headCoupler.getLabNrDecodeOverride()
      : 'machine-default';

    for (let i = 0; i < count; i++) {
      // Must reset per-sample: routing accumulators (busAccumL/R, masterExtraL/R, trackBusRecAccum)
      // sum multiple within-sample sources via += and cannot be hoisted to block level without
      // bleeding sample n sums into sample n+1.
      this.routingEngine.beginSampleFrame();

      this.transport.stepMotionSample(dtPerSample, snap);
      const wrapOutMeters = this.transport.consumeLoopWrapOutMeters();
      if (wrapOutMeters !== null) {
        const loopCfg = this.transport.getLoopConfig();
        const spanMeters =
          loopCfg.inMeters !== null && loopCfg.outMeters !== null
            ? Math.max(1e-5, loopCfg.outMeters - loopCfg.inMeters)
            : 1;
        const maxSafeXfade = Math.max(
          8,
          Math.floor(((spanMeters / effectiveReadSpeed) * this.sampleRate) / 3)
        );
        this.loopCrossfadeTotalSamples = Math.min(
          Math.max(32, Math.round(this.sampleRate * 0.0025)),
          maxSafeXfade
        );
        this.loopCrossfadeRemaining = this.loopCrossfadeTotalSamples;
        this.loopCrossfadeOutExactSample = (wrapOutMeters / effectiveReadSpeed) * this.sampleRate;
      }

      const isMovingAudio =
        snap.state === 'PLAY' ||
        snap.state === 'RECORD' ||
        snap.state === 'STARTING' ||
        snap.state === 'SETTLING' ||
        snap.state === 'DECELERATING' ||
        snap.state === 'BRAKING';
      const isRecording = snap.state === 'RECORD';
      let anyTrackRecording = isRecording;
      if (isFostex) {
        anyTrackRecording = false;
        for (let ch = 0; ch < 4; ch++) {
          const st = this.fostexTrackRecStates[ch];
          const active =
            (snap.state === 'RECORD' && st !== 'safe') ||
            (snap.state === 'PLAY' && st === 'record');
          this.fostexTrackRecActive[ch] = active;
          if (active) anyTrackRecording = true;
        }
      }

      const exactSamplePos = (snap.positionMeters / effectiveReadSpeed) * this.sampleRate;
      const idx0 = Math.floor(exactSamplePos);
      const frac = exactSamplePos - idx0;
      const eraseSampleIdx = metersToSampleIndex(
        snap.positionMeters + eraseLeadMeters,
        this.sampleRate,
        nominalSpeed
      );

      // 1. Playback from Magnetic Tape -> Defects -> Crosstalk -> Head -> Tape Stage -> Optional DBX / Dolby B / Dolby C Decoder
      const hasDefects = this.defects.length > 0;
      const useCubicInterp = this.useCubicTapeInterp;
      const headMoving = isMovingAudio && snap.headEngagement > 0.04;
      const xfadeActive = this.loopCrossfadeRemaining > 0 && headMoving && !anyTrackRecording;
      const xfadeElapsed = xfadeActive
        ? this.loopCrossfadeTotalSamples - this.loopCrossfadeRemaining
        : 0;
      const xfadeAlpha = xfadeActive
        ? 0.5 * (1 - Math.cos((Math.PI * (xfadeElapsed + 1)) / this.loopCrossfadeTotalSamples))
        : 1;
      if (this.offlineTapeReadMuted && this.offlineTapeReadGain > 0) {
        this.offlineTapeReadGain = Math.max(0, this.offlineTapeReadGain - 1 / 192);
      }
      const tapeReadEnabled = !this.offlineTapeReadMuted || this.offlineTapeReadGain > 1e-6;
      const tapeReadGain = this.offlineTapeReadMuted ? this.offlineTapeReadGain : 1.0;
      let anyRawTape = false;
      for (let ch = 0; ch < 4; ch++) {
        const trackRecActive = isFostex
          ? this.fostexTrackRecActive[ch]
          : isRecording && this.effectiveRecActive[ch];
        // In 2-head deck, armed recording track cannot reproduce off-tape simultaneously
        if (headMoving && !trackRecActive && tapeReadEnabled) {
          let interp: number;
          if (useCoupler) {
            interp = this.headCoupler.readCoupledTrackSample(
              this.tape,
              ch,
              snap.positionMeters,
              useCubicInterp
            );
          } else {
            const s0 = this.tape.readSample(ch, idx0);
            const s1 = this.tape.readSample(ch, idx0 + 1);
            if (useCubicInterp) {
              const sm1 = this.tape.readSample(ch, Math.max(0, idx0 - 1));
              const s2 = this.tape.readSample(ch, idx0 + 2);
              const t2 = frac * frac;
              const t3 = t2 * frac;
              interp =
                0.5 *
                (2 * s0 +
                  (-sm1 + s1) * frac +
                  (2 * sm1 - 5 * s0 + 4 * s1 - s2) * t2 +
                  (-sm1 + 3 * s0 - 3 * s1 + s2) * t3);
            } else {
              interp = s0 + (s1 - s0) * frac;
            }
          }
          if (xfadeActive) {
            const outExact = this.loopCrossfadeOutExactSample + xfadeElapsed;
            let outTail: number;
            if (useCoupler) {
              const outMeters = (outExact * effectiveReadSpeed) / this.sampleRate;
              outTail = this.headCoupler.readCoupledTrackSample(
                this.tape,
                ch,
                outMeters,
                false
              );
            } else {
              const oIdx = Math.floor(outExact);
              const oFrac = outExact - oIdx;
              const o0 = this.tape.readSample(ch, oIdx);
              const o1 = this.tape.readSample(ch, oIdx + 1);
              outTail = o0 + (o1 - o0) * oFrac;
            }
            interp = outTail * (1 - xfadeAlpha) + interp * xfadeAlpha;
          }
          const couplerSpacingLoss = useCoupler ? this.headCoupler.getSpacingLossSeverity(ch) : 0;
          const couplerAzimuthDb = useCoupler ? this.headCoupler.getAzimuthLossDb(ch) : 0;
          if (hasDefects) {
            const def = evaluateTapeDefectsAtPosition(
              this.defects,
              snap.positionMeters,
              (ch + 1) as 1 | 2 | 3 | 4,
              this.defectScratch
            );
            this.rawTapeBuf[ch] = interp * def.amplitudeGain + def.transientThump;
            this.headStages[ch].updateDynamicHeadGeometry(
              snap.headEngagement,
              snap.linearVelocityMetersPerSec,
              Math.min(1, def.spacingLossSeverity + couplerSpacingLoss),
              false,
              def.azimuthLossDb + couplerAzimuthDb
            );
          } else {
            this.rawTapeBuf[ch] = interp;
            this.headStages[ch].updateDynamicHeadGeometry(
              snap.headEngagement,
              snap.linearVelocityMetersPerSec,
              couplerSpacingLoss,
              false,
              couplerAzimuthDb
            );
          }
          anyRawTape = true;
        } else {
          this.rawTapeBuf[ch] = 0;
        }
      }
      if (this.loopCrossfadeRemaining > 0) {
        this.loopCrossfadeRemaining =
          headMoving && !anyTrackRecording ? this.loopCrossfadeRemaining - 1 : 0;
      }

      if (anyRawTape) {
        applyTrackCrosstalk(
          this.rawTapeBuf[0],
          this.rawTapeBuf[1],
          this.rawTapeBuf[2],
          this.rawTapeBuf[3],
          this.crosstalkBuf,
          this.crosstalkLin
        );
      } else {
        this.crosstalkBuf[0] = 0;
        this.crosstalkBuf[1] = 0;
        this.crosstalkBuf[2] = 0;
        this.crosstalkBuf[3] = 0;
      }

      for (let ch = 0; ch < 4; ch++) {
        const trackRecActive = isFostex
          ? this.fostexTrackRecActive[ch]
          : isRecording && this.effectiveRecActive[ch];
        if (headMoving && !trackRecActive && tapeReadEnabled) {
          const headOut = this.headStages[ch].processPlaybackSample(this.crosstalkBuf[ch]);
          const tapeAmpOut = this.tapeStages[ch].processPlaybackSample(headOut, true);
          const dbxActiveTrack =
            ch === 0
              ? useDbxTrack0
              : ch === 1
              ? useDbxTrack1
              : ch === 2
              ? useDbxTrack2
              : useDbxTrack3;
          let decoded: number;
          if (nrOverride === 'bypass') {
            decoded = tapeAmpOut;
          } else if (nrOverride === 'dbx-type-ii') {
            decoded = this.dbxDecoders[ch].processSample(tapeAmpOut);
          } else if (nrOverride === 'dolby-c') {
            decoded = this.dolbyCDecoders[ch].processSample(tapeAmpOut);
          } else if (nrOverride === 'dolby-b') {
            decoded = this.dolbyDecoders[ch].processSample(tapeAmpOut);
          } else {
            decoded = dbxActiveTrack
              ? this.dbxDecoders[ch].processSample(tapeAmpOut)
              : useDolbyC
              ? this.dolbyCDecoders[ch].processSample(tapeAmpOut)
              : useDolbyB
              ? this.dolbyDecoders[ch].processSample(tapeAmpOut)
              : tapeAmpOut;
          }
          const tapeInserted = this.routingEngine.processTapePlaybackInsert(ch, decoded) * tapeReadGain;
          this.reproTrackBuf[ch] = tapeInserted;
          this.routingEngine.emitIndexedSourceSignal(SOURCE_IDX_TAPE_BASE + ch, tapeInserted, tapeInserted, 'mono');
        } else {
          this.reproTrackBuf[ch] = 0;
        }

        if (ctx.trackOutputs) {
          ctx.trackOutputs[ch][i] = this.reproTrackBuf[ch] * internalToAudioScale;
        }
      }

      // 2. Mixer Channels (inputSelect picks mic-line/line/line-b vs reproduced tape track vs off) + Universal Inserts/Sends
      let busLSum = 0;
      let busRSum = 0;
      let cleanBusLSum = 0;
      let cleanBusRSum = 0;
      let auxLSum = 0;
      let auxRSum = 0;
      let aux2LSum = 0;
      let aux2RSum = 0;
      let chMonL = 0;
      let chMonR = 0;
      let chRemixMonSubL = 0;
      let chRemixMonSubR = 0;
      let directCh0 = 0;
      let directCh1 = 0;
      let directCh2 = 0;
      let directCh3 = 0;
      let cleanDirectCh0 = 0;
      let cleanDirectCh1 = 0;
      let cleanDirectCh2 = 0;
      let cleanDirectCh3 = 0;
      if (isFostex) {
        this.fostexBusRaw.fill(0);
        this.fostexCleanBusRaw.fill(0);
      } else if (hasPgm4) {
        this.pgmRecTrackSum[0] = 0;
        this.pgmRecTrackSum[1] = 0;
        this.pgmRecTrackSum[2] = 0;
        this.pgmRecTrackSum[3] = 0;
        this.pgmCleanRecTrackSum[0] = 0;
        this.pgmCleanRecTrackSum[1] = 0;
        this.pgmCleanRecTrackSum[2] = 0;
        this.pgmCleanRecTrackSum[3] = 0;
      }
      const printChInsertsToRec = this.routingEngine.shouldPrintChannelInsertsToRecord();

      if ((i & 15) === 0 && this.automationEvaluator.hasActiveLanes()) {
        this.automationEvaluator.evaluateAtPosition(snap.positionMeters);
        const mask = this.automationEvaluator.activeMask;
        const vals = this.automationEvaluator.values;
        let muteDirty = false;
        for (let ch = 0; ch < this.channelCount; ch++) {
          const base = ch * 8;
          if (
            mask[base] ||
            mask[base + 1] ||
            mask[base + 3] ||
            mask[base + 4] ||
            mask[base + 5] ||
            mask[base + 6] ||
            mask[base + 7]
          ) {
            this.channels[ch].setAutomationScalars(
              mask[base] ? vals[base] : undefined,
              mask[base + 1] ? vals[base + 1] : undefined,
              mask[base + 3] ? vals[base + 3] : undefined,
              mask[base + 4] ? vals[base + 4] : undefined,
              mask[base + 5] ? vals[base + 5] : undefined,
              mask[base + 6] ? vals[base + 6] : undefined,
              mask[base + 7] ? vals[base + 7] : undefined
            );
          }
          if (mask[base + 2]) {
            const nextMute = vals[base + 2] >= 0.5;
            if (this.channelMuteFlag[ch] !== nextMute) {
              this.channelMuteFlag[ch] = nextMute;
              muteDirty = true;
            }
          }
        }
        if (muteDirty) {
          this.refreshChannelMuteTargets(false);
        }
        if (mask[96]) {
          this.master.setMasterFader(vals[96], false);
        }
        if (mask[97]) {
          this.aux.setAuxReturnGain(vals[97], false);
          this.aux2.setAuxReturnGain(vals[97], false);
        }
        const dynCount = this.automationEvaluator.dynamicLaneCount;
        if (dynCount > 0) {
          const dKinds = this.automationEvaluator.dynamicKinds;
          const dActive = this.automationEvaluator.dynamicActiveMask;
          const dVals = this.automationEvaluator.dynamicValues;
          const dArg0 = this.automationEvaluator.dynamicArg0;
          const dArg1 = this.automationEvaluator.dynamicArg1;
          let dynMuteDirty = false;
          let dynRecRoutingDirty = false;
          for (let d = 0; d < dynCount; d++) {
            if (!dActive[d]) continue;
            const kind = dKinds[d];
            const v = dVals[d];
            if (kind === 1) {
              const ch = dArg0[d];
              const code = dArg1[d];
              if (ch < 0 || ch >= this.channelCount) continue;
              if (code === 1) {
                const nextSolo = v >= 0.5;
                if (this.channelSoloFlag[ch] !== nextSolo) {
                  this.channelSoloFlag[ch] = nextSolo;
                  dynMuteDirty = true;
                }
              } else if (code >= 2 && code <= 10) {
                this.channels[ch].setAutomationExtendedScalar(code, v);
              } else if (code === 11 && ch < 4) {
                if (Math.abs(v - this.channelStates[ch].tapeCueGain) > 1e-5) {
                  this.channelStates[ch].tapeCueGain = v;
                  this.tapeCue.setTrackCue(ch, v, this.channelStates[ch].tapeCuePan, false);
                }
              } else if (code === 12 && ch < 4) {
                if (Math.abs(v - this.channelStates[ch].tapeCuePan) > 1e-5) {
                  this.channelStates[ch].tapeCuePan = v;
                  this.tapeCue.setTrackCue(ch, this.channelStates[ch].tapeCueGain, v, false);
                }
              } else if (code === 13 && isFostex && ch < 4) {
                this.fostexMonmixTarget[ch] = Math.max(0, Math.min(1, v));
              } else if (code === 14) {
                const clampedMon = Math.max(0, Math.min(1, v));
                if (Math.abs(clampedMon - this.chMonTargetLevel[ch]) > 1e-5) {
                  this.chMonTargetLevel[ch] = clampedMon;
                  if (clampedMon > 0.005) {
                    this.chMonEnabled[ch] = true;
                    this.anyChannelMonitorActive = true;
                  }
                }
              } else if (code === 15 && isFostex && ch < 4) {
                const grpCode = v >= 1.5 ? 2 : v >= 0.5 ? 1 : 0;
                if (this.fostexBusGroup[ch] !== grpCode) {
                  this.fostexBusGroup[ch] = grpCode;
                  this.chPgmAssignMask[ch] = grpCode === 1 ? 3 : grpCode === 2 ? 12 : 0;
                  this.channelStates[ch].busAssignGroup =
                    grpCode === 2 ? '3-4' : grpCode === 1 ? '1-2' : 'off';
                  dynRecRoutingDirty = true;
                }
              } else if (code === 16) {
                const nextBusL: 'off' | 1 | 3 = v >= 1.5 ? 3 : v >= 0.5 ? 1 : 'off';
                let m = this.chPgmAssignMask[ch] & ~5;
                if (nextBusL === 3) m |= 4;
                else if (nextBusL === 1) m |= 1;
                this.chPgmAssignMask[ch] = m;
                if (this.channelStates[ch].busLAssign !== nextBusL) {
                  this.channelStates[ch].busLAssign = nextBusL;
                  dynRecRoutingDirty = true;
                }
              } else if (code === 17) {
                const nextBusR: 'off' | 2 | 4 = v >= 1.5 ? 4 : v >= 0.5 ? 2 : 'off';
                let m = this.chPgmAssignMask[ch] & ~10;
                if (nextBusR === 4) m |= 8;
                else if (nextBusR === 2) m |= 2;
                this.chPgmAssignMask[ch] = m;
                if (this.channelStates[ch].busRAssign !== nextBusR) {
                  this.channelStates[ch].busRAssign = nextBusR;
                  dynRecRoutingDirty = true;
                }
              } else if (code >= 18 && code <= 21) {
                const pgmIdx = code - 18;
                const bit = 1 << pgmIdx;
                const active = v >= 0.5;
                if (active) this.chPgmAssignMask[ch] |= bit;
                else this.chPgmAssignMask[ch] &= ~bit;
                const pgmArr = this.channelStates[ch].pgmAssign;
                if (Array.isArray(pgmArr) && pgmArr.length > pgmIdx && pgmArr[pgmIdx] !== active) {
                  pgmArr[pgmIdx] = active;
                  dynRecRoutingDirty = true;
                }
              } else if (code === 23 || code === 24) {
                this.routingEngine.applyAutomatedChannelFxSend(ch + 1, code === 23 ? 1 : 2, v);
              }
            } else if (kind === 4) {
              const code = dArg0[d];
              if (code === 1 && isFostex) {
                this.fostexAuxInLevels[0] = Math.max(0, Math.min(1, v));
              } else if (code === 2 && isFostex) {
                this.fostexAuxInLevels[1] = Math.max(0, Math.min(1, v));
              } else if (code === 12) {
                this.monitoring.setPhonesLevel(v, false);
              }
            }
          }
          if (dynMuteDirty) {
            this.refreshChannelMuteTargets(false);
          }
          if (dynRecRoutingDirty) {
            this.refreshArmedLookup();
            this.syncEffectiveRecActive(isFostex, useDolbyB);
          }
          this.applyDynamicAutomationToRoutingAndMaster(this.automationEvaluator, false);
        }
      }

      for (let ch = 0; ch < this.channelCount; ch++) {
        const mode = this.channelStates[ch].inputSelect;
        const rawAdc = ctx.inputs[ch]?.[i] ?? 0;
        const absAdc = rawAdc < 0 ? -rawAdc : rawAdc;
        if (absAdc >= 0.9995) {
          this.adcConsecutiveRailSamples[ch]++;
        } else {
          this.adcConsecutiveRailSamples[ch] = 0;
        }
        const adcClipped = absAdc >= 1.0001 || this.adcConsecutiveRailSamples[ch] >= 2;
        const extInput = rawAdc * NOMINAL_0VU_INTERNAL;
        const isExt = isExternalChannelInput(mode);
        const rawIn = isExt
          ? extInput
          : mode === 'tape' && ch < 4
          ? this.reproTrackBuf[ch]
          : 0;

        if (isExt) {
          this.routingEngine.emitIndexedSourceSignal(SOURCE_IDX_IN_BASE + ch, rawIn, rawIn, 'mono');
        }

        const chOut = this.channels[ch].processSample(rawIn, this.routingEngine, ch + 1);
        if (isExt) {
          // Etapa A (INPUT LEVEL): post-asignación física + post-preamp/Trim/Line-B, pre-EQ/fader/grabación
          const preampedSample = chOut.preFaderPreInsert;
          this.inputMeterSampleBuf[ch] = preampedSample;
          this.inputMeterClipBuf[ch] =
            adcClipped ||
            this.channels[ch].preamp.isOverloadLedLit() ||
            Math.abs(preampedSample) >= METER_CALIBRATION.digital0DbfsInternal;
        } else if (this.chMonEnabled[ch] && this.chMonSource[ch] === 'input') {
          this.inputMeterSampleBuf[ch] = extInput;
          this.inputMeterClipBuf[ch] = adcClipped;
        } else {
          this.inputMeterSampleBuf[ch] = 0;
          this.inputMeterClipBuf[ch] = false;
        }
        const targetActiveGain = this.channelActiveGainTarget[ch];
        if (this.channelActiveGainSmoothed[ch] !== targetActiveGain) {
          const diff = targetActiveGain - this.channelActiveGainSmoothed[ch];
          if (Math.abs(diff) < 1e-13) {
            this.channelActiveGainSmoothed[ch] = targetActiveGain;
          } else {
            this.channelActiveGainSmoothed[ch] += diff * 0.015;
          }
        }
        const chActiveGain = this.channelActiveGainSmoothed[ch];

        const oddBusSample = chOut.busL * chActiveGain;
        const evenBusSample = chOut.busR * chActiveGain;
        if (isFostex) {
          const grp = this.fostexBusGroup[ch];
          if (grp === 1) {
            this.fostexBusRaw[0] += oddBusSample;
            this.fostexBusRaw[1] += evenBusSample;
            busLSum += oddBusSample;
            busRSum += evenBusSample;
            if (!printChInsertsToRec) {
              const cleanOdd = chOut.cleanBusL * chActiveGain;
              const cleanEven = chOut.cleanBusR * chActiveGain;
              this.fostexCleanBusRaw[0] += cleanOdd;
              this.fostexCleanBusRaw[1] += cleanEven;
              cleanBusLSum += cleanOdd;
              cleanBusRSum += cleanEven;
            }
          } else if (grp === 2) {
            this.fostexBusRaw[2] += oddBusSample;
            this.fostexBusRaw[3] += evenBusSample;
            if (!printChInsertsToRec) {
              const cleanOdd = chOut.cleanBusL * chActiveGain;
              const cleanEven = chOut.cleanBusR * chActiveGain;
              this.fostexCleanBusRaw[2] += cleanOdd;
              this.fostexCleanBusRaw[3] += cleanEven;
            }
          }
        } else {
          busLSum += oddBusSample;
          busRSum += evenBusSample;
          if (!printChInsertsToRec) {
            cleanBusLSum += chOut.cleanBusL * chActiveGain;
            cleanBusRSum += chOut.cleanBusR * chActiveGain;
          }
          if (hasPgm4 && mode !== 'off' && this.channelStates[ch].recArmed !== false) {
            const pgmMask = this.chPgmAssignMask[ch];
            if (pgmMask !== 0) {
              if (pgmMask & 1) this.pgmRecTrackSum[0] += oddBusSample;
              if (pgmMask & 2) this.pgmRecTrackSum[1] += evenBusSample;
              if (pgmMask & 4) this.pgmRecTrackSum[2] += oddBusSample;
              if (pgmMask & 8) this.pgmRecTrackSum[3] += evenBusSample;
              if (!printChInsertsToRec) {
                const cleanOdd = chOut.cleanBusL * chActiveGain;
                const cleanEven = chOut.cleanBusR * chActiveGain;
                if (pgmMask & 1) this.pgmCleanRecTrackSum[0] += cleanOdd;
                if (pgmMask & 2) this.pgmCleanRecTrackSum[1] += cleanEven;
                if (pgmMask & 4) this.pgmCleanRecTrackSum[2] += cleanOdd;
                if (pgmMask & 8) this.pgmCleanRecTrackSum[3] += cleanEven;
              }
            }
          }
        }
        auxLSum += chOut.auxL * chActiveGain;
        auxRSum += chOut.auxR * chActiveGain;
        if (hasAux2) {
          aux2LSum += chOut.aux2L * chActiveGain;
          aux2RSum += chOut.aux2R * chActiveGain;
        }

        if (!isFostex && this.anyChannelMonitorActive) {
          const targetLvl = this.chMonEnabled[ch] ? this.chMonTargetLevel[ch] : 0;
          if (this.chMonSmoothedLevel[ch] !== targetLvl) {
            const diff = targetLvl - this.chMonSmoothedLevel[ch];
            if (Math.abs(diff) < 1e-13) {
              this.chMonSmoothedLevel[ch] = targetLvl;
            } else {
              this.chMonSmoothedLevel[ch] += diff * 0.015;
            }
            this.chMonCachedGain[ch] =
              this.chMonSmoothedLevel[ch] <= 0.005
                ? 0
                : Math.pow(this.chMonSmoothedLevel[ch] / 0.7, 1.5);
          }
          const srcKind = this.chMonSource[ch];
          if (
            this.chMonEnabled[ch] &&
            !skipRemixDedup &&
            isExt &&
            !this.routingEngine.hasActiveChannelInserts(ch + 1)
          ) {
            chRemixMonSubL += oddBusSample;
            chRemixMonSubR += evenBusSample;
          }
          const monGain = this.chMonCachedGain[ch];
          if (monGain > 0) {
            const monSig =
              srcKind === 'input'
                ? extInput
                : isExt
                ? chOut.postEqSample
                : 0;
            const contrib = monSig * monGain * Math.SQRT1_2 * chActiveGain;
            chMonL += contrib;
            chMonR += contrib;
          }
        }

        if (mode !== 'off') {
          this.routingEngine.emitIndexedSourceSignal(
            SOURCE_IDX_CH_BASE + ch,
            chOut.postEqFaderSample * chActiveGain,
            chOut.postEqFaderSample * chActiveGain,
            'mono',
            chOut.postEqSample * chActiveGain,
            chOut.preFaderPreInsert * chActiveGain,
            chOut.postFaderPreInsert * chActiveGain,
            chOut.postFx1Sample * chActiveGain,
            chOut.postFx1PostFader * chActiveGain
          );
        }

        if (ch < 4) {
          const directSample = this.channelMuteFlag[ch] ? 0 : chOut.directToTrack;
          const cleanDirectSample = this.channelMuteFlag[ch] ? 0 : chOut.cleanDirectToTrack;
          if (ch === 0) {
            directCh0 = directSample;
            cleanDirectCh0 = cleanDirectSample;
          } else if (ch === 1) {
            directCh1 = directSample;
            cleanDirectCh1 = cleanDirectSample;
          } else if (ch === 2) {
            directCh2 = directSample;
            cleanDirectCh2 = cleanDirectSample;
          } else {
            directCh3 = directSample;
            cleanDirectCh3 = cleanDirectSample;
          }
        }
      }

      // 3. Machine Buses + AUX Send/Return -> Universal Routing Graph
      let auxInExtL = 0;
      let auxInExtR = 0;
      if (isFostex) {
        for (let a = 0; a < 2; a++) {
          const targetA = this.fostexAuxInLevels[a];
          if (this.fostexAuxInSmoothed[a] !== targetA) {
            const diff = targetA - this.fostexAuxInSmoothed[a];
            if (Math.abs(diff) < 1e-13) {
              this.fostexAuxInSmoothed[a] = targetA;
            } else {
              this.fostexAuxInSmoothed[a] += diff * 0.015;
            }
            this.fostexAuxInCachedGain[a] =
              this.fostexAuxInSmoothed[a] <= 0.002
                ? 0
                : Math.pow(this.fostexAuxInSmoothed[a] / 0.7, 1.5);
          }
        }
        const a1L = (ctx.inputs[4]?.[i] ?? 0) * NOMINAL_0VU_INTERNAL * this.fostexAuxInCachedGain[0];
        const a1R = (ctx.inputs[5]?.[i] ?? 0) * NOMINAL_0VU_INTERNAL * this.fostexAuxInCachedGain[0];
        const a2L = (ctx.inputs[6]?.[i] ?? 0) * NOMINAL_0VU_INTERNAL * this.fostexAuxInCachedGain[1];
        const a2R = (ctx.inputs[7]?.[i] ?? 0) * NOMINAL_0VU_INTERNAL * this.fostexAuxInCachedGain[1];
        auxInExtL = a1L + a2L;
        auxInExtR = a1R + a2R;
      }

      this.routingEngine.processMachineAuxInsert(auxLSum, auxRSum, this.masterInsertScratch);
      const auxBusPostL = this.masterInsertScratch.left;
      const auxBusPostR = this.masterInsertScratch.right;

      const auxRes = isFostex
        ? this.aux.processSample(
            auxBusPostL,
            auxBusPostR,
            auxInExtL,
            auxInExtR
          )
        : this.aux.processSample(auxBusPostL, auxBusPostR);
      const aux2Res = !isFostex && hasAux2 ? this.aux2.processSample(aux2LSum, aux2RSum) : null;

      if (isFostex) {
        // Fostex 250: AUX IN 1 & 2 scaled by common RCV 1-2 return to Buses 1 & 2
        const rcvScale =
          auxInExtL !== 0 || auxInExtR !== 0
            ? this.aux.getAuxReturnGain() <= 0.002
              ? 0
              : 1
            : 1;
        const rcvBus1 = (this.aux.isLoopbackEnabled() ? auxRes.auxReturnL * this.fostexAuxInCachedGain[0] : auxRes.auxReturnL) * rcvScale;
        const rcvBus2 = (this.aux.isLoopbackEnabled() ? auxRes.auxReturnR * this.fostexAuxInCachedGain[0] : auxRes.auxReturnR) * rcvScale;
        this.fostexBusRaw[0] += rcvBus1;
        this.fostexBusRaw[1] += rcvBus2;
        busLSum += rcvBus1;
        busRSum += rcvBus2;
        if (!printChInsertsToRec) {
          this.fostexCleanBusRaw[0] += rcvBus1;
          this.fostexCleanBusRaw[1] += rcvBus2;
          cleanBusLSum += rcvBus1;
          cleanBusRSum += rcvBus2;
        }
      }

      const limitedBuses = this.buses.sumAndLimit(busLSum, busRSum);
      const busLInserted = this.routingEngine.processMachineBusInsert(false, limitedBuses.left);
      const busRInserted = this.routingEngine.processMachineBusInsert(true, limitedBuses.right);

      if (isFostex) {
        this.fostexBusPost[0] = busLInserted;
        this.fostexBusPost[1] = busRInserted;
        this.fostexBusPost[2] = this.routingEngine.processMachineBusInsert(
          false,
          this.buses.shapeSumSample(this.fostexBusRaw[2])
        );
        this.fostexBusPost[3] = this.routingEngine.processMachineBusInsert(
          true,
          this.buses.shapeSumSample(this.fostexBusRaw[3])
        );
        if (!printChInsertsToRec) {
          this.fostexCleanBusPost[0] = this.routingEngine.processMachineBusInsert(
            false,
            this.buses.shapeSumSample(this.fostexCleanBusRaw[0])
          );
          this.fostexCleanBusPost[1] = this.routingEngine.processMachineBusInsert(
            true,
            this.buses.shapeSumSample(this.fostexCleanBusRaw[1])
          );
          this.fostexCleanBusPost[2] = this.routingEngine.processMachineBusInsert(
            false,
            this.buses.shapeSumSample(this.fostexCleanBusRaw[2])
          );
          this.fostexCleanBusPost[3] = this.routingEngine.processMachineBusInsert(
            true,
            this.buses.shapeSumSample(this.fostexCleanBusRaw[3])
          );
        }
      }

      this.routingEngine.emitIndexedSourceSignal(SOURCE_IDX_BUS_L, busLInserted, busLInserted, 'mono');
      this.routingEngine.emitIndexedSourceSignal(SOURCE_IDX_BUS_R, busRInserted, busRInserted, 'mono');
      this.routingEngine.emitIndexedSourceSignal(SOURCE_IDX_AUX_1, auxLSum, auxRSum, 'stereo');
      if (hasAux2) {
        this.routingEngine.emitIndexedSourceSignal(SOURCE_IDX_AUX_2, aux2LSum, aux2RSum, 'stereo');
      }

      const univBusOut = this.routingEngine.processUniversalBusesAndReturnsSample();

      // Phase-align direct main bus pair with parallel compensated Subgroup & FX Return branches
      this.routingEngine.compensateMainBusPair(busLInserted, busRInserted, this.mainPdcScratch);

      const printReturns = this.routingEngine.shouldPrintReturnsToMixdown();

      const preMasterL =
        this.mainPdcScratch.left +
        univBusOut.subgroupMasterL +
        (printReturns ? univBusOut.auxReturnL : 0);
      const preMasterR =
        this.mainPdcScratch.right +
        univBusOut.subgroupMasterR +
        (printReturns ? univBusOut.auxReturnR : 0);
      const masterOut = this.master.processSample(preMasterL, preMasterR);

      // Master Insert Chain (EQ, Limiter, Compressor, Reverb, Saturator, etc.) with Input & Output telemetry
      this.routingEngine.processMasterChainSample(
        masterOut.masterL,
        masterOut.masterR,
        this.masterInsertScratch
      );

      // On Fostex 250, RCV 1-2 is already applied onto Buses 1 & 2 above (not added twice post-master)
      const auxToRemixL =
        !isFostex && printReturns
          ? auxRes.auxReturnL + (aux2Res ? aux2Res.auxReturnL : 0)
          : 0;
      const auxToRemixR =
        !isFostex && printReturns
          ? auxRes.auxReturnR + (aux2Res ? aux2Res.auxReturnR : 0)
          : 0;
      const preFaderMasterL = preMasterL + auxToRemixL;
      const preFaderMasterR = preMasterR + auxToRemixR;
      const remixL = this.masterInsertScratch.left + auxToRemixL;
      const remixR = this.masterInsertScratch.right + auxToRemixR;

      const lineScale = this.routingEngine.getLineOutputScale();

      if (ctx.lineOut) {
        ctx.lineOut[0][i] = remixL * lineScale * internalToAudioScale;
        ctx.lineOut[1][i] = remixR * lineScale * internalToAudioScale;
      }
      if (ctx.auxOutputs) {
        ctx.auxOutputs[0][i] = auxRes.auxOutL * internalToAudioScale;
        ctx.auxOutputs[1][i] = auxRes.auxOutR * internalToAudioScale;
      }
      if (ctx.auxOutputs2 && aux2Res) {
        ctx.auxOutputs2[0][i] = aux2Res.auxOutL * internalToAudioScale;
        ctx.auxOutputs2[1][i] = aux2Res.auxOutR * internalToAudioScale;
      }

      if (isFostex) {
        const busClipThresh = NOMINAL_0VU_INTERNAL * 2.0;
        this.busMeterAccumulators[0].processSample(
          remixL,
          this.buses.isLeftOverloaded() || Math.abs(remixL) >= busClipThresh
        );
        this.busMeterAccumulators[1].processSample(
          remixR,
          this.buses.isRightOverloaded() || Math.abs(remixR) >= busClipThresh
        );
        this.busMeterAccumulators[2].processSample(
          this.fostexBusPost[2],
          Math.abs(this.fostexBusPost[2]) >= busClipThresh
        );
        this.busMeterAccumulators[3].processSample(
          this.fostexBusPost[3],
          Math.abs(this.fostexBusPost[3]) >= busClipThresh
        );
      }

      // Compute Fostex 250 per-track RECORD IN feed before MONMIX & tape write
      const headingToRec = this.transport.isHeadingToRecord();
      if (isFostex) {
        const directArr0 = printChInsertsToRec ? directCh0 : cleanDirectCh0;
        const directArr1 = printChInsertsToRec ? directCh1 : cleanDirectCh1;
        const directArr2 = printChInsertsToRec ? directCh2 : cleanDirectCh2;
        const directArr3 = printChInsertsToRec ? directCh3 : cleanDirectCh3;
        for (let ch = 0; ch < 4; ch++) {
          const trackRecFeed = this.routingEngine.getTrackRecordBusContribution(ch + 1);
          const chSt = this.channelStates[ch];
          if (chSt.directOutToRecordIn) {
            // Prevent closed-loop self-feedback if channel input is set to TAPE
            const directVal =
              chSt.inputSelect === 'tape'
                ? 0
                : ch === 0
                ? directArr0
                : ch === 1
                ? directArr1
                : ch === 2
                ? directArr2
                : directArr3;
            this.fostexTrackRecFeed[ch] = trackRecFeed + directVal;
          } else {
            const busVal = printChInsertsToRec
              ? this.fostexBusPost[ch]
              : this.fostexCleanBusPost[ch];
            this.fostexTrackRecFeed[ch] = trackRecFeed + busVal;
          }
        }
      }

      // 4. Monitoring Selection
      if (isFostex) {
        // Keep Phones gain smoother stepped
        this.monitoring.selectMonitorOutputValues(0, 0, 0, 0, 0, 0);
        const phonesGain = this.monitoring.getLastPhonesGain();
        if (this.fostexPhonesSource === 'off') {
          outL[i] = 0;
          outR[i] = 0;
        } else if (this.fostexPhonesSource === 'monmix') {
          let monmixSum = 0;
          const isStaticOrPreRec =
            snap.state === 'STOP' ||
            snap.state === 'RECORD_READY' ||
            snap.state === 'RECORD_PAUSE' ||
            headingToRec;
          for (let ch = 0; ch < 4; ch++) {
            const targetMm = this.fostexMonmixTarget[ch];
            if (this.fostexMonmixSmoothed[ch] !== targetMm) {
              const diff = targetMm - this.fostexMonmixSmoothed[ch];
              if (Math.abs(diff) < 1e-13) {
                this.fostexMonmixSmoothed[ch] = targetMm;
              } else {
                this.fostexMonmixSmoothed[ch] += diff * 0.015;
              }
              this.fostexMonmixCachedGain[ch] =
                this.fostexMonmixSmoothed[ch] <= 0.005
                  ? 0
                  : Math.pow(this.fostexMonmixSmoothed[ch] / 0.7, 1.5);
            }
            const mmGain = this.fostexMonmixCachedGain[ch];
            if (mmGain > 0) {
              const monitorInputSrc =
                this.fostexTrackRecActive[ch] ||
                (isStaticOrPreRec && this.fostexTrackRecStates[ch] !== 'safe');
              const monSrcSig = monitorInputSrc
                ? this.fostexTrackRecFeed[ch]
                : this.reproTrackBuf[ch];
              monmixSum += monSrcSig * mmGain;
            }
          }
          const phonesSample = monmixSum * phonesGain * internalToAudioScale;
          outL[i] = phonesSample;
          outR[i] = phonesSample;
        } else {
          const busIdx =
            this.fostexPhonesSource === 'bus-1'
              ? 0
              : this.fostexPhonesSource === 'bus-2'
              ? 1
              : this.fostexPhonesSource === 'bus-3'
              ? 2
              : 3;
          const busPhonesSample = this.fostexBusPost[busIdx] * phonesGain * internalToAudioScale;
          outL[i] = busPhonesSample;
          outR[i] = busPhonesSample;
        }
      } else {
        const cueOut = this.tapeCue.processTracks(
          this.reproTrackBuf[0],
          this.reproTrackBuf[1],
          this.reproTrackBuf[2],
          this.reproTrackBuf[3]
        );

        const mon = this.monitoring.selectMonitorOutputValues(
          remixL * lineScale,
          remixR * lineScale,
          cueOut.cueL,
          cueOut.cueR,
          auxRes.auxOutL + auxRes.auxReturnL + (aux2Res ? aux2Res.auxOutL + aux2Res.auxReturnL : 0) + univBusOut.auxReturnL,
          auxRes.auxOutR + auxRes.auxReturnR + (aux2Res ? aux2Res.auxOutR + aux2Res.auxReturnR : 0) + univBusOut.auxReturnR
        );

        if (this.anyChannelMonitorActive) {
          const monPhonesGain = this.monitoring.getLastPhonesGain();
          const remixDedupScale = masterOut.masterGain * lineScale * monPhonesGain;
          const baseMonL =
            chRemixMonSubL !== 0 ? mon.outL - chRemixMonSubL * remixDedupScale : mon.outL;
          const baseMonR =
            chRemixMonSubR !== 0 ? mon.outR - chRemixMonSubR * remixDedupScale : mon.outR;
          outL[i] = (baseMonL + chMonL) * internalToAudioScale;
          outR[i] = (baseMonR + chMonR) * internalToAudioScale;
        } else {
          outL[i] = mon.outL * internalToAudioScale;
          outR[i] = mon.outR * internalToAudioScale;
        }
      }

      // 5. Magnetic Recording (Ferrite Erase + Optional DBX/Dolby B/Dolby C Encoder -> Record Amp/Tape Stage -> Permalloy Write)
      const isRecordPreviewState = isFostex
        ? snap.state === 'STOP' ||
          snap.state === 'PLAY' ||
          snap.state === 'RECORD_READY' ||
          snap.state === 'RECORD_PAUSE' ||
          headingToRec
        : !isRecording &&
          (snap.state === 'STOP' ||
            snap.state === 'RECORD_READY' ||
            snap.state === 'RECORD_PAUSE' ||
            headingToRec);

      if (anyTrackRecording || isRecordPreviewState) {
        const directArr0 = printChInsertsToRec ? directCh0 : cleanDirectCh0;
        const directArr1 = printChInsertsToRec ? directCh1 : cleanDirectCh1;
        const directArr2 = printChInsertsToRec ? directCh2 : cleanDirectCh2;
        const directArr3 = printChInsertsToRec ? directCh3 : cleanDirectCh3;
        const recBusL = printChInsertsToRec
          ? busLInserted
          : this.routingEngine.processMachineBusInsert(false, this.buses.shapeSumSample(cleanBusLSum));
        const recBusR = printChInsertsToRec
          ? busRInserted
          : this.routingEngine.processMachineBusInsert(true, this.buses.shapeSumSample(cleanBusRSum));

        for (let ch = 0; ch < 4; ch++) {
          const trackRecActive = isFostex ? this.fostexTrackRecActive[ch] : isRecording && this.effectiveRecActive[ch];
          const shouldComputePreviewOrWrite = isFostex
            ? trackRecActive || this.fostexTrackRecStates[ch] !== 'safe'
            : this.effectiveRecActive[ch];

          if (!shouldComputePreviewOrWrite) {
            this.lastRecordSampleIdx[ch] = -1;
            this.toRecordBuf[ch] = 0;
            this.recordMeterSampleBuf[ch] = 0;
            this.recordMeterClipBuf[ch] = false;
            continue;
          }

          let recFeed = 0;
          if (isFostex) {
            recFeed = this.fostexTrackRecFeed[ch];
          } else {
            const trackRecFeed = this.routingEngine.getTrackRecordBusContribution(ch + 1);
            recFeed = trackRecFeed;
            const srcType = this.armedSourceType[ch];
            if (hasPgm4 && (srcType === 'bus-l' || srcType === 'bus-r')) {
              const rawPgmSum = printChInsertsToRec
                ? this.pgmRecTrackSum[ch]
                : this.pgmCleanRecTrackSum[ch];
              const isRightBus = ch === 1 || ch === 3;
              const pgmBusVal = this.routingEngine.processMachineBusInsert(
                isRightBus,
                this.buses.shapeSumSample(rawPgmSum)
              );
              recFeed += pgmBusVal * masterOut.masterGain;
            } else if (srcType === 'bus-l') {
              recFeed += recBusL * masterOut.masterGain;
            } else if (srcType === 'bus-r') {
              recFeed += recBusR * masterOut.masterGain;
            } else if (srcType === 'direct') {
              recFeed +=
                ch === 0 ? directArr0 : ch === 1 ? directArr1 : ch === 2 ? directArr2 : directArr3;
            }
          }

          let encoded = recFeed;
          const dbxEnc = trackRecActive ? this.dbxEncoders[ch] : this.previewDbxEncoders[ch];
          const dolbyArr = trackRecActive ? this.dolbyEncoders : this.previewDolbyEncoders;
          const dolbyCArr = trackRecActive ? this.dolbyCEncoders : this.previewDolbyCEncoders;
          const tapeStg = trackRecActive ? this.tapeStages[ch] : this.previewTapeStages[ch];
          const dbxActiveTrack =
            ch === 0
              ? useDbxTrack0
              : ch === 1
              ? useDbxTrack1
              : ch === 2
              ? useDbxTrack2
              : useDbxTrack3;

          if (dbxActiveTrack) {
            encoded = dbxEnc.processSample(recFeed);
          } else if (useDolbyC) {
            encoded = dolbyCArr[ch].processSample(recFeed);
          } else if (useDolbyB) {
            const dolbyIdx = this.dolbyEncoderIndexForTrack[ch];
            if (dolbyIdx === 0 || dolbyIdx === 1) {
              encoded = dolbyArr[dolbyIdx].processSample(recFeed);
            }
          }
          const magnetized = tapeStg.processRecordSample(encoded);

          // Etapa B (RECORD LEVEL): señal efectiva inmediatamente antes de escritura en cinta (`magnetized`),
          // reflejando preamp, inserts, EQ, fader, routing, bus L/R + master (en SYNC), codificación NR (DBX/Dolby B/Dolby C) y MagneticTapeStage.
          this.recordMeterSampleBuf[ch] = magnetized;
          const molCeil = tapeStg.getMolCeiling();
          this.recordMeterClipBuf[ch] =
            Math.abs(magnetized) >= molCeil ||
            Math.abs(encoded) >= METER_CALIBRATION.digital0DbfsInternal ||
            Math.abs(recFeed) >= METER_CALIBRATION.digital0DbfsInternal;

          const writePermitted =
            !this.primaryWriteProtected && this.headCoupler.isCompatibleOrLabEnabled();
          if (trackRecActive && writePermitted) {
            this.tape.eraseRange(ch, eraseSampleIdx, eraseSampleIdx + 2);
            this.toRecordBuf[ch] = recFeed;

            const prevIdx = this.lastRecordSampleIdx[ch];
            if (prevIdx >= 0 && idx0 > prevIdx + 1 && idx0 - prevIdx <= 8) {
              const span = idx0 - prevIdx;
              const prevVal = this.lastRecordSampleVal[ch];
              for (let k = 1; k < span; k++) {
                const t = k / span;
                this.tape.writeSample(ch, prevIdx + k, prevVal + (magnetized - prevVal) * t);
              }
            }
            this.tape.writeSample(ch, idx0, magnetized);
            this.lastRecordSampleIdx[ch] = idx0;
            this.lastRecordSampleVal[ch] = magnetized;
          } else {
            this.toRecordBuf[ch] = 0;
            this.lastRecordSampleIdx[ch] = -1;
          }
        }
      } else {
        for (let ch = 0; ch < 4; ch++) {
          this.lastRecordSampleIdx[ch] = -1;
          this.toRecordBuf[ch] = 0;
          this.recordMeterSampleBuf[ch] = 0;
          this.recordMeterClipBuf[ch] = false;
        }
      }

      // 6. Real-time Independent Three-Stage + Master Ballistic Meter Tracking
      const reproClipThresh = NOMINAL_0VU_INTERNAL * 2.0; // +6 VU analog repro overload
      for (let ch = 0; ch < this.channelCount; ch++) {
        this.inputMeters[ch].processSample(this.inputMeterSampleBuf[ch], this.inputMeterClipBuf[ch]);
        if (ch < 4) {
          this.recordMeters[ch].processSample(this.recordMeterSampleBuf[ch], this.recordMeterClipBuf[ch]);
          // Etapa C (TAPE PLAYBACK LEVEL): señal leída de pista tras cabezal, etapa de cinta, decodificación NR y insert de reproducción
          const reproSig = this.reproTrackBuf[ch];
          const reproClip =
            Math.abs(reproSig) >= reproClipThresh ||
            Math.abs(reproSig) >= METER_CALIBRATION.digital0DbfsInternal;
          this.tapePlaybackMeters[ch].processSample(reproSig, reproClip);
        }
      }

      this.masterPreFaderMeterL.processSample(
        preFaderMasterL,
        this.buses.isLeftOverloaded() || Math.abs(preFaderMasterL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterPreFaderMeterR.processSample(
        preFaderMasterR,
        this.buses.isRightOverloaded() || Math.abs(preFaderMasterR) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterL.processSample(
        remixL,
        this.buses.isLeftOverloaded() || Math.abs(remixL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterR.processSample(
        remixR,
        this.buses.isRightOverloaded() || Math.abs(remixR) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterSpectrumAnalyzer.pushSample((remixL + remixR) * 0.5);
    }
  }

  /**
   * Procesamiento DSP completo del Yamaha Producer Series MT44 System (1983):
   * delega la cadena modular MM30 <-> PB44 <-> MT44 al sistema dedicado compartiendo
   * el mismo SparseTapeMedium, UniversalRoutingEngine (PB44 Recording/Replay Accessories + Master)
   * y telemetría de C.A.S.E., manteniendo aislados al 100 % los cuatro modelos previos.
   */
  private processYamahaMt44Block(ctx: DspBlockContext): void {
    const sys = this.yamahaMt44System!;
    const count = Math.min(MAX_SCRATCH_SAMPLES, ctx.blockSize);
    const outL = ctx.outputs[0];
    const outR = ctx.outputs[1];
    const internalToAudioScale = 2.5;

    // 1. Sincronizar comandos/saltos del transporte maestro C.A.S.E. hacia el CM270A del MT44
    this.transport.fillSnapshot(this.stepSnapScratch);
    const hostSnap = this.stepSnapScratch;
    const posJumped = Math.abs(hostSnap.positionMeters - this.lastSyncedMt44Pos) > 1e-4;
    const zeroRefChanged = Math.abs(hostSnap.zeroReferenceMeters - this.lastSyncedMt44ZeroRef) > 1e-5;
    if (posJumped || zeroRefChanged) {
      sys.mt44.transport.restoreSnapshot(hostSnap);
    }
    if (Math.abs(hostSnap.pitchFraction - this.lastSyncedMt44Pitch) > 1e-5) {
      sys.mt44.setPitchFraction(hostSnap.pitchFraction);
    }
    if (hostSnap.zeroReturnMode && hostSnap.zeroReturnMode !== sys.mt44.transport.getZeroReturnMode()) {
      sys.mt44.transport.setZeroReturnMode(hostSnap.zeroReturnMode);
    }
    if (hostSnap.state !== this.lastSyncedMt44State) {
      switch (hostSnap.state) {
        case 'PLAY':
          sys.mt44.pressPlay();
          break;
        case 'STARTING':
          if (this.transport.isHeadingToRecord()) {
            if (!sys.mt44.pressRecord()) {
              sys.mt44.pressPlay();
            }
          } else {
            sys.mt44.pressPlay();
          }
          break;
        case 'RECORD':
          if (!sys.mt44.pressRecord()) {
            sys.mt44.pressPlay();
          }
          break;
        case 'RECORD_READY':
        case 'RECORD_PAUSE':
          if (!sys.mt44.pressRecordPause()) {
            sys.mt44.pressPause();
          }
          break;
        case 'PAUSE':
          sys.mt44.pressPause();
          break;
        case 'STOP':
        case 'DECELERATING':
        case 'BRAKING':
          sys.mt44.pressStop();
          break;
        case 'REWIND':
          sys.mt44.pressRewind();
          break;
        case 'FAST_FORWARD':
          sys.mt44.pressFastForward();
          break;
        case 'ZERO_RETURN':
          sys.mt44.pressZeroReturn();
          break;
      }
    }

    // 2. Ejecutar bloque completo MM30 <-> PB44 (con UniversalRoutingEngine) <-> MT44 sin asignaciones
    this.yamahaMicLineInScratch[0] = ctx.inputs[0] ?? null;
    this.yamahaMicLineInScratch[1] = ctx.inputs[1] ?? null;
    this.yamahaMicLineInScratch[2] = ctx.inputs[2] ?? null;
    this.yamahaMicLineInScratch[3] = ctx.inputs[3] ?? null;
    this.yamahaBlockInputScratch.auxInL = ctx.inputs[4] ?? null;
    this.yamahaBlockInputScratch.auxInR = ctx.inputs[5] ?? null;
    this.yamahaBlockInputScratch.accessory = this.yamahaPb44AccessoryBridge ?? undefined;
    this.yamahaBlockInputScratch.creativeHooks = this.yamahaCreativeDspHooks ?? undefined;
    const sysOut = sys.processBlockDsp(this.yamahaBlockInputScratch, count);

    const hasLineOut = Boolean(ctx.lineOut);
    const hasTrackOut = Boolean(ctx.trackOutputs);
    const phonesLevel = this.monitoring.getTargetPhonesLevel();
    const phonesGain = phonesLevel <= 0.005 ? 0 : Math.pow(phonesLevel / 0.7, 1.5);
    const monMode = this.monitoring.getMode();
    const recMeterActive = this.yamahaTrackRecMeterActive;

    for (let t = 0; t < 4; t++) {
      this.effectiveRecActive[t] = sysOut.trackArmedActive[t] !== 0;
      recMeterActive[t] =
        sysOut.trackRecordingNow[t] !== 0 || sys.mt44.isTrackModeRecFast(t as Mt44TrackIndex)
          ? 1
          : 0;
    }

    // 3. Poblar salidas y telemetría C.A.S.E. (inserts de canal, FX A/B, retornos y Master Fader ya procesados muestra a muestra)
    for (let i = 0; i < count; i++) {
      const masterL = sysOut.stereoOutL[i];
      const masterR = sysOut.stereoOutR[i];
      const phL = monMode === 'cue' ? sysOut.mt44PhonesL[i] : sysOut.mm30PhonesL[i];
      const phR = monMode === 'cue' ? sysOut.mt44PhonesR[i] : sysOut.mm30PhonesR[i];

      if (hasLineOut) {
        // phL/phR ya vienen escalados por MM30/MT44 PHONES LEVEL: phonesGain actúa únicamente como compuerta (mute <= 0.005)
        ctx.lineOut![0][i] = masterL * internalToAudioScale;
        ctx.lineOut![1][i] = masterR * internalToAudioScale;
        outL[i] = phonesGain > 1e-4 ? phL * internalToAudioScale : 0;
        outR[i] = phonesGain > 1e-4 ? phR * internalToAudioScale : 0;
      } else {
        outL[i] = masterL * internalToAudioScale;
        outR[i] = masterR * internalToAudioScale;
      }

      for (let ch = 0; ch < 4; ch++) {
        const chInTap = sysOut.channelInputTap[ch][i];
        const chInClip =
          sysOut.channelInputOverload[ch][i] !== 0 ||
          Math.abs(chInTap) >= METER_CALIBRATION.digital0DbfsInternal;
        this.inputMeters[ch].processSample(chInTap, chInClip);
        const trkOut = sysOut.mt44LineOut[ch][i];
        const trkClip = Math.abs(trkOut) >= NOMINAL_0VU_INTERNAL * 2.0;
        if (recMeterActive[ch] !== 0) {
          this.recordMeters[ch].processSample(trkOut, trkClip);
        } else {
          this.recordMeters[ch].processSample(0, false);
        }
        this.tapePlaybackMeters[ch].processSample(trkOut, trkClip);
        this.busMeterAccumulators[ch].processSample(trkOut, trkClip);
        if (hasTrackOut) {
          ctx.trackOutputs![ch][i] = trkOut * internalToAudioScale;
        }
      }

      const preMasterL = sysOut.preMasterOutL[i];
      const preMasterR = sysOut.preMasterOutR[i];
      this.masterPreFaderMeterL.processSample(
        preMasterL,
        Math.abs(preMasterL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterPreFaderMeterR.processSample(
        preMasterR,
        Math.abs(preMasterR) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterL.processSample(
        masterL,
        Math.abs(masterL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterR.processSample(
        masterR,
        Math.abs(masterR) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterSpectrumAnalyzer.pushSample((masterL + masterR) * 0.5);
    }

    // 4. Reflejar estado físico real del transporte CM270A de vuelta al host sin asignar snapshot
    sys.mt44.transport.fillBaseSnapshot(this.yamahaPostSnapScratch);
    const postSnap = this.yamahaPostSnapScratch;
    this.transport.restoreSnapshot(postSnap);
    this.lastSyncedMt44State = postSnap.state;
    this.lastSyncedMt44Pos = postSnap.positionMeters;
    this.lastSyncedMt44Pitch = hostSnap.pitchFraction;
    this.lastSyncedMt44ZeroRef = postSnap.zeroReferenceMeters;
    this.hasCachedTelemetry = false;
  }

  /**
   * Procesamiento DSP completo del Clarion XD-5500 + XA-5500 (1983):
   * ejecuta XD-5500 (2 cabezales, 3¾ ips, Dolby B, 12-seg LEDs) <-> XA-5500 (mixer,
   * Graphic EQ 7b, Echo, 8 ritmos fijos, 30W / XS-5500) <-> XA-5500 Stereo Mastering Deck
   * conservando inserts de canal, FX A/B, PRE/EQ intercambiables y medidores PRE/POST.
   */
  private processClarion5500Block(ctx: DspBlockContext): void {
    const sys = this.clarion5500System!;
    const count = Math.min(MAX_SCRATCH_SAMPLES, ctx.blockSize);
    const outL = ctx.outputs[0];
    const outR = ctx.outputs[1];
    const internalToAudioScale = 2.5;

    this.clarionExtLineInScratch[0] = ctx.inputs[0] ?? null;
    this.clarionExtLineInScratch[1] = ctx.inputs[1] ?? null;
    this.clarionExtLineInScratch[2] = ctx.inputs[2] ?? null;
    this.clarionExtLineInScratch[3] = ctx.inputs[3] ?? null;
    this.clarionBlockInputScratch.creativeHooks = this.clarionCreativeDspHooks ?? undefined;
    const sysOut = sys.processBlock(this.clarionBlockInputScratch, count);

    const hasLineOut = Boolean(ctx.lineOut);
    const hasTrackOut = Boolean(ctx.trackOutputs);
    const phonesLevel = this.monitoring.getTargetPhonesLevel();
    const phonesGain = phonesLevel <= 0.005 ? 0 : Math.pow(phonesLevel / 0.7, 1.5);
    const speakerMonitorOn = sys.isSpeakerMonitorEnabled();

    this.clarionChannelOverloads.fill(false);
    for (let t = 0; t < 4; t++) {
      this.effectiveRecActive[t] = sys.xd5500.isChannelRecArmed(t);
    }

    for (let i = 0; i < count; i++) {
      const masterL = sysOut.stereoOutL[i];
      const masterR = sysOut.stereoOutR[i];
      const spkL = sysOut.speakerOutL[i];
      const spkR = sysOut.speakerOutR[i];
      const phL = sysOut.phonesOutL[i];
      const phR = sysOut.phonesOutR[i];

      if (hasLineOut) {
        // Line Out y Mixdown WAV nunca reciben coloración de altavoces XS-5500.
        // phL/phR ya vienen escalados por XD/XA PHONES LEVEL, por lo que phonesGain actúa solo como compuerta.
        ctx.lineOut![0][i] = masterL * internalToAudioScale;
        ctx.lineOut![1][i] = masterR * internalToAudioScale;
        if (speakerMonitorOn) {
          outL[i] = (spkL + (phonesGain > 1e-4 ? phL : 0)) * internalToAudioScale;
          outR[i] = (spkR + (phonesGain > 1e-4 ? phR : 0)) * internalToAudioScale;
        } else {
          outL[i] = phonesGain > 1e-4 ? phL * internalToAudioScale : 0;
          outR[i] = phonesGain > 1e-4 ? phR * internalToAudioScale : 0;
        }
      } else {
        if (speakerMonitorOn) {
          outL[i] = spkL * internalToAudioScale;
          outR[i] = spkR * internalToAudioScale;
        } else {
          outL[i] = masterL * internalToAudioScale;
          outR[i] = masterR * internalToAudioScale;
        }
      }

      for (let ch = 0; ch < 4; ch++) {
        const chInTap = sysOut.channelInputTap[ch][i];
        const chOv = sysOut.channelInputOverload[ch][i] !== 0;
        if (chOv) this.clarionChannelOverloads[ch] = true;
        const chInClip = chOv || Math.abs(chInTap) >= METER_CALIBRATION.digital0DbfsInternal;
        this.inputMeters[ch].processSample(chInTap, chInClip);

        const xdTrk = sysOut.xdTrackOut[ch][i];
        const xdClip = Math.abs(xdTrk) >= NOMINAL_0VU_INTERNAL * 2.0;
        this.recordMeters[ch].processSample(xdTrk, xdClip);
        this.tapePlaybackMeters[ch].processSample(xdTrk, xdClip);
        this.busMeterAccumulators[ch].processSample(xdTrk, xdClip);
        if (hasTrackOut) {
          ctx.trackOutputs![ch][i] = xdTrk * internalToAudioScale;
        }
      }

      const preMasterL = sysOut.preMasterOutL[i];
      const preMasterR = sysOut.preMasterOutR[i];
      this.masterPreFaderMeterL.processSample(
        preMasterL,
        Math.abs(preMasterL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterPreFaderMeterR.processSample(
        preMasterR,
        Math.abs(preMasterR) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterL.processSample(
        masterL,
        Math.abs(masterL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterR.processSample(
        masterR,
        Math.abs(masterR) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterSpectrumAnalyzer.pushSample((masterL + masterR) * 0.5);
    }

    this.hasCachedTelemetry = false;
  }

  /**
   * Procesamiento DSP completo del Fostex X-15 Multitracker (1983):
   * delega la arquitectura 4×2 (2 entradas A/B MIC/LINE/REMIX, 4 MONMIX GAIN+PAN,
   * 1⅞ ips ±15%, 2 cabezales sin simul-sync, Dolby B Sanyo LA2730, TAPE OUT pre-MONMIX
   * y realimentación real de ping-pong) manteniendo 0 asignaciones por bloque.
   */
  private processFostexX15Block(ctx: DspBlockContext): void {
    const sys = this.fostexX15System!;
    const count = Math.min(MAX_SCRATCH_SAMPLES, ctx.blockSize);
    const outL = ctx.outputs[0];
    const outR = ctx.outputs[1];
    const internalToAudioScale = 2.5;

    const sysOut = sys.processBlock(
      {
        extInA: ctx.inputs[0] ?? null,
        extInB: ctx.inputs[1] ?? null,
        routingEngine: this.routingEngine,
      },
      count
    );

    const hasLineOut = Boolean(ctx.lineOut);
    const hasTrackOut = Boolean(ctx.trackOutputs);
    this.fostexX15ChannelOverloads.fill(false);
    for (let t = 0; t < 4; t++) {
      this.effectiveRecActive[t] = sysOut.activeRecTracks[t];
    }

    for (let i = 0; i < count; i++) {
      const lineL = sysOut.lineOutL[i];
      const lineR = sysOut.lineOutR[i];
      const phL = sysOut.phonesL[i];
      const phR = sysOut.phonesR[i];

      if (hasLineOut) {
        ctx.lineOut![0][i] = lineL * internalToAudioScale;
        ctx.lineOut![1][i] = lineR * internalToAudioScale;
        outL[i] = phL * internalToAudioScale;
        outR[i] = phR * internalToAudioScale;
      } else {
        outL[i] = lineL * internalToAudioScale;
        outR[i] = lineR * internalToAudioScale;
      }

      for (let ch = 0; ch < 2; ch++) {
        const chTap = sysOut.channelMeters[ch][i];
        const chOv = sysOut.channelClip[ch][i] !== 0;
        if (chOv) this.fostexX15ChannelOverloads[ch] = true;
        const chClip = chOv || Math.abs(chTap) >= METER_CALIBRATION.digital0DbfsInternal;
        this.inputMeters[ch].processSample(chTap, chClip);
      }

      for (let t = 0; t < 4; t++) {
        const tapeOutSig = sysOut.tapeOut[t][i];
        const recSig = sysOut.recordMeters[t][i];
        const recClip = Math.abs(recSig) >= NOMINAL_0VU_INTERNAL * 2.0;
        const pbClip = Math.abs(tapeOutSig) >= NOMINAL_0VU_INTERNAL * 2.0;
        this.recordMeters[t].processSample(recSig, recClip);
        this.tapePlaybackMeters[t].processSample(tapeOutSig, pbClip);
        this.busMeterAccumulators[t].processSample(tapeOutSig, pbClip);
        if (hasTrackOut) {
          ctx.trackOutputs![t][i] = tapeOutSig * internalToAudioScale;
        }
      }

      const preMasterL = sysOut.preMasterOutL[i];
      const preMasterR = sysOut.preMasterOutR[i];
      this.masterPreFaderMeterL.processSample(
        preMasterL,
        Math.abs(preMasterL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterPreFaderMeterR.processSample(
        preMasterR,
        Math.abs(preMasterR) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterL.processSample(
        lineL,
        Math.abs(lineL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterR.processSample(
        lineR,
        Math.abs(lineR) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterSpectrumAnalyzer.pushSample((lineL + lineR) * 0.5);
    }

    this.hasCachedTelemetry = false;
  }
}
