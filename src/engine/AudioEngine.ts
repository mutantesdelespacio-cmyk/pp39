import {
  decodeAudioFileBuffer,
  type AudioBufferDecodeCapable,
  type DecodedAudioFile,
} from '../audio/AudioFileDecoder';
import {
  ImmutableSourceAsset,
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resampleFloat32Sinc,
  StreamingCubicResampler,
} from '../audio/AudioStandard';
import { generateDemoFourTrackSession } from '../audio/demoStems';
import { PortastudioCase } from '../case/PortastudioCase';
import { encodePcmWav } from '../audio/wavEncoder';
import {
  CassetteState,
  computeCassetteAdditionalWowFlutterPercent,
  createCassetteState,
  RecordedPhysicalTrackInfo,
  SparseTapeMedium,
  TAPE_CHUNK_SAMPLES,
  TapeDefect,
  type TransferProvenanceRecord,
} from '../cassette/Cassette';
import { addPhysicalTapeDefect, applyStorageAging, applyTransportStress } from '../cassette/CassetteAging';
import {
  CassetteFormatId,
  CassetteLengthCode,
  CassetteFormatSpec,
  getPhysicalTapeGeometry,
  isCassetteCompatibleWithMachine,
} from '../cassette/CassetteFormat';
import {
  analyzeTapeCompatibility,
  DEFAULT_EXPERIMENTAL_LAB_CONFIG,
  type ExperimentalLabConfig,
  sanitizeExperimentalLabConfig,
  type TapeCompatibilityAnalysis,
  type TransferProcedureAvailability,
  type TransferProcedureId,
} from '../cassette/TapeCompatibility';
import {
  decodeSerializedSparseChunk,
  exportPortableCassettePackage,
  normalizeCassetteBundleForSpeed,
  restoreTapeMediumFromChunks,
  SerializedSparseChunk,
  serializeTapeMediumToChunks,
  StoredCassetteBundle,
} from '../cassette/CassetteLibrary';
import {
  analyzeTapeSignalActivity,
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  TrackSignalActivityTuple,
} from '../cassette/TapeActivity';
import { fillReelGeometry, metersToNominalSeconds, nominalSecondsToMeters, ReelGeometry } from '../cassette/TapePosition';
import { ParametricEq246 } from '../dsp/equalizers/ParametricEq246';
import { DbxTypeIIEncoder } from '../dsp/noise-reduction/DbxTypeII';
import { DolbyBEncoder, FOSTEX_X15_DOLBY_B_CONFIG } from '../dsp/noise-reduction/DolbyB';
import { DolbyCEncoder } from '../dsp/noise-reduction/DolbyC';
import { Mt44DolbyNe652Channel } from '../dsp/noise-reduction/Mt44DolbyNe652';
import { createChannelPreamp, NOMINAL_0VU_INTERNAL } from '../dsp/preamps/TascamPreamp';
import {
  createIdleMasterSpectrum,
  MasterSpectrumTuple,
  PostMasterSpectrumAnalyzer,
  SPECTRUM_FFT_SIZE,
} from '../dsp/metering/SpectrumAnalyzer';
import {
  type PhysicalHeadCouplerSnapshot,
  PhysicalTapeHeadCoupler,
} from '../dsp/heads/PhysicalTapeHeadCoupler';
import { MagneticTapeStage } from '../dsp/tape/MagneticTapeStage';
import { Mt44MagneticTapeChannel } from '../dsp/tape/Mt44MagneticTapeProcessor';
import {
  copyTelemetrySnapshot,
  createIdleTelemetrySnapshot,
  KernelTelemetrySnapshot,
  Tascam244DspKernel,
  telemetrySnapshotsEqual,
} from '../dsp/tape/TapeCoreKernel';
import {
  isValidTapeFormulationId,
  TAPE_PROFILES,
  TapeFormulationId,
} from '../dsp/tape/TapeProfiles';
import { UniversalProcessorType, getDefaultParamsForProcessor } from '../dsp/effects/UniversalProcessorCatalog';
import {
  FostexMeterMode,
  FostexPhonesSource,
  Machine,
  MachineCapabilityProfile,
  MachineId,
  MonitoringMode,
  RecordingMode,
  type SignalArchitectureSpec,
  TrackRecordState,
} from '../machines/Machine';
import {
  resolveSignalArchitecture,
  validateSessionSignalArchitecture,
  type PortastudioHardwareConfig,
  type SignalArchitectureValidation,
} from '../machines/MachineHardwareConfig';
import { CLARION_XA5500_STEREO_CASSETTE_FORMAT } from '../machines/clarion5500/Clarion5500Config';
import type { Clarion5500SystemSessionExtension } from '../machines/clarion5500/Clarion5500Types';
import type { ClarionStereoDeckCommand } from '../machines/clarion5500/Clarion5500System';
import type { FostexX15SystemSessionExtension } from '../machines/fostexX15/FostexX15Types';
import {
  createDefaultMm30SessionState,
  type Mm30SessionState,
} from '../machines/yamahaMt44/Mm30MixerUnit';
import { computeMt44RecLevelGain } from '../machines/yamahaMt44/Mt44RecorderUnit';
import { createDefaultPb44SessionState, type Pb44SessionState } from '../machines/yamahaMt44/Pb44PatchbayUnit';
import type {
  Mt44DolbyMode,
  YamahaMt44SystemSessionExtension,
} from '../machines/yamahaMt44/YamahaMt44Types';
import { AccessInsertType } from '../mixer/Channel';
import { sanitizeRoutingGraph, validateRoutingConnection } from '../routing/RoutingGraphValidator';
import { applyReelTapeSlotPatch } from '../routing/ReelTapeGroupManager';
import {
  createDefaultUniversalRoutingConfig,
  ensureThreeChannelInsertSlots,
} from '../routing/UniversalRoutingEngine';
import {
  cloneUniversalRoutingConfig,
  createDefaultRoutingOutputConfig,
  RoutingEngineOutputConfig,
  SendInsertTap,
  UniversalRoutingGraphConfig,
} from '../routing/UniversalRoutingTypes';
import {
  type AutomationChannelConfig,
  type AutomationHardwareContext,
  type AutomationMode,
  type AutomationTargetKey,
  type CaseAutomationState,
  clampAutomationValue,
  clearAutomationLane,
  createDefaultAutomationState,
  DEFAULT_TOUCH_RETURN_SECONDS,
  describeAutomationTarget,
  extractCurrentTargetValueFromSession,
  getEffectiveAutomationMode,
  isAutomationTargetSupportedForSession,
  type ListedAutomationTarget,
  listAutomatableTargetsForSession,
  makeChannelAutomationTarget,
  removeAutomationPoint,
  sanitizeCaseAutomationState,
  upsertAutomationPoint,
} from '../session/CaseAutomation';
import { createExternalStereoSupport, ExternalStereoSupport, StereoTrackPair } from '../session/ExternalMixdown';
import {
  measureStereoAudioMetrics,
  type MixdownAudioMetrics,
  type MixdownExportConfig,
  type MixdownVersionRecord,
} from '../session/MixdownExporter';
import {
  createDefaultClarion5500SystemSessionExtension,
  createDefaultFostexX15SystemSessionExtension,
  createDefaultYamahaMt44SystemSessionExtension,
  normalizeClarion5500SystemSessionExtension,
  normalizeFostexX15SystemSessionExtension,
  normalizeYamahaMt44SystemSessionExtension,
} from '../session/MachineSessionExtensions';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
  isExternalChannelInput,
  LoopRangeState,
  normalizeLoadedSession,
  Tascam244Session,
  TransportSnapshot,
} from '../session/Session';
import { getCassetteFromLibrary, saveCassetteToLibrary, saveSessionToDb } from '../session/SessionPersistence';
import { renderKernelOffline } from './OfflineRenderer';
import {
  copyPerformanceStats,
  createInitialPerformanceStats,
  DspPerformanceStats,
  PerformanceInstrumentationTracker,
} from './PerformanceInstrumentation';
import {
  DEFAULT_PERFORMANCE_PROFILE,
  PerformanceProfileId,
  resolvePerformanceProfile,
} from './PerformanceProfile';
import { RecordingEngine } from './RecordingEngine';
import { extractTransportControls, TransportEngine, transportSnapshotsEqual } from './TransportEngine';
import { WorkletInboundMessage, WorkletOutboundMessage, WorkletTapeChunk } from './WorkletProcessorCore';
import defaultWorkletModuleUrl from './worklets/tascam244Worklet.ts?worker&url';

export const CANONICAL_PERMANENT_REFERENCE_MACHINE_ID: MachineId = 'tascam-246';
export const CANONICAL_PERMANENT_REFERENCE_MATERIAL_ID = 'case-ref-1982-catsam246-4track';
export const CANONICAL_PERMANENT_REFERENCE_INSTRUMENTS = [
  'Pista 1 · Batería Analógica (Drum Machine)',
  'Pista 2 · Bajo Eléctrico / Analógico',
  'Pista 3 · Piano Eléctrico Rhodes',
  'Pista 4 · Sintetizador Mono Lead',
] as const;

function buildRecordedPhysicalDistribution(
  formatId: CassetteFormatId,
  trackCount: number,
  instrumentLabels?: readonly string[]
): RecordedPhysicalTrackInfo[] {
  const geom = getPhysicalTapeGeometry(formatId);
  return geom.transverseTracks
    .filter((t) => t.role === 'audio' && t.logicalTrackIndex >= 0 && t.logicalTrackIndex < trackCount)
    .map((t) => ({
      trackNumber: t.trackNumber,
      instrumentLabel: instrumentLabels?.[t.logicalTrackIndex] ?? t.label,
      centerMm: t.centerMm,
      widthMm: t.widthMm,
      direction: t.direction,
    }));
}

export type AudioRealtimeBackend = 'uninitialized' | 'audioworklet' | 'scriptprocessor-fallback';

export interface PhysicalInputDescriptor {
  inputChannel: 1 | 2 | 3 | 4 | 5 | 6;
  webAudioChannelIndex: 0 | 1 | 2 | 3 | 4 | 5;
  label: string;
  shortLabel: string;
}

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
  channelCount: number;
  connected: boolean;
  isVirtual?: boolean;
  physicalInputs?: PhysicalInputDescriptor[];
}

/**
 * Removes numeric endpoint prefixes injected by Windows WASAPI / Chromium
 * (e.g. "2- PreSonus AudioBox GO", "Predeterminada - 2- PreSonus AudioBox GO",
 * "Línea (2- PreSonus AudioBox GO)") without altering model specs such as "(2-In / 2-Out)".
 */
export function sanitizeAudioDeviceLabel(rawLabel: string): string {
  let cleaned = (rawLabel ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  cleaned = cleaned.replace(/^\d+\s*[-–.:]\s+(?=\S)/, '');
  cleaned = cleaned.replace(
    /^((?:predeterminad[ao]|default|comunicaciones|communications)\s*[-–:]\s*)\d+\s*[-–.:]\s+(?=\S)/i,
    '$1'
  );
  cleaned = cleaned.replace(/(\(\s*)\d+\s*[-–.:]\s+(?=\S)/g, '$1');

  return cleaned.replace(/\s+/g, ' ').trim();
}

export function buildPhysicalInputDescriptors(
  channelCount: number,
  isVirtual = false
): PhysicalInputDescriptor[] {
  if (isVirtual) {
    return [
      {
        inputChannel: 1,
        webAudioChannelIndex: 0,
        label: 'Sinte interno',
        shortLabel: 'SINTE',
      },
    ];
  }
  const count = Math.max(1, Math.min(6, Math.floor(channelCount || 2)));
  const descriptors: PhysicalInputDescriptor[] = [];
  for (let i = 1; i <= count; i++) {
    const ch = i as 1 | 2 | 3 | 4 | 5 | 6;
    descriptors.push({
      inputChannel: ch,
      webAudioChannelIndex: (ch - 1) as 0 | 1 | 2 | 3 | 4 | 5,
      label: `Entrada física ${ch}`,
      shortLabel: `EF ${ch}`,
    });
  }
  return descriptors;
}

export interface MediaDevicesLike {
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  addEventListener?: (type: 'devicechange', listener: () => void) => void;
  removeEventListener?: (type: 'devicechange', listener: () => void) => void;
}

export interface AudioEngineOptions {
  machineId?: MachineId;
  createAudioContext?: (options?: AudioContextOptions) => AudioContext;
  createWorkletNode?: (ctx: AudioContext, name: string, options?: AudioWorkletNodeOptions) => AudioWorkletNode;
  workletModuleUrl?: string;
  mediaDevices?: MediaDevicesLike;
  performanceProfile?: PerformanceProfileId;
  performanceInstrumentationEnabled?: boolean;
}

export interface RealtimeMixdownStatus {
  readonly recording: boolean;
  readonly durationSeconds: number;
  readonly sampleCount: number;
  readonly hasRecordedTake: boolean;
  readonly startedAtIso?: string | null;
  readonly startMeters?: number;
  readonly currentMeters?: number;
  readonly peakLinear?: number;
  readonly hasClipping?: boolean;
}

export interface OfflineMixdownReadiness {
  readonly ready: boolean;
  readonly blockedReason?: string;
  readonly externalLiveWarnings: string[];
  readonly activeTailSecondsEstimate: number;
  readonly hasRecordedTracks: boolean;
}

export interface EngineUiSnapshot {
  session: Tascam244Session;
  cassette: CassetteState;
  secondaryCassette?: CassetteState | null;
  reelGeometry: ReelGeometry;
  trackSignalActivity: TrackSignalActivityTuple;
  telemetry: KernelTelemetrySnapshot;
  availablePhysicalInputs: number;
  externalSourceMode: 'microphone' | 'test-synth';
  micConnected: boolean;
  micPermissionState: 'granted' | 'prompt' | 'denied' | 'unknown';
  audioInputDevices: AudioInputDeviceInfo[];
  hasEnumeratedAudioDevices: boolean;
  pedalArmed: boolean;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  accessInserts: UniversalProcessorType[];
  universalRouting: UniversalRoutingGraphConfig;
  machineProfile: MachineCapabilityProfile;
  hardwareConfig: PortastudioHardwareConfig;
  signalArchitecture: SignalArchitectureSpec;
  cassetteCompatibility: TapeCompatibilityAnalysis;
  transferAvailability: TransferProcedureAvailability[];
  experimentalLabConfig: ExperimentalLabConfig;
  headCouplerSnapshot: PhysicalHeadCouplerSnapshot | null;
  automation: CaseAutomationState;
  realtimeMixdown: RealtimeMixdownStatus;
  audioBackend: AudioRealtimeBackend;
  deviceSampleRate: number;
  projectSampleRate: number;
  pcmBitDepth: 24;
  workletError: string | null;
  audioInputError: string | null;
  loop: LoopRangeState;
  loopError: string | null;
  availableMaterialMeters: number;
  performanceProfile: PerformanceProfileId;
  performanceInstrumentationEnabled: boolean;
  performanceStats: DspPerformanceStats | null;
}

export type DiagnosticSeverity = 'green' | 'yellow' | 'red';

export type AudioDiagnosticCategory =
  | 'none'
  | 'no-device'
  | 'permission-denied'
  | 'input-silent'
  | 'device-busy'
  | 'device-disconnected'
  | 'audio-engine-error';

export interface AudioOutputDeviceInfo {
  deviceId: string;
  label: string;
}

export interface ChannelConnectionDiagnostic {
  channelIndex: number;
  channelNumber: 1 | 2 | 3 | 4 | 5 | 6;
  inputSelect: ChannelMixerState['inputSelect'];
  assignedDeviceId: string;
  assignedDeviceLabel: string;
  assignedInputChannel: 1 | 2 | 3 | 4 | 5 | 6;
  streamConnected: boolean;
  availableDeviceChannels: number;
  liveSignalPeak: number;
  signalVerified: boolean;
  recArmed: boolean;
  armedTracks: Array<1 | 2 | 3 | 4>;
  monitorEnabled: boolean;
  monitorSource: 'channel' | 'input';
  monitorLevel: number;
  status: DiagnosticSeverity;
  statusText: string;
}

export interface ConnectionDiagnosticsSnapshot {
  machineId: MachineId;
  machineName: string;
  overallStatus: DiagnosticSeverity;
  category: AudioDiagnosticCategory;
  summaryText: string;
  actionHint: string;
  environment: {
    secureContext: boolean;
    permissionsPolicyAllowed: boolean;
    mediaDevicesAvailable: boolean;
    permissionState: 'granted' | 'prompt' | 'denied' | 'unknown';
  };
  audioEngine: {
    backend: AudioRealtimeBackend;
    contextState: AudioContextState | 'uninitialized';
    deviceSampleRate: number;
    projectSampleRate: number;
    pcmBitDepth: 24;
    error: string | null;
    status: DiagnosticSeverity;
    performanceProfile: PerformanceProfileId;
    performanceInstrumentationEnabled: boolean;
    performanceStats: DspPerformanceStats | null;
  };
  detectedInputs: AudioInputDeviceInfo[];
  detectedOutputs: AudioOutputDeviceInfo[];
  hasEnumeratedDevices: boolean;
  micConnected: boolean;
  availablePhysicalInputs: number;
  lastError: string | null;
  channels: ChannelConnectionDiagnostic[];
  outputs: {
    masterFader: number;
    phonesLevel: number;
    auxReturnGain: number;
    monitoringMode: MonitoringMode;
    lineOutStatus: DiagnosticSeverity;
    lineOutNote: string;
    phonesStatus: DiagnosticSeverity;
    phonesNote: string;
    mixdownWavStatus: DiagnosticSeverity;
    mixdownWavNote: string;
  };
}

export interface EngineLiveTelemetry {
  telemetry: KernelTelemetrySnapshot;
  transport: ReturnType<TransportEngine['getSnapshot']>;
  reelGeometry: ReelGeometry;
}

function createInitialTransportSnapshot(): TransportSnapshot {
  return {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
}

function createInitialReelGeometry(): ReelGeometry {
  return {
    supplyRadiusMeters: 0,
    takeUpRadiusMeters: 0,
    supplyAngularVelocityRadPerSec: 0,
    takeUpAngularVelocityRadPerSec: 0,
  };
}

const PRINTED_DEMO_CACHE = new Map<
  string,
  {
    tracks: [Float32Array, Float32Array, Float32Array, Float32Array];
    activity?: TrackSignalActivityTuple;
  }
>();

/**
 * Coordinates real-time Web Audio execution (AudioWorklet primary engine running
 * Tascam244DspKernel at 48 kHz, with isolated ScriptProcessorNode fallback only when
 * AudioWorklet is unavailable or fails), physical TransportEngine, RecordingEngine,
 * immutable source assets, Cassette lifecycle, and Offline 24-bit rendering.
 */
export class AudioEngine {
  private readonly caseHost: PortastudioCase;
  private hardwareConfig: PortastudioHardwareConfig;
  private _machine: Machine;
  public readonly recordingEngine: RecordingEngine;

  public get machine(): Machine {
    return this._machine;
  }

  public getHardwareConfig(): PortastudioHardwareConfig {
    return this.hardwareConfig;
  }

  public getSignalArchitecture(): SignalArchitectureSpec {
    return resolveSignalArchitecture(this.hardwareConfig);
  }

  public validateSignalArchitecture(): SignalArchitectureValidation {
    return validateSessionSignalArchitecture(this.session, this.hardwareConfig);
  }

  public getCaseContainer(): PortastudioCase {
    return this.caseHost;
  }

  private ctx: AudioContext | null = null;
  private initPromise: Promise<AudioContext> | null = null;
  private workletNode: AudioWorkletNode | null = null;
  // Compatibility fallback node ONLY (never allocated or used when AudioWorklet succeeds)
  private fallbackProcessorNode: ScriptProcessorNode | null = null;
  private fallbackInResamplers: StreamingCubicResampler[] | null = null;
  private fallbackOutResamplerL: StreamingCubicResampler | null = null;
  private fallbackOutResamplerR: StreamingCubicResampler | null = null;
  private fallbackInQueue: Float32Array[] | null = null;
  private fallbackInRingReadIdx: number[] | null = null;
  private fallbackInRingCount: number[] | null = null;
  private fallbackResampIn: Float32Array[] | null = null;
  private fallbackOutL: Float32Array | null = null;
  private fallbackOutR: Float32Array | null = null;
  private fallbackLineOutL: Float32Array | null = null;
  private fallbackLineOutR: Float32Array | null = null;
  private fallbackIdentityInputs: Float32Array[] | null = null;
  private fallbackSilentInput: Float32Array | null = null;

  private inputMerger: ChannelMergerNode | null = null;
  private slotInputGains: GainNode[] | null = null;
  private slotAnalysers: AnalyserNode[] | null = null;
  private analyserScratch: Float32Array<ArrayBuffer> | null = null;
  private deviceStreams = new Map<
    string,
    {
      deviceId: string;
      stream: MediaStream;
      source: MediaStreamAudioSourceNode;
      splitter: ChannelSplitterNode | null;
      channelCount: number;
      listedAtConnect: boolean;
    }
  >();
  private deviceStreamTrackCleanups = new Map<string, () => void>();
  private enumeratedAudioDevices: Array<{ deviceId: string; label: string }> = [];
  private enumeratedOutputDevices: Array<{ deviceId: string; label: string }> = [];
  private hasEnumeratedDeviceLabels = false;
  private hasCompletedEnumeration = false;
  private hasEnumeratedZeroInputs = false;
  private micPermissionState: 'granted' | 'prompt' | 'denied' | 'unknown' = 'unknown';
  private deviceChangeHandler: (() => void) | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micSplitter: ChannelSplitterNode | null = null;
  private micInputGain: GainNode | null = null;
  private testSynthGain: GainNode | null = null;

  private audioBackend: AudioRealtimeBackend = 'uninitialized';
  private deviceSampleRate: number = PROJECT_SAMPLE_RATE;
  private hasWorkletTelemetry = false;
  private idleTelemetry: KernelTelemetrySnapshot;
  // Pre-allocated double-buffered live telemetry slots (zero 30 Hz GC, preserves Object.is transitions for React)
  private telemetrySlots: [KernelTelemetrySnapshot, KernelTelemetrySnapshot];
  private activeTelemetrySlot = 0;
  private fallbackTelemetryScratch: KernelTelemetrySnapshot | null = null;
  private fallbackSpectrumWindowScratch: Float32Array | null = null;
  private fallbackPendingSpectrumState: 'active' | 'decay' | 'silent' | null = null;
  private fallbackSpectrumDecayTicks = 0;
  private fallbackSpectrumTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly mainSpectrumAnalyzer = new PostMasterSpectrumAnalyzer(PROJECT_SAMPLE_RATE);
  private readonly computedSpectrumScratch: MasterSpectrumTuple = createIdleMasterSpectrum();
  private readonly transportSlots: [TransportSnapshot, TransportSnapshot] = [
    createInitialTransportSnapshot(),
    createInitialTransportSnapshot(),
  ];
  private activeTransportSlot = 0;
  private readonly reelGeometrySlots: [ReelGeometry, ReelGeometry] = [
    createInitialReelGeometry(),
    createInitialReelGeometry(),
  ];
  private activeReelGeometrySlot = 0;
  private lastReelPositionMeters = Number.NaN;
  private lastReelTotalLengthMeters = Number.NaN;
  private lastReelVelocityMetersPerSec = Number.NaN;
  private lastReelFormatRef: CassetteFormatSpec | null = null;
  private readonly liveTelemetrySlots: [EngineLiveTelemetry, EngineLiveTelemetry];
  private activeLiveTelemetrySlot = 0;
  private workletError: string | null = null;
  private workletErrorCount = 0;
  private audioInputError: string | null = null;
  private audioEngineError: string | null = null;
  private loopError: string | null = null;
  private lastAudioErrorCategory: AudioDiagnosticCategory = 'none';
  private signalObservedPerChannel: boolean[] = [false, false, false, false, false, false];
  private lastSignalPeakPerChannel: number[] = [0, 0, 0, 0, 0, 0];
  private pendingTapeSyncResolvers = new Map<string, () => void>();
  private readonly options: AudioEngineOptions;
  private readonly immutableSources = new Map<string, ImmutableSourceAsset>();
  private performanceProfileState: PerformanceProfileId = DEFAULT_PERFORMANCE_PROFILE;
  private performanceInstrumentationEnabled = false;
  private hasPerfStats = false;
  private readonly perfStatsSlot: DspPerformanceStats;
  private readonly fallbackPerfTracker: PerformanceInstrumentationTracker;

  private session: Tascam244Session;
  private cassette: CassetteState;
  private tape: SparseTapeMedium;
  private secondaryCassette: CassetteState | null = null;
  private secondaryTape: SparseTapeMedium | null = null;
  private transport: TransportEngine;
  // Lazily created ONLY when ScriptProcessorNode fallback is activated (never duplicated under AudioWorklet)
  private kernel: Tascam244DspKernel | null = null;

  private availablePhysicalInputs = 2;
  private externalSourceMode: 'microphone' | 'test-synth' = 'microphone';
  private activeRecordStartMeters: number | null = null;
  private activeRecordTracks: Array<0 | 1 | 2 | 3> = [];
  private activeFostexLiveTrackStartMeters: [number | null, number | null, number | null, number | null] = [
    null,
    null,
    null,
    null,
  ];
  private activeYamahaLiveTrackStartMeters: [number | null, number | null, number | null, number | null] = [
    null,
    null,
    null,
    null,
  ];
  private activeRecordGen = 1;
  private lastShuttleMeters = 0;
  private auxReturnGainState = 0;
  private auxLoopbackState = false;
  private phonesLevelState = 0;
  private accessInsertsState: UniversalProcessorType[] = [
    'bypass',
    'bypass',
    'bypass',
    'bypass',
    'bypass',
    'bypass',
  ];
  private trackSignalActivity: TrackSignalActivityTuple = EMPTY_TRACK_SIGNAL_ACTIVITY;
  private lastLiveTapeSyncMs = 0;
  private lastLiveSecondaryTapeSyncMs = 0;
  private workletTapeEpoch: { primary: number; secondary: number } = { primary: 1, secondary: 1 };
  private workletTransportSeq = 0;
  private lastTelemetryAudioCtxTimeSec: number | null = null;
  private lastTelemetryPosMeters = 0;
  private lastTelemetryVelocityMps = 0;
  private lastTelemetryTransportState: TransportSnapshot['state'] = 'STOP';
  private readonly activeLatchedValues = new Map<AutomationTargetKey, number>();
  private readonly workletSyncTrackers: {
    primary: {
      contiguousSeq: number;
      receivedOutOfOrderSeqs: Set<number>;
      lastAppliedSeqByTrack: [Map<number, number>, Map<number, number>, Map<number, number>, Map<number, number>];
    };
    secondary: {
      contiguousSeq: number;
      receivedOutOfOrderSeqs: Set<number>;
      lastAppliedSeqByTrack: [Map<number, number>, Map<number, number>, Map<number, number>, Map<number, number>];
    };
  } = {
    primary: {
      contiguousSeq: 0,
      receivedOutOfOrderSeqs: new Set<number>(),
      lastAppliedSeqByTrack: [new Map(), new Map(), new Map(), new Map()],
    },
    secondary: {
      contiguousSeq: 0,
      receivedOutOfOrderSeqs: new Set<number>(),
      lastAppliedSeqByTrack: [new Map(), new Map(), new Map(), new Map()],
    },
  };
  private inspectedReelTapeSlotId: string | null = null;
  private experimentalLabConfig: ExperimentalLabConfig = DEFAULT_EXPERIMENTAL_LAB_CONFIG;
  private readonly previewHeadCoupler = new PhysicalTapeHeadCoupler(PROJECT_SAMPLE_RATE);
  private realtimeMixdownRecording = false;
  private realtimeMixdownLeftChunks: Float32Array[] = [];
  private realtimeMixdownRightChunks: Float32Array[] = [];
  private realtimeMixdownSampleCount = 0;
  private hasRealtimeMixdownTake = false;
  private realtimeMixdownStartedAtIso: string | null = null;
  private realtimeMixdownStartMeters = 0;
  private realtimeMixdownEndMeters = 0;
  private realtimeMixdownPeakLinear = 0;
  private realtimeMixdownHasClipping = false;

  private onUpdate?: () => void;
  private readonly liveTelemetryListeners = new Set<(live: EngineLiveTelemetry) => void>();

  constructor(onUpdate?: () => void, options: AudioEngineOptions = {}) {
    this.onUpdate = onUpdate;
    this.options = options;
    const sampleRate = PROJECT_SAMPLE_RATE;

    this.performanceProfileState = options.performanceProfile
      ? resolvePerformanceProfile(options.performanceProfile).id
      : DEFAULT_PERFORMANCE_PROFILE;
    this.performanceInstrumentationEnabled = Boolean(options.performanceInstrumentationEnabled);
    this.perfStatsSlot = createInitialPerformanceStats(
      sampleRate,
      this.performanceProfileState,
      this.performanceInstrumentationEnabled
    );
    this.fallbackPerfTracker = new PerformanceInstrumentationTracker(
      sampleRate,
      this.performanceProfileState,
      this.performanceInstrumentationEnabled
    );

    this.caseHost = new PortastudioCase(options.machineId);
    const resolved = this.caseHost.resolveMachine(options.machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine = new RecordingEngine(this.hardwareConfig);

    const chCount = this.hardwareConfig.controls.channelCount;
    this.idleTelemetry = createIdleTelemetrySnapshot(chCount);
    this.telemetrySlots = [
      createIdleTelemetrySnapshot(chCount),
      createIdleTelemetrySnapshot(chCount),
    ];

    this.cassette = createCassetteState({
      id: 'cas-demo-1982',
      label: 'SESIÓN 1982 · TDK SA',
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });

    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      sampleRate,
      this.hardwareConfig.controls.trackCount
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      const secBase = createCassetteState({
        id: 'cas-sec-initial',
        label: 'MASTER ESTÉREO · XA-5500',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      this.secondaryCassette = {
        ...secBase,
        format: 'conventional-stereo-cassette',
        originMachineId: this.hardwareConfig.identity.machineId,
        totalLengthMeters: 85.725,
        durationMinutes: 30,
      };
      this.secondaryTape = new SparseTapeMedium(85.725, 0.047625, sampleRate, 2);
    }
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.session = createInitialSessionForMachine({
      id: 'sess-initial-244',
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate,
      title: 'Sesión Demo 1982',
    });

    this.transport.fillSnapshot(this.transportSlots[0]);
    this.transport.fillSnapshot(this.transportSlots[1]);
    fillReelGeometry(
      this.reelGeometrySlots[0],
      this.transportSlots[0].positionMeters,
      this.cassette.totalLengthMeters,
      this.transportSlots[0].linearVelocityMetersPerSec,
      this.hardwareConfig.cassette.defaultFormatSpec
    );
    fillReelGeometry(
      this.reelGeometrySlots[1],
      this.transportSlots[0].positionMeters,
      this.cassette.totalLengthMeters,
      this.transportSlots[0].linearVelocityMetersPerSec,
      this.hardwareConfig.cassette.defaultFormatSpec
    );
    this.lastReelPositionMeters = this.transportSlots[0].positionMeters;
    this.lastReelTotalLengthMeters = this.cassette.totalLengthMeters;
    this.lastReelVelocityMetersPerSec = this.transportSlots[0].linearVelocityMetersPerSec;
    this.lastReelFormatRef = this.hardwareConfig.cassette.defaultFormatSpec;
    this.liveTelemetrySlots = [
      {
        telemetry: this.idleTelemetry,
        transport: this.transportSlots[0],
        reelGeometry: this.reelGeometrySlots[0],
      },
      {
        telemetry: this.idleTelemetry,
        transport: this.transportSlots[0],
        reelGeometry: this.reelGeometrySlots[0],
      },
    ];

    this.seedDemoCassetteContent();
    this.session.automation = sanitizeCaseAutomationState(
      this.session.automation,
      this.getAutomationContext()
    );
    this.syncPreviewHeadCoupler();
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase();

    const md = this.getMediaDevicesApi();
    if (md?.enumerateDevices) {
      void this.refreshAudioInputDevices();
    }
    if (md?.addEventListener) {
      this.deviceChangeHandler = () => {
        void this.refreshAudioInputDevices();
      };
      md.addEventListener('devicechange', this.deviceChangeHandler);
    }
  }

  private resizeTelemetryBuffersForActiveMachine(): void {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (this.idleTelemetry.channelMeters.length === chCount) return;
    this.idleTelemetry = createIdleTelemetrySnapshot(chCount);
    this.telemetrySlots = [
      createIdleTelemetrySnapshot(chCount),
      createIdleTelemetrySnapshot(chCount),
    ];
    this.activeTelemetrySlot = 0;
    this.fallbackTelemetryScratch = null;
    this.liveTelemetrySlots[0].telemetry = this.idleTelemetry;
    this.liveTelemetrySlots[1].telemetry = this.idleTelemetry;
  }

  private getActiveNominalSpeedMetersPerSec(): number {
    if (this.hardwareConfig.controls.hasDualTapeSpeed && this.transport.getTapeSpeedIps() === 1.875) {
      return 0.047625;
    }
    return this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec;
  }

  private syncCassetteDurationForActiveSpeed(): void {
    if (this.cassette.isPermanentReference) return;
    const speed = Math.max(1e-6, this.getActiveNominalSpeedMetersPerSec());
    const nextMin = this.cassette.totalLengthMeters / (speed * 60);
    if (Math.abs(this.cassette.durationMinutes - nextMin) > 1e-4) {
      this.cassette = {
        ...this.cassette,
        durationMinutes: nextMin,
      };
    }
  }

  private persistCurrentWorkspaceToCase(): void {
    this.session.transport = this.transport.getSnapshot();
    this.session.auxReturnGain = this.auxReturnGainState;
    this.session.auxLoopback = this.auxLoopbackState;
    this.session.phonesLevel = this.phonesLevelState;
    this.caseHost.saveWorkspace({
      machineId: this.hardwareConfig.identity.machineId,
      hardwareConfig: this.hardwareConfig,
      machine: this._machine,
      cassette: this.cassette,
      tape: this.tape,
      ...(this.secondaryCassette && this.secondaryTape
        ? {
            secondaryCassette: this.secondaryCassette,
            secondaryTape: this.secondaryTape,
          }
        : {}),
      session: this.session,
      transportSnapshot: this.session.transport,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      availablePhysicalInputs: this.availablePhysicalInputs,
      externalSourceMode: this.externalSourceMode,
      immutableSources: this.immutableSources,
    });
  }

  private isDbxActiveForTrack(trackIndex?: number): boolean {
    if (
      this.hardwareConfig.noiseReduction.system !== 'dbx-type-ii' ||
      !this.session.mixer.dbxGlobalEnabled
    ) {
      return false;
    }
    if (trackIndex === undefined) return true;
    const t12 = this.session.mixer.dbxTracks12Enabled ?? true;
    const t34 = this.session.mixer.dbxTracks34Enabled ?? true;
    const t4Sync = Boolean(this.session.mixer.dbxTrack4SyncBypass);
    if (trackIndex <= 1) return t12;
    if (trackIndex === 2) return t34;
    if (trackIndex === 3) return t34 && !t4Sync;
    return false;
  }

  private getYamahaTrackDolbyMode(trackIndex?: number): Mt44DolbyMode {
    const ext = this.getYamahaMt44Extension();
    const idx = Math.max(0, Math.min(3, trackIndex ?? 0));
    return ext.mt44.tracks[idx]?.dolbyMode ?? 'off';
  }

  private createActiveRecordNrEncoder(trackIndex?: number): { processSample: (x: number) => number } | null {
    if (this.isDbxActiveForTrack(trackIndex)) {
      return new DbxTypeIIEncoder(this.session.sampleRate);
    }
    if (this.hardwareConfig.noiseReduction.system === 'dolby-b-c') {
      const mode = this.getYamahaTrackDolbyMode(trackIndex);
      if (mode === 'off') return null;
      const ch = new Mt44DolbyNe652Channel(this.session.sampleRate);
      ch.setMode(mode);
      return { processSample: (x: number) => ch.processEncodeSample(x) };
    }
    if (
      this.hardwareConfig.noiseReduction.system === 'dolby-c' &&
      !this.session.mixer.dolbyCServiceBypass
    ) {
      return new DolbyCEncoder(this.session.sampleRate);
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      return this.getClarion5500Extension().xd5500.dolbyBEnabled
        ? new DolbyBEncoder(this.session.sampleRate)
        : null;
    }
    if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      return this.getFostexX15Extension().dolbyBEnabled
        ? new DolbyBEncoder(this.session.sampleRate, FOSTEX_X15_DOLBY_B_CONFIG)
        : null;
    }
    if (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    ) {
      return new DolbyBEncoder(this.session.sampleRate);
    }
    return null;
  }

  private seedDemoCassetteContent(): void {
    const sampleRate = this.session.sampleRate;
    const stems = generateDemoFourTrackSession(sampleRate);

    const endMeters = nominalSecondsToMeters(
      stems[0].length / sampleRate,
      this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec
    );
    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const clarionDolbyB = isClarion ? this.getClarion5500Extension().xd5500.dolbyBEnabled : false;
    const x15DolbyB = isFostexX15 ? this.getFostexX15Extension().dolbyBEnabled : false;
    const yamahaDolbyModes: [Mt44DolbyMode, Mt44DolbyMode, Mt44DolbyMode, Mt44DolbyMode] = isYamaha
      ? [
          this.getYamahaTrackDolbyMode(0),
          this.getYamahaTrackDolbyMode(1),
          this.getYamahaTrackDolbyMode(2),
          this.getYamahaTrackDolbyMode(3),
        ]
      : ['off', 'off', 'off', 'off'];
    const useDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled;
    const useDolby =
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      (isClarion
        ? clarionDolbyB
        : isFostexX15
        ? x15DolbyB
        : this.hardwareConfig.noiseReduction.enabledByDefault);
    const useDolbyC =
      this.hardwareConfig.noiseReduction.system === 'dolby-c' &&
      !this.session.mixer.dolbyCServiceBypass;

    const ts = this.hardwareConfig.tapeStage;
    const cacheKey = [
      isYamaha ? 'yamaha-mt44' : isClarion ? 'clarion-5500' : isFostexX15 ? 'fostex-x15' : 'std',
      sampleRate,
      this.cassette.formulationId,
      useDbx ? 1 : 0,
      useDolby ? 1 : 0,
      useDolbyC ? 1 : 0,
      isYamaha ? yamahaDolbyModes.join(',') : '',
      this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec,
      ts?.hfSplitterHz.value ?? 'def',
      ts?.playbackEqCornerHz.value ?? 'def',
      ts?.playbackEqShelfDb.value ?? 'def',
      ts?.solDriveScale.value ?? 'def',
      ts?.noiseScale.value ?? 'def',
      ts?.hysteresisMemory?.value ?? 0,
      ts?.imModulationDepth?.value ?? 0,
    ].join('|');

    let cached = PRINTED_DEMO_CACHE.get(cacheKey);
    if (!cached) {
      const printed: [Float32Array, Float32Array, Float32Array, Float32Array] = [
        new Float32Array(stems[0].length),
        new Float32Array(stems[1].length),
        new Float32Array(stems[2].length),
        new Float32Array(stems[3].length),
      ];
      for (let ch = 0; ch < 4; ch++) {
        const encoder = this.createActiveRecordNrEncoder(ch);
        const mtTape = isYamaha ? new Mt44MagneticTapeChannel(sampleRate, ch) : null;
        if (mtTape) {
          mtTape.configureCassetteProfile(this.cassette.formulationId, 0.5, 1.0);
        }
        const tapeStage = isYamaha ? null : new MagneticTapeStage(sampleRate, ts, ch);
        tapeStage?.configure(
          this.cassette.formulationId,
          0.5,
          1.0,
          isClarion || isFostexX15 ? 70 : undefined
        );
        if (isFostexX15) {
          tapeStage?.setTapeSpeedRatio(0.5);
        }

        const src = stems[ch];
        const dst = printed[ch];
        for (let i = 0; i < src.length; i++) {
          // Scale demo stems into 0 VU nominal (0.1) -> optional NR encode -> print onto tape
          const nominalSample = src[i] * NOMINAL_0VU_INTERNAL;
          const encoded = encoder ? encoder.processSample(nominalSample) : nominalSample;
          dst[i] = mtTape
            ? mtTape.processRecordSample(encoded, false)
            : tapeStage!.processRecordSample(encoded);
        }
      }
      cached = { tracks: printed };
      PRINTED_DEMO_CACHE.set(cacheKey, cached);
    }

    for (let ch = 0; ch < 4; ch++) {
      this.tape.writeBlock(ch, 0, cached.tracks[ch], cached.tracks[ch].length);

      this.recordingEngine.commitRecordedRegion({
        session: this.session,
        cassette: this.cassette,
        trackIndex: ch as 0 | 1 | 2 | 3,
        startMeters: 0,
        endMeters,
        generation: 1,
        recordingLevel: 0,
        dbxEnabled: useDbx,
        nrMode: isYamaha
          ? yamahaDolbyModes[ch]
          : isClarion
          ? clarionDolbyB
            ? 'dolby-b'
            : 'off'
          : isFostexX15
          ? x15DolbyB
            ? 'dolby-b'
            : 'off'
          : undefined,
        eraseState: 'clean',
        operationType: 'record',
      });

      if (ch < this.session.mixer.channels.length) {
        this.session.mixer.channels[ch] = {
          ...this.session.mixer.channels[ch],
          inputSelect: 'tape',
          trimDb: 0,
          eqLowMidGainDb: 0,
          eqMidHighGainDb: 0,
          auxMode: this.hardwareConfig.controls.hasChannelBus12Off34Switch ? 'post' : 'off',
          auxGain: 0,
          auxPan: 0,
          fader: 0,
          pan: 0,
          busAssignGroup: 'off',
          directOutToRecordIn: false,
          monmixLevel: 0,
          tapeCueGain: 0,
          tapeCuePan: 0,
        };
      }
    }

    if (isYamaha) {
      this.syncYamahaRecordedRegionsFromSession();
      this.syncSessionMixerFromYamahaMt44Extension(this.getYamahaMt44Extension(), false);
    } else if (isFostexX15) {
      this.syncSessionMixerFromFostexX15Extension(this.getFostexX15Extension(), false);
    }

    const anyYamahaDolbyC = isYamaha && yamahaDolbyModes.some((m) => m === 'dolby-c');
    const anyYamahaDolbyB = isYamaha && yamahaDolbyModes.some((m) => m === 'dolby-b');

    // Clear seed history clutter so session starts clean
    this.session.history = [
      {
        id: 'op-init-demo',
        timestampIso: new Date().toISOString(),
        type: 'insert-cassette',
        detail: isYamaha
          ? anyYamahaDolbyC
            ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby C) insertado.'
            : anyYamahaDolbyB
            ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby B) insertado.'
            : 'Cassette TDK SA C-60 (4 pistas grabadas sin Dolby) insertado.'
          : useDbx
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con DBX) insertado.'
          : useDolbyC
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby C Type II) insertado.'
          : useDolby
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby B) insertado.'
          : 'Cassette TDK SA C-60 (4 pistas grabadas sin NR) insertado.',
      },
    ];

    const resolvedNr =
      isYamaha
        ? yamahaDolbyModes.find((m) => m !== 'off') ?? 'none'
        : useDbx
        ? 'dbx-type-ii'
        : useDolbyC
        ? 'dolby-c'
        : useDolby
        ? 'dolby-b'
        : 'none';
    this.cassette = {
      ...this.cassette,
      referenceMaterialId: 'case-demo-1982-4track',
      recordedSpeedIps: this.hardwareConfig.tapeSpeed.nominalSpeedIps,
      recordedSpeedMetersPerSec: this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      recordedOrientation: this.hardwareConfig.cassette.defaultFormatSpec.unidirectional
        ? 'unidirectional-forward'
        : 'bidirectional',
      recordedPhysicalDistribution: buildRecordedPhysicalDistribution(
        this.cassette.format,
        this.hardwareConfig.controls.trackCount,
        CANONICAL_PERMANENT_REFERENCE_INSTRUMENTS
      ),
      recordedNrSystem: resolvedNr,
      recordedEqMicroseconds: this.hardwareConfig.heads.tapeEqMicroseconds.value,
      recordedAzimuthDeg: this.cassette.recordedAzimuthDeg ?? 0,
      recordedTrackCount: this.hardwareConfig.controls.trackCount,
      recordedFormulationId: this.cassette.formulationId,
      recordedBiasTrim: 0.5,
      recordedCalibrationTrimDb: 0,
      sourceMachineLabel: this.hardwareConfig.identity.shortName,
    };

    if (!cached.activity) {
      this.recomputeTrackSignalActivity();
      cached.activity = this.trackSignalActivity.map((segs) =>
        segs.map((s) => ({ ...s }))
      ) as TrackSignalActivityTuple;
    } else {
      this.trackSignalActivity = cached.activity.map((segs) =>
        segs.map((s) => ({ ...s }))
      ) as TrackSignalActivityTuple;
    }
  }

  private recomputeTrackSignalActivity(): void {
    const readSpeed =
      this.cassette.recordedSpeedMetersPerSec ??
      getPhysicalTapeGeometry(this.cassette.format).nominalSpeedCmPerSec / 100;
    this.trackSignalActivity = analyzeTapeSignalActivity({
      tape: this.tape,
      nominalSpeedMetersPerSec: readSpeed,
      sampleRate: this.session.sampleRate,
      tracks: this.session.tracks,
    });
  }

  private ensureUniversalRouting(): UniversalRoutingGraphConfig {
    if (!this.session.universalRouting) {
      this.session.universalRouting = createDefaultUniversalRoutingConfig(
        this.machine.capabilities
      );
    } else {
      ensureThreeChannelInsertSlots(this.session.universalRouting, this.machine.capabilities);
    }
    return this.session.universalRouting;
  }

  private syncAccessStateFromRouting(): void {
    const routing = this.ensureUniversalRouting();
    const chCount = this.hardwareConfig.controls.channelCount;
    for (let i = 0; i < 6; i++) {
      if (i >= chCount) {
        this.accessInsertsState[i] = 'bypass';
        continue;
      }
      const chNum = i + 1;
      const conn = routing.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-preamp`
      );
      let activeType: UniversalProcessorType = 'bypass';
      if (conn && conn.enabled && !conn.chainBypassed && conn.processorSlotIds?.length) {
        for (const sid of conn.processorSlotIds) {
          const slot = routing.processorSlots.find((s) => s.id === sid);
          if (slot && !slot.bypassed && slot.processorType !== 'bypass') {
            activeType = slot.processorType;
            break;
          }
        }
      } else {
        const legacySlot = routing.processorSlots.find((s) => s.id === `slot-ch${chNum}-access`);
        if (legacySlot && !legacySlot.bypassed) {
          activeType = legacySlot.processorType;
        }
      }
      this.accessInsertsState[i] = activeType;
    }
  }

  public subscribeLiveTelemetry(cb: (live: EngineLiveTelemetry) => void): () => void {
    this.liveTelemetryListeners.add(cb);
    return () => {
      this.liveTelemetryListeners.delete(cb);
    };
  }

  private resetCachedLiveTelemetry(): void {
    this.hasWorkletTelemetry = false;
    this.lastReelFormatRef = null;
    this.mainSpectrumAnalyzer.reset();
    this.computedSpectrumScratch.fill(0);
    this.fallbackPendingSpectrumState = null;
    this.fallbackSpectrumDecayTicks = 0;
    if (this.fallbackSpectrumTimer !== null) {
      clearTimeout(this.fallbackSpectrumTimer);
      this.fallbackSpectrumTimer = null;
    }
  }

  private commitTelemetrySnapshot(
    src: KernelTelemetrySnapshot,
    spectrumOverride?: ReadonlyArray<number>
  ): KernelTelemetrySnapshot {
    const cur = this.telemetrySlots[this.activeTelemetrySlot];
    if (telemetrySnapshotsEqual(cur, src, spectrumOverride)) {
      return cur;
    }
    const nextIdx = 1 - this.activeTelemetrySlot;
    const next = this.telemetrySlots[nextIdx];
    copyTelemetrySnapshot(next, src, spectrumOverride);
    this.activeTelemetrySlot = nextIdx;
    return next;
  }

  private syncTransportSlot(): TransportSnapshot {
    const cur = this.transportSlots[this.activeTransportSlot];
    if (this.transport.equalsSnapshot(cur)) {
      return cur;
    }
    const nextIdx = 1 - this.activeTransportSlot;
    const next = this.transportSlots[nextIdx];
    this.transport.fillSnapshot(next);
    this.activeTransportSlot = nextIdx;
    return next;
  }

  private syncReelGeometrySlot(tSnap: TransportSnapshot): ReelGeometry {
    const cur = this.reelGeometrySlots[this.activeReelGeometrySlot];
    const totalLen = this.cassette.totalLengthMeters;
    const fmt = this.hardwareConfig.cassette.defaultFormatSpec;
    if (
      this.lastReelFormatRef === fmt &&
      this.lastReelTotalLengthMeters === totalLen &&
      this.lastReelPositionMeters === tSnap.positionMeters &&
      this.lastReelVelocityMetersPerSec === tSnap.linearVelocityMetersPerSec
    ) {
      return cur;
    }
    const nextIdx = 1 - this.activeReelGeometrySlot;
    const next = this.reelGeometrySlots[nextIdx];
    fillReelGeometry(
      next,
      tSnap.positionMeters,
      totalLen,
      tSnap.linearVelocityMetersPerSec,
      fmt
    );
    this.lastReelFormatRef = fmt;
    this.lastReelTotalLengthMeters = totalLen;
    this.lastReelPositionMeters = tSnap.positionMeters;
    this.lastReelVelocityMetersPerSec = tSnap.linearVelocityMetersPerSec;
    if (
      cur.supplyRadiusMeters === next.supplyRadiusMeters &&
      cur.takeUpRadiusMeters === next.takeUpRadiusMeters &&
      cur.supplyAngularVelocityRadPerSec === next.supplyAngularVelocityRadPerSec &&
      cur.takeUpAngularVelocityRadPerSec === next.takeUpAngularVelocityRadPerSec
    ) {
      return cur;
    }
    this.activeReelGeometrySlot = nextIdx;
    return next;
  }

  private hasActiveFallbackSpectrum(): boolean {
    for (let i = 0; i < this.computedSpectrumScratch.length; i++) {
      if (this.computedSpectrumScratch[i] > 0) return true;
    }
    return false;
  }

  private flushPendingFallbackSpectrumFft(): void {
    const pending = this.fallbackPendingSpectrumState;
    if (!pending) return;
    this.fallbackPendingSpectrumState = null;
    if (pending === 'active' && this.fallbackSpectrumWindowScratch) {
      this.mainSpectrumAnalyzer.computeBandsFromLinearWindow(
        this.fallbackSpectrumWindowScratch,
        this.computedSpectrumScratch
      );
    } else if (pending === 'decay') {
      this.mainSpectrumAnalyzer.decayBandsOnly(this.computedSpectrumScratch);
    } else {
      this.mainSpectrumAnalyzer.reset();
      this.computedSpectrumScratch.fill(0);
    }
  }

  private scheduleFallbackSpectrumFft(): void {
    if (this.fallbackSpectrumTimer !== null) return;
    this.fallbackSpectrumTimer = setTimeout(() => {
      this.fallbackSpectrumTimer = null;
      if (this.audioBackend !== 'scriptprocessor-fallback' || !this.kernel) return;
      if (this.fallbackPendingSpectrumState === null) return;
      this.emitLiveTelemetry();
    }, 0);
  }

  private collectFallbackLiveTelemetryOnAudioThread(): EngineLiveTelemetry {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (this.kernel) {
      if (!this.fallbackTelemetryScratch || this.fallbackTelemetryScratch.channelMeters.length !== chCount) {
        this.fallbackTelemetryScratch = createIdleTelemetrySnapshot(chCount);
      }
      this.kernel.fillTelemetrySnapshot(this.fallbackTelemetryScratch, true);
      if (!this.fallbackSpectrumWindowScratch) {
        this.fallbackSpectrumWindowScratch = new Float32Array(SPECTRUM_FFT_SIZE);
      }
      const capState = this.kernel.captureMasterSpectrumWindow(this.fallbackSpectrumWindowScratch);
      if (capState === 'active') {
        this.fallbackSpectrumDecayTicks = 14;
        this.fallbackPendingSpectrumState = 'active';
        this.scheduleFallbackSpectrumFft();
      } else if (this.fallbackSpectrumDecayTicks > 0) {
        this.fallbackSpectrumDecayTicks -= 1;
        this.fallbackPendingSpectrumState = 'decay';
        this.scheduleFallbackSpectrumFft();
      } else if (this.fallbackPendingSpectrumState !== null || this.hasActiveFallbackSpectrum()) {
        this.fallbackPendingSpectrumState = 'silent';
        this.scheduleFallbackSpectrumFft();
      }
      const telemetry = this.commitTelemetrySnapshot(
        this.fallbackTelemetryScratch,
        this.computedSpectrumScratch
      );
      const transport = this.syncTransportSlot();
      const reelGeometry = this.syncReelGeometrySlot(transport);
      const curLive = this.liveTelemetrySlots[this.activeLiveTelemetrySlot];
      if (
        curLive.telemetry === telemetry &&
        curLive.transport === transport &&
        curLive.reelGeometry === reelGeometry
      ) {
        return curLive;
      }
      const nextIdx = 1 - this.activeLiveTelemetrySlot;
      const nextLive = this.liveTelemetrySlots[nextIdx];
      nextLive.telemetry = telemetry;
      nextLive.transport = transport;
      nextLive.reelGeometry = reelGeometry;
      this.activeLiveTelemetrySlot = nextIdx;
      return nextLive;
    }
    return this.getLiveTelemetry();
  }

  private getActiveTelemetrySnapshot(): KernelTelemetrySnapshot {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (this.audioBackend === 'audioworklet' && this.hasWorkletTelemetry) {
      return this.telemetrySlots[this.activeTelemetrySlot];
    }
    if (this.kernel) {
      if (!this.fallbackTelemetryScratch || this.fallbackTelemetryScratch.channelMeters.length !== chCount) {
        this.fallbackTelemetryScratch = createIdleTelemetrySnapshot(chCount);
      }
      this.kernel.fillTelemetrySnapshot(this.fallbackTelemetryScratch, true);
      if (!this.fallbackSpectrumWindowScratch) {
        this.fallbackSpectrumWindowScratch = new Float32Array(SPECTRUM_FFT_SIZE);
      }
      if (this.fallbackPendingSpectrumState !== null) {
        this.flushPendingFallbackSpectrumFft();
      } else {
        const capState = this.kernel.captureMasterSpectrumWindow(this.fallbackSpectrumWindowScratch);
        if (capState === 'active') {
          this.fallbackSpectrumDecayTicks = 14;
          this.mainSpectrumAnalyzer.computeBandsFromLinearWindow(
            this.fallbackSpectrumWindowScratch,
            this.computedSpectrumScratch
          );
        } else if (this.fallbackSpectrumDecayTicks > 0) {
          this.fallbackSpectrumDecayTicks -= 1;
          this.mainSpectrumAnalyzer.decayBandsOnly(this.computedSpectrumScratch);
        } else if (this.hasActiveFallbackSpectrum()) {
          this.mainSpectrumAnalyzer.reset();
          this.computedSpectrumScratch.fill(0);
        }
      }
      return this.commitTelemetrySnapshot(this.fallbackTelemetryScratch, this.computedSpectrumScratch);
    }
    return this.idleTelemetry;
  }

  public getLiveTelemetry(): EngineLiveTelemetry {
    const transport = this.syncTransportSlot();
    const telemetry = this.getActiveTelemetrySnapshot();
    const reelGeometry = this.syncReelGeometrySlot(transport);
    const curLive = this.liveTelemetrySlots[this.activeLiveTelemetrySlot];
    if (
      curLive.telemetry === telemetry &&
      curLive.transport === transport &&
      curLive.reelGeometry === reelGeometry
    ) {
      return curLive;
    }
    const nextIdx = 1 - this.activeLiveTelemetrySlot;
    const nextLive = this.liveTelemetrySlots[nextIdx];
    nextLive.telemetry = telemetry;
    nextLive.transport = transport;
    nextLive.reelGeometry = reelGeometry;
    this.activeLiveTelemetrySlot = nextIdx;
    return nextLive;
  }

  private emitLiveTelemetry(): void {
    if (this.liveTelemetryListeners.size === 0) return;
    const payload = this.getLiveTelemetry();
    for (const cb of this.liveTelemetryListeners) {
      cb(payload);
    }
  }

  private notifyAllListeners(): void {
    this.onUpdate?.();
    this.emitLiveTelemetry();
  }

  private resetWorkletDeckSyncState(deck: 'primary' | 'secondary'): void {
    const tracker = this.workletSyncTrackers[deck];
    tracker.contiguousSeq = 0;
    tracker.receivedOutOfOrderSeqs.clear();
    for (let t = 0; t < 4; t++) {
      tracker.lastAppliedSeqByTrack[t].clear();
    }
  }

  private postWorkletMessage(msg: WorkletInboundMessage): void {
    if (this.workletNode && this.audioBackend === 'audioworklet') {
      if (
        msg.type === 'play' ||
        msg.type === 'stop' ||
        msg.type === 'pause' ||
        msg.type === 'record' ||
        msg.type === 'recordReady' ||
        msg.type === 'rewind' ||
        msg.type === 'fastForward' ||
        msg.type === 'zeroReturn' ||
        msg.type === 'searchMemory' ||
        msg.type === 'punchOutToPlay' ||
        msg.type === 'restoreTransport' ||
        msg.type === 'setMachine' ||
        msg.type === 'initState'
      ) {
        if (msg.transportSeq === undefined) {
          this.workletTransportSeq += 1;
          msg.transportSeq = this.workletTransportSeq;
        } else if (msg.transportSeq > this.workletTransportSeq) {
          this.workletTransportSeq = msg.transportSeq;
        }
      }
      try {
        const transfers: ArrayBuffer[] = [];
        if (msg.type === 'initState' || msg.type === 'loadTapeChunks') {
          if (msg.binaryChunks && msg.binaryChunks.length > 0) {
            for (let i = 0; i < msg.binaryChunks.length; i++) {
              const buf = msg.binaryChunks[i].data;
              if (buf.byteLength > 0) {
                transfers.push(buf.buffer as ArrayBuffer);
              }
            }
          }
          if (
            msg.type === 'initState' &&
            msg.secondaryCassette?.binaryChunks &&
            msg.secondaryCassette.binaryChunks.length > 0
          ) {
            for (let i = 0; i < msg.secondaryCassette.binaryChunks.length; i++) {
              const buf = msg.secondaryCassette.binaryChunks[i].data;
              if (buf.byteLength > 0) {
                transfers.push(buf.buffer as ArrayBuffer);
              }
            }
          }
        }
        if (transfers.length > 0) {
          this.workletNode.port.postMessage(msg, transfers);
        } else {
          this.workletNode.port.postMessage(msg);
        }
      } catch {
        // Ignore postMessage on detached port during teardown
      }
    }
  }

  private extractBinaryChunksForWorklet(
    trackIndices?: readonly number[],
    sourceTape: SparseTapeMedium = this.tape,
    deck: 'primary' | 'secondary' = 'primary'
  ): WorkletTapeChunk[] {
    const out: WorkletTapeChunk[] = [];
    const tracks = trackIndices ?? (deck === 'secondary' ? [0, 1] : [0, 1, 2, 3]);
    for (let k = 0; k < tracks.length; k++) {
      const t = tracks[k];
      if (t < 0 || t > 3) continue;
      for (const chunkId of sourceTape.getAllocatedChunkIds(t)) {
        const start = chunkId * TAPE_CHUNK_SAMPLES;
        const len = Math.min(TAPE_CHUNK_SAMPLES, sourceTape.totalSamplesPerTrack - start);
        if (len <= 0) continue;
        const data = new Float32Array(len);
        sourceTape.readBlock(t, start, data, len);
        out.push({ trackIndex: t, chunkId, data, deck });
      }
    }
    return out;
  }

  private buildInitStateMessage(
    includeTapeChunks = true,
    preserveTape = false
  ): Extract<WorkletInboundMessage, { type: 'initState' }> {
    const includeSecondary =
      includeTapeChunks &&
      this.hardwareConfig.controls.hasSecondaryStereoDeck &&
      this.secondaryCassette &&
      this.secondaryTape;
    if (!preserveTape) {
      this.workletTapeEpoch.primary += 1;
      this.resetWorkletDeckSyncState('primary');
      if (includeSecondary) {
        this.workletTapeEpoch.secondary += 1;
        this.resetWorkletDeckSyncState('secondary');
      }
    }
    return {
      type: 'initState',
      machineId: this.hardwareConfig.identity.machineId,
      totalLengthMeters: this.cassette.totalLengthMeters,
      channels: this.session.mixer.channels.map((c) => ({ ...c })),
      recordingMode: this.session.recordingMode,
      monitoringMode: this.session.monitoringMode,
      dbxEnabled: this.session.mixer.dbxGlobalEnabled,
      dbxTracks12Enabled: this.session.mixer.dbxTracks12Enabled ?? true,
      dbxTracks34Enabled: this.session.mixer.dbxTracks34Enabled ?? true,
      dbxTrack4SyncBypass: Boolean(this.session.mixer.dbxTrack4SyncBypass),
      dolbyCServiceBypass: Boolean(this.session.mixer.dolbyCServiceBypass),
      fostexTrackRecStates: this.session.trackRecStates
        ? [...this.session.trackRecStates]
        : ['safe', 'safe', 'safe', 'safe'],
      fostexPhonesSource: this.session.fostexPhonesSource ?? 'monmix',
      fostexMeterMode: this.session.fostexMeterMode ?? 'recorder',
      fostexAuxInLevels: [
        this.session.mixer.auxIn1Level ?? 1,
        this.session.mixer.auxIn2Level ?? 1,
      ],
      masterFader: this.session.mixer.masterFader,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      availablePhysicalInputs: this.availablePhysicalInputs,
      cassetteProfile: {
        formulationId: this.cassette.formulationId,
        biasOffset: this.getEffectiveCassetteBiasOffset(),
        coercivityRetention: this.cassette.magneticState.coercivityRetention,
        defects: [...this.cassette.defects],
        calibrationTrimDb: this.cassette.recordedCalibrationTrimDb ?? 0,
        writeProtected: this.isPrimaryTapeWriteProtected(),
        mediumWowFlutterPercent: computeCassetteAdditionalWowFlutterPercent(this.cassette),
      },
      transportSnapshot: this.transport.getSnapshot(),
      loop: this.getNormalizedSessionLoop(),
      universalRouting: this.ensureUniversalRouting(),
      yamahaMt44Extension:
        this.hardwareConfig.identity.machineId === 'yamaha-mt44'
          ? this.getYamahaMt44Extension()
          : undefined,
      clarion5500Extension:
        this.hardwareConfig.identity.machineId === 'clarion-5500'
          ? this.getClarion5500Extension()
          : undefined,
      fostexX15Extension:
        this.hardwareConfig.identity.machineId === 'fostex-x15'
          ? this.getFostexX15Extension()
          : undefined,
      secondaryCassette: includeSecondary
        ? {
            totalLengthMeters: this.secondaryCassette!.totalLengthMeters,
            nominalSpeedMetersPerSec: 0.047625,
            coercivityRetention: this.secondaryCassette!.magneticState.coercivityRetention,
            defects: [...this.secondaryCassette!.defects],
            writeProtected: this.isSecondaryTapeWriteProtected(),
            calibrationTrimDb: this.secondaryCassette!.recordedCalibrationTrimDb ?? 0,
            binaryChunks: this.extractBinaryChunksForWorklet(
              [0, 1],
              this.secondaryTape!,
              'secondary'
            ),
          }
        : undefined,
      secondaryCassetteProfile:
        this.hardwareConfig.controls.hasSecondaryStereoDeck && this.secondaryCassette
          ? {
              coercivityRetention: this.secondaryCassette.magneticState.coercivityRetention,
              defects: [...this.secondaryCassette.defects],
              writeProtected: this.isSecondaryTapeWriteProtected(),
              calibrationTrimDb: this.secondaryCassette.recordedCalibrationTrimDb ?? 0,
            }
          : undefined,
      preserveTape,
      tapeEpoch: this.workletTapeEpoch.primary,
      secondaryTapeEpoch: this.workletTapeEpoch.secondary,
      performanceProfile: this.performanceProfileState,
      performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
      recordedTrackCount: this.cassette.recordedTrackCount ?? this.hardwareConfig.controls.trackCount,
      recordedSpeedMetersPerSec:
        this.cassette.recordedSpeedMetersPerSec ??
        this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      headCoupling: this.getHeadCouplingPayload(),
      automation: this.getAutomationState(),
      binaryChunks: includeTapeChunks ? this.extractBinaryChunksForWorklet() : undefined,
    };
  }

  private applySerializedChunksToTape(
    chunks?: readonly SerializedSparseChunk[],
    binaryChunks?: readonly WorkletTapeChunk[],
    targetTape: SparseTapeMedium = this.tape,
    syncSeq?: number,
    deck: 'primary' | 'secondary' = 'primary'
  ): void {
    const lastAppliedByTrack =
      syncSeq !== undefined ? this.workletSyncTrackers[deck].lastAppliedSeqByTrack : null;
    targetTape.setDirtyTrackingPaused(true);
    try {
      if (binaryChunks && binaryChunks.length > 0) {
        for (let i = 0; i < binaryChunks.length; i++) {
          const c = binaryChunks[i];
          if (lastAppliedByTrack && syncSeq !== undefined && c.trackIndex >= 0 && c.trackIndex < 4) {
            const seqMap = lastAppliedByTrack[c.trackIndex];
            const prevSeq = seqMap.get(c.chunkId);
            if (prevSeq !== undefined && syncSeq < prevSeq) {
              continue;
            }
            seqMap.set(c.chunkId, syncSeq);
          }
          if (c.cleared) {
            const start = c.chunkId * TAPE_CHUNK_SAMPLES;
            targetTape.eraseRange(c.trackIndex, start, start + TAPE_CHUNK_SAMPLES, 0);
          } else if (c.offset !== undefined && (c.offset > 0 || c.data.length < TAPE_CHUNK_SAMPLES)) {
            targetTape.writeBlock(
              c.trackIndex,
              c.chunkId * TAPE_CHUNK_SAMPLES + c.offset,
              c.data,
              c.data.length
            );
          } else {
            targetTape.writeOwnedChunk(c.trackIndex, c.chunkId, c.data);
          }
        }
      }
      if (chunks && chunks.length > 0) {
        for (let i = 0; i < chunks.length; i++) {
          const c = chunks[i];
          const data = decodeSerializedSparseChunk(c);
          targetTape.writeOwnedChunk(c.trackIndex, c.chunkId, data);
        }
      }
    } finally {
      targetTape.setDirtyTrackingPaused(false);
    }
  }

  private handleWorkletOutboundMessage(msg: WorkletOutboundMessage): void {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'ready':
        this.deviceSampleRate = msg.deviceSampleRate;
        if (msg.performanceProfile) {
          this.performanceProfileState = resolvePerformanceProfile(msg.performanceProfile).id;
        }
        return;

      case 'telemetry': {
        const prevPos = this.transport.getPositionMeters();
        let spectrumOverride: ReadonlyArray<number> | undefined;
        if (msg.spectrumState === 'active' && msg.spectrumWindow) {
          this.mainSpectrumAnalyzer.computeBandsFromLinearWindow(
            msg.spectrumWindow,
            this.computedSpectrumScratch
          );
          spectrumOverride = this.computedSpectrumScratch;
        } else if (msg.spectrumState === 'decay') {
          this.mainSpectrumAnalyzer.decayBandsOnly(this.computedSpectrumScratch);
          spectrumOverride = this.computedSpectrumScratch;
        } else if (msg.spectrumState === 'silent') {
          this.mainSpectrumAnalyzer.reset();
          this.computedSpectrumScratch.fill(0);
          spectrumOverride = this.computedSpectrumScratch;
        }
        this.commitTelemetrySnapshot(msg.telemetry, spectrumOverride);
        if (msg.performanceProfile) {
          this.performanceProfileState = resolvePerformanceProfile(msg.performanceProfile).id;
        }
        if (this.performanceInstrumentationEnabled && msg.perfStats) {
          copyPerformanceStats(this.perfStatsSlot, msg.perfStats);
          this.hasPerfStats = true;
        } else if (!this.performanceInstrumentationEnabled) {
          this.hasPerfStats = false;
        }
        this.hasWorkletTelemetry = true;
        const transportFresh =
          msg.transportSeq === undefined || msg.transportSeq >= this.workletTransportSeq;
        if (transportFresh) {
          this.transport.restoreSnapshot(msg.transport);
        }
        const syncedTransport = this.syncTransportSlot();
        this.session.transport = syncedTransport;
        this.cassette.currentPositionMeters = syncedTransport.positionMeters;
        this.lastTelemetryAudioCtxTimeSec = this.ctx?.currentTime ?? null;
        this.lastTelemetryPosMeters = syncedTransport.positionMeters;
        this.lastTelemetryVelocityMps = syncedTransport.linearVelocityMetersPerSec;
        this.lastTelemetryTransportState = syncedTransport.state;
        if (
          this.hardwareConfig.identity.machineId === 'clarion-5500' &&
          msg.telemetry.clarionTelemetry?.xaStereoDeckTransport
        ) {
          const deckSnap = msg.telemetry.clarionTelemetry.xaStereoDeckTransport;
          const clarionExt = this.session.machineExtensions?.['clarion-5500'];
          if (clarionExt) {
            clarionExt.xa5500.stereoDeck.transportSnapshot = { ...deckSnap };
          }
          if (this.secondaryCassette) {
            this.secondaryCassette.currentPositionMeters = deckSnap.positionMeters;
          }
        }

        const deltaMeters = Math.abs(syncedTransport.positionMeters - prevPos);
        if (
          syncedTransport.state === 'FAST_FORWARD' ||
          syncedTransport.state === 'REWIND' ||
          syncedTransport.state === 'ZERO_RETURN' ||
          syncedTransport.state === 'SEARCH_MEMORY'
        ) {
          this.lastShuttleMeters += deltaMeters;
          if (this.lastShuttleMeters > 1.0) {
            applyTransportStress(this.cassette, this.lastShuttleMeters, false);
            this.transport.setMediumWowFlutterPercent(
              computeCassetteAdditionalWowFlutterPercent(this.cassette)
            );
            this.lastShuttleMeters = 0;
          }
        }

        const anyFostexPlayPunch = Boolean(
          this.hardwareConfig.controls.hasTrackRecStateMachine &&
            syncedTransport.state === 'PLAY' &&
            this.session.trackRecStates?.some((s) => s === 'record')
        );
        const anyClarionPlayPunch = this.isClarionPlayPunchActive(syncedTransport.state);
        const anyYamahaLivePunch =
          this.hardwareConfig.identity.machineId === 'yamaha-mt44' &&
          (syncedTransport.state === 'PLAY' || syncedTransport.state === 'RECORD') &&
          this.activeYamahaLiveTrackStartMeters.some((m) => m !== null);
        const isEngagingOrRecording =
          syncedTransport.state === 'RECORD' ||
          syncedTransport.state === 'STARTING' ||
          syncedTransport.state === 'SETTLING' ||
          anyFostexPlayPunch ||
          anyClarionPlayPunch ||
          anyYamahaLivePunch;
        if (
          (this.activeRecordStartMeters !== null ||
            this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
            this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)) &&
          !isEngagingOrRecording
        ) {
          this.finalizeActiveRecordingRegion(syncedTransport.positionMeters);
        } else if (
          (this.activeRecordStartMeters !== null ||
            anyFostexPlayPunch ||
            anyClarionPlayPunch ||
            anyYamahaLivePunch) &&
          (syncedTransport.state === 'RECORD' ||
            anyFostexPlayPunch ||
            anyClarionPlayPunch ||
            anyYamahaLivePunch)
        ) {
          const now = Date.now();
          if (now - this.lastLiveTapeSyncMs >= 450) {
            this.lastLiveTapeSyncMs = now;
            this.postWorkletMessage({ type: 'requestTapeSync', full: false });
          }
        }
        if (
          this.hardwareConfig.controls.hasSecondaryStereoDeck &&
          msg.telemetry.clarionTelemetry?.xaStereoDeckTransport?.state === 'RECORD'
        ) {
          const nowSec = Date.now();
          if (nowSec - this.lastLiveSecondaryTapeSyncMs >= 450) {
            this.lastLiveSecondaryTapeSyncMs = nowSec;
            this.postWorkletMessage({ type: 'requestTapeSync', full: false, deck: 'secondary' });
          }
        }
        this.emitLiveTelemetry();
        return;
      }

      case 'tapeSync': {
        const deck: 'primary' | 'secondary' = msg.deck === 'secondary' ? 'secondary' : 'primary';
        const activeEpoch = this.workletTapeEpoch[deck];
        if (msg.tapeEpoch !== undefined && msg.tapeEpoch !== activeEpoch) {
          if (msg.requestId) {
            const resolver = this.pendingTapeSyncResolvers.get(msg.requestId);
            if (resolver) {
              this.pendingTapeSyncResolvers.delete(msg.requestId);
              resolver();
            }
          }
          return;
        }
        const tracker = this.workletSyncTrackers[deck];
        if (msg.syncSeq !== undefined) {
          if (msg.retriedUnacked) {
            if (msg.syncSeq > tracker.contiguousSeq) {
              tracker.contiguousSeq = msg.syncSeq;
              for (const seq of tracker.receivedOutOfOrderSeqs) {
                if (seq <= tracker.contiguousSeq) {
                  tracker.receivedOutOfOrderSeqs.delete(seq);
                }
              }
            }
          } else if (msg.syncSeq === tracker.contiguousSeq + 1) {
            tracker.contiguousSeq = msg.syncSeq;
            while (tracker.receivedOutOfOrderSeqs.has(tracker.contiguousSeq + 1)) {
              tracker.contiguousSeq += 1;
              tracker.receivedOutOfOrderSeqs.delete(tracker.contiguousSeq);
            }
          } else if (msg.syncSeq > tracker.contiguousSeq + 1) {
            tracker.receivedOutOfOrderSeqs.add(msg.syncSeq);
            this.postWorkletMessage({
              type: 'requestTapeSync',
              full: false,
              deck,
              retryUnacked: true,
            });
          }
          this.postWorkletMessage({
            type: 'tapeSyncAck',
            syncSeq: msg.syncSeq,
            contiguousSeq: tracker.contiguousSeq,
            deck,
            tapeEpoch: msg.tapeEpoch ?? activeEpoch,
          });
        }
        if (deck === 'secondary') {
          if (this.secondaryTape) {
            this.applySerializedChunksToTape(
              msg.chunks,
              msg.binaryChunks,
              this.secondaryTape,
              msg.syncSeq,
              'secondary'
            );
          }
        } else {
          this.applySerializedChunksToTape(
            msg.chunks,
            msg.binaryChunks,
            this.tape,
            msg.syncSeq,
            'primary'
          );
          if (msg.transportSeq === undefined || msg.transportSeq >= this.workletTransportSeq) {
            this.transport.restoreSnapshot(msg.transport);
            this.session.transport = this.syncTransportSlot();
          }
          this.recomputeTrackSignalActivity();
        }
        this.onUpdate?.();
        if (msg.requestId) {
          const resolver = this.pendingTapeSyncResolvers.get(msg.requestId);
          if (resolver) {
            this.pendingTapeSyncResolvers.delete(msg.requestId);
            resolver();
          }
        }
        return;
      }

      case 'realtimeMixdownChunk': {
        if (this.realtimeMixdownRecording && msg.left.length > 0 && msg.right.length > 0) {
          const cL = new Float32Array(msg.left);
          const cR = new Float32Array(msg.right);
          this.realtimeMixdownLeftChunks.push(cL);
          this.realtimeMixdownRightChunks.push(cR);
          this.realtimeMixdownSampleCount += cL.length;
          this.hasRealtimeMixdownTake = true;
          this.realtimeMixdownEndMeters = this.getAudioClockPositionMeters();
          for (let i = 0; i < cL.length; i++) {
            const aL = Math.abs(cL[i]);
            const aR = Math.abs(cR[i]);
            if (aL > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aL;
            if (aR > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aR;
            if (aL >= 0.9999 || aR >= 0.9999) this.realtimeMixdownHasClipping = true;
          }
        }
        return;
      }

      case 'error':
        this.workletErrorCount = msg.errorCount;
        this.workletError = msg.message;
        this.onUpdate?.();
        return;
    }
  }

  public async syncWorkletTapeToMain(full = false, timeoutMs = 400): Promise<void> {
    if (!this.workletNode || this.audioBackend !== 'audioworklet') return;
    const syncDeck = async (deck: 'primary' | 'secondary'): Promise<void> => {
      const attempt = async (retryUnacked: boolean): Promise<boolean> => {
        const requestId = `sync-${deck}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        return new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => {
            this.pendingTapeSyncResolvers.delete(requestId);
            resolve(false);
          }, timeoutMs);
          this.pendingTapeSyncResolvers.set(requestId, () => {
            clearTimeout(timer);
            resolve(true);
          });
          this.postWorkletMessage({
            type: 'requestTapeSync',
            requestId,
            full,
            deck,
            retryUnacked,
          });
        });
      };
      const ok = await attempt(true);
      if (!ok && this.workletNode && this.audioBackend === 'audioworklet') {
        await attempt(true);
      }
    };
    await syncDeck('primary');
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      await syncDeck('secondary');
    }
  }

  private ensureLocalKernelSynced(immediate = true): Tascam244DspKernel {
    if (!this.kernel) {
      this.kernel = new Tascam244DspKernel(
        this.session.sampleRate || PROJECT_SAMPLE_RATE,
        this.tape,
        this.transport,
        this.hardwareConfig,
        this.secondaryTape
      );
      this.kernel.setPerformanceProfile(this.performanceProfileState);
      this.applySessionStateToLocalKernel(immediate);
    }
    return this.kernel;
  }

  private applySessionStateToLocalKernel(immediate = false): void {
    if (!this.kernel) return;
    this.kernel.setPerformanceProfile(this.performanceProfileState);
    this.kernel.setRecordingMode(this.session.recordingMode);
    this.kernel.setMonitoringMode(this.session.monitoringMode);
    this.kernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
    this.kernel.setDbxTrackSwitches(
      this.session.mixer.dbxTracks12Enabled ?? true,
      this.session.mixer.dbxTracks34Enabled ?? true,
      Boolean(this.session.mixer.dbxTrack4SyncBypass)
    );
    this.kernel.setDolbyCServiceBypass(Boolean(this.session.mixer.dolbyCServiceBypass));
    this.kernel.setFostexTrackRecStates(
      this.session.trackRecStates ?? ['safe', 'safe', 'safe', 'safe']
    );
    this.kernel.setFostexPhonesSource(this.session.fostexPhonesSource ?? 'monmix');
    this.kernel.setFostexMeterMode(this.session.fostexMeterMode ?? 'recorder');
    this.kernel.setFostexAuxInLevels(
      this.session.mixer.auxIn1Level ?? 1,
      this.session.mixer.auxIn2Level ?? 1,
      immediate
    );
    this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
    this.kernel.setAvailablePhysicalInputs(this.availablePhysicalInputs);
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.kernel.setCassetteProfile(
      this.cassette.formulationId,
      this.getEffectiveCassetteBiasOffset(),
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      this.cassette.recordedCalibrationTrimDb ?? 0,
      this.isPrimaryTapeWriteProtected()
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck && this.secondaryCassette) {
      this.kernel.setSecondaryCassetteProfile(
        this.secondaryCassette.magneticState.coercivityRetention,
        this.secondaryCassette.defects,
        this.isSecondaryTapeWriteProtected(),
        this.secondaryCassette.recordedCalibrationTrimDb ?? 0
      );
    }
    this.kernel.setAuxReturnGain(this.auxReturnGainState, immediate);
    this.kernel.aux.setLoopbackEnabled(this.auxLoopbackState);
    this.kernel.aux2.setLoopbackEnabled(this.auxLoopbackState);
    this.kernel.setPhonesLevel(this.phonesLevelState, immediate);
    const routing = this.ensureUniversalRouting();
    this.kernel.setUniversalRoutingConfig(routing, immediate);
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const yamahaExt = this.getYamahaMt44Extension();
      this.syncSessionMixerFromYamahaMt44Extension(yamahaExt, false);
      this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
      this.kernel.applyYamahaMt44Extension(yamahaExt);
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const clarionExt = this.getClarion5500Extension();
      this.syncSessionMixerFromClarion5500Extension(clarionExt, false);
      this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
      this.kernel.applyClarion5500Extension(clarionExt);
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const x15Ext = this.getFostexX15Extension();
      this.syncSessionMixerFromFostexX15Extension(x15Ext, false);
      this.kernel.applyFostexX15Extension(x15Ext);
    }
    this.kernel.setInspectedReelTapeSlot(this.inspectedReelTapeSlotId);
    this.kernel.configureHeadCoupling(this.getHeadCouplingPayload());
    this.kernel.setAutomationState(this.getAutomationState());
    const chCount = Math.min(this.kernel.channelCount, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      this.kernel.setChannelState(i, this.session.mixer.channels[i], immediate);
    }
  }

  private syncSessionToKernel(
    immediate = false,
    tapeSyncMode: 'full' | 'tracks' | 'none' = 'full',
    modifiedTracks?: readonly number[]
  ): void {
    const routing = this.ensureUniversalRouting();
    this.session.universalRouting = sanitizeRoutingGraph(
      this.machine.capabilities,
      cloneUniversalRoutingConfig(routing)
    ).config;
    this.syncAccessStateFromRouting();
    const curLoop = this.getNormalizedSessionLoop();
    this.transport.setLoopConfig(curLoop.enabled, curLoop.inMeters, curLoop.outMeters);

    if (this.kernel) {
      this.applySessionStateToLocalKernel(immediate);
    }

    if (this.workletNode && this.audioBackend === 'audioworklet') {
      if (tapeSyncMode === 'full') {
        this.postWorkletMessage(this.buildInitStateMessage(true, false));
      } else if (tapeSyncMode === 'none') {
        this.postWorkletMessage(this.buildInitStateMessage(false, true));
      } else {
        this.postWorkletMessage(this.buildInitStateMessage(false, true));
        if (modifiedTracks && modifiedTracks.length > 0) {
          for (let i = 0; i < modifiedTracks.length; i++) {
            const trIdx = modifiedTracks[i];
            if (trIdx >= 0 && trIdx < 4) {
              this.workletSyncTrackers.primary.lastAppliedSeqByTrack[trIdx].clear();
            }
            this.postWorkletMessage({
              type: 'eraseTrackRange',
              trackIndex: trIdx,
              startSample: 0,
              endSample: this.tape.totalSamplesPerTrack,
              residualAttenuation: 0,
            });
          }
          const trackChunks = this.extractBinaryChunksForWorklet(modifiedTracks);
          if (trackChunks.length > 0) {
            this.postWorkletMessage({
              type: 'loadTapeChunks',
              totalLengthMeters: this.cassette.totalLengthMeters,
              binaryChunks: trackChunks,
              replaceExisting: false,
            });
          }
        }
      }
    }
  }

  private createWebAudioContext(): AudioContext {
    const profileSpec = resolvePerformanceProfile(this.performanceProfileState);
    const contextOptions: AudioContextOptions = {
      sampleRate: PROJECT_SAMPLE_RATE,
      latencyHint: profileSpec.audioContextLatencyHint,
    };
    if (this.options.createAudioContext) {
      try {
        return this.options.createAudioContext(contextOptions);
      } catch {
        return this.options.createAudioContext();
      }
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    try {
      return new AudioCtx(contextOptions);
    } catch {
      return new AudioCtx();
    }
  }

  /**
   * Primary real-time path: initializes AudioWorkletProcessor module & node
   * executing Tascam244DspKernel at 48,000 Hz without duplicating DSP.
   */
  private async attachAudioWorkletProcessor(ctx: AudioContext): Promise<void> {
    if (!ctx.audioWorklet) {
      throw new Error('AudioWorklet API no disponible en este AudioContext.');
    }
    const workletUrl = this.options.workletModuleUrl ?? defaultWorkletModuleUrl;
    await ctx.audioWorklet.addModule(workletUrl);

    const nodeOptions: AudioWorkletNodeOptions = {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 6,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    };
    const node = this.options.createWorkletNode
      ? this.options.createWorkletNode(ctx, 'tascam-244-processor', nodeOptions)
      : new AudioWorkletNode(ctx, 'tascam-244-processor', nodeOptions);

    this.workletNode = node;
    this.audioBackend = 'audioworklet';
    this.workletError = null;

    node.port.onmessage = (ev: MessageEvent<WorkletOutboundMessage>) => {
      this.handleWorkletOutboundMessage(ev.data);
    };

    node.onprocessorerror = () => {
      this.workletErrorCount += 1;
      this.workletError = 'Fallo en el hilo de AudioWorklet; cambiando a compatibilidad ScriptProcessor.';
      if (this.workletNode) {
        try {
          this.workletNode.disconnect();
        } catch {
          // ignore
        }
        this.workletNode = null;
      }
      if (this.ctx && !this.fallbackProcessorNode) {
        this.attachScriptProcessorFallback(this.ctx);
      }
      this.onUpdate?.();
    };

    if (this.inputMerger) {
      this.inputMerger.connect(node);
    }
    node.connect(ctx.destination);
    this.postWorkletMessage(this.buildInitStateMessage(true));
    if (this.inspectedReelTapeSlotId !== null) {
      this.postWorkletMessage({
        type: 'setInspectedReelTapeSlot',
        slotId: this.inspectedReelTapeSlotId,
      });
    }
  }

  /**
   * Compatibility fallback ONLY (separated from the primary AudioWorklet path).
   * Invoked exclusively when AudioWorklet is unsupported or fails to initialize.
   * Uses StreamingCubicResampler when device sample rate differs from 48,000 Hz so pitch/speed remain locked.
   */
  private attachScriptProcessorFallback(ctx: AudioContext): void {
    const profileSpec = resolvePerformanceProfile(this.performanceProfileState);
    const blockLen = profileSpec.fallbackBufferSize;
    const FALLBACK_IN_CH = 6;
    const FALLBACK_IN_RING_CAP = 8192;
    const processor = ctx.createScriptProcessor(blockLen, FALLBACK_IN_CH, 2);
    this.fallbackProcessorNode = processor;
    this.audioBackend = 'scriptprocessor-fallback';
    const localKernel = this.ensureLocalKernelSynced(true);
    this.fallbackPerfTracker.setProfile(profileSpec.id);
    this.fallbackPerfTracker.setSampleRate(PROJECT_SAMPLE_RATE);

    const deviceRate = ctx.sampleRate || PROJECT_SAMPLE_RATE;
    const isIdentityRate = Math.abs(deviceRate - PROJECT_SAMPLE_RATE) < 0.5;
    if (isIdentityRate) {
      const zeroBuf = new Float32Array(blockLen);
      this.fallbackSilentInput = zeroBuf;
      this.fallbackIdentityInputs = [zeroBuf, zeroBuf, zeroBuf, zeroBuf, zeroBuf, zeroBuf];
      this.fallbackInResamplers = null;
      this.fallbackOutResamplerL = null;
      this.fallbackOutResamplerR = null;
      this.fallbackInQueue = null;
      this.fallbackInRingReadIdx = null;
      this.fallbackInRingCount = null;
      this.fallbackResampIn = null;
      this.fallbackOutL = null;
      this.fallbackOutR = null;
      this.fallbackLineOutL = new Float32Array(blockLen);
      this.fallbackLineOutR = new Float32Array(blockLen);
    } else {
      this.fallbackIdentityInputs = null;
      this.fallbackSilentInput = null;
      this.fallbackInResamplers = [];
      this.fallbackInQueue = [];
      this.fallbackInRingReadIdx = [];
      this.fallbackInRingCount = [];
      this.fallbackResampIn = [];
      for (let i = 0; i < FALLBACK_IN_CH; i++) {
        this.fallbackInResamplers.push(new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE));
        this.fallbackInQueue.push(new Float32Array(FALLBACK_IN_RING_CAP));
        this.fallbackInRingReadIdx.push(0);
        this.fallbackInRingCount.push(2);
        this.fallbackResampIn.push(new Float32Array(4096));
      }
      this.fallbackOutResamplerL = new StreamingCubicResampler(PROJECT_SAMPLE_RATE, deviceRate);
      this.fallbackOutResamplerR = new StreamingCubicResampler(PROJECT_SAMPLE_RATE, deviceRate);
      this.fallbackOutL = new Float32Array(4096);
      this.fallbackOutR = new Float32Array(4096);
      this.fallbackLineOutL = new Float32Array(4096);
      this.fallbackLineOutR = new Float32Array(4096);
    }

    if (this.inputMerger) {
      this.inputMerger.connect(processor);
    }
    processor.connect(ctx.destination);

    let fallbackSamplesSinceTelemetry = 0;
    let fallbackSamplesSinceActivity = 0;
    const fallbackTelemetryIntervalSamples = Math.max(
      512,
      Math.floor(deviceRate / Math.max(10, profileSpec.telemetryRateHz))
    );
    const fallbackActivityIntervalSamples = Math.max(4096, Math.floor(deviceRate * 0.45));
    let lastFallbackEmittedLive: EngineLiveTelemetry | null = null;
    let lastFallbackTransportState = this.transport.getState();

    processor.onaudioprocess = (ev) => {
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.getChannelData(1);
      const blockSize = outL.length;
      const inCount = ev.inputBuffer.numberOfChannels;

      const activeKernel = this.kernel ?? localKernel;
      const activeChCount = activeKernel.channelCount;
      const prevPos = this.transport.getPositionMeters();
      const perfActive =
        this.performanceInstrumentationEnabled && this.fallbackPerfTracker.isEnabled();
      const perfStartMs = perfActive ? this.fallbackPerfTracker.now() : 0;
      let processedInternalSamples = blockSize;
      if (
        isIdentityRate ||
        !this.fallbackOutResamplerL ||
        !this.fallbackOutResamplerR ||
        !this.fallbackInResamplers ||
        !this.fallbackInQueue ||
        !this.fallbackInRingReadIdx ||
        !this.fallbackInRingCount ||
        !this.fallbackResampIn ||
        !this.fallbackOutL ||
        !this.fallbackOutR
      ) {
        let silent = this.fallbackSilentInput;
        if (!silent || silent.length < blockSize) {
          silent = new Float32Array(blockSize);
          this.fallbackSilentInput = silent;
        }
        let identityInputs = this.fallbackIdentityInputs;
        if (!identityInputs || identityInputs.length < FALLBACK_IN_CH) {
          identityInputs = [silent, silent, silent, silent, silent, silent];
          this.fallbackIdentityInputs = identityInputs;
        }
        for (let ch = 0; ch < activeChCount; ch++) {
          if (ch < inCount) {
            const chData = ev.inputBuffer.getChannelData(ch);
            identityInputs[ch] = chData.length >= blockSize ? chData : silent;
          } else {
            identityInputs[ch] = silent;
          }
        }
        if (!this.fallbackLineOutL || this.fallbackLineOutL.length < blockSize) {
          this.fallbackLineOutL = new Float32Array(Math.max(blockSize, 1024));
          this.fallbackLineOutR = new Float32Array(Math.max(blockSize, 1024));
        }
        const fbLineL = this.fallbackLineOutL;
        const fbLineR = this.fallbackLineOutR!;
        activeKernel.processBlock({
          inputs: identityInputs,
          outputs: [outL, outR],
          lineOut: [fbLineL, fbLineR],
          blockSize,
        });
        if (
          !activeKernel.isFostexPhonesOff() &&
          !activeKernel.isClarionSpeakerMonitorActive() &&
          activeKernel.monitoring.getMode() === 'remix' &&
          activeKernel.monitoring.getTargetPhonesLevel() <= 0.005 &&
          activeKernel.monitoring.getLastPhonesGain() <= 1e-4
        ) {
          for (let i = 0; i < blockSize; i++) {
            outL[i] += fbLineL[i];
            outR[i] += fbLineR[i];
          }
        }
        if (this.realtimeMixdownRecording && blockSize > 0) {
          const cL = new Float32Array(fbLineL.subarray(0, blockSize));
          const cR = new Float32Array(fbLineR.subarray(0, blockSize));
          this.realtimeMixdownLeftChunks.push(cL);
          this.realtimeMixdownRightChunks.push(cR);
          this.realtimeMixdownSampleCount += blockSize;
          this.hasRealtimeMixdownTake = true;
          this.realtimeMixdownEndMeters = this.getAudioClockPositionMeters();
          for (let i = 0; i < blockSize; i++) {
            const aL = Math.abs(cL[i]);
            const aR = Math.abs(cR[i]);
            if (aL > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aL;
            if (aR > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aR;
            if (aL >= 0.9999 || aR >= 0.9999) this.realtimeMixdownHasClipping = true;
          }
        }
      } else {
        const neededInternal = this.fallbackOutResamplerL.computeRequiredInputAdvance(blockSize);
        void this.fallbackOutResamplerR.computeRequiredInputAdvance(blockSize);
        if (this.fallbackOutL.length < neededInternal) {
          const grownCap = Math.max(neededInternal * 2, this.fallbackOutL.length * 2);
          this.fallbackOutL = new Float32Array(grownCap);
          this.fallbackOutR = new Float32Array(grownCap);
          this.fallbackLineOutL = new Float32Array(grownCap);
          this.fallbackLineOutR = new Float32Array(grownCap);
          for (let i = 0; i < FALLBACK_IN_CH; i++) {
            this.fallbackResampIn[i] = new Float32Array(grownCap);
          }
        }

        for (let ch = 0; ch < activeChCount; ch++) {
          const q = this.fallbackInQueue[ch];
          const ringCap = q.length;
          const ringMask = ringCap - 1;
          let readIdx = this.fallbackInRingReadIdx[ch];
          let qCount = this.fallbackInRingCount[ch];
          const srcCh = ch < inCount ? ev.inputBuffer.getChannelData(ch) : null;

          if (qCount + blockSize <= ringCap) {
            const writeIdx = (readIdx + qCount) & ringMask;
            const firstLen = Math.min(blockSize, ringCap - writeIdx);
            if (srcCh && srcCh.length >= blockSize) {
              q.set(srcCh.subarray(0, firstLen), writeIdx);
              if (firstLen < blockSize) {
                q.set(srcCh.subarray(firstLen, blockSize), 0);
              }
            } else {
              const avail = srcCh ? Math.min(blockSize, srcCh.length) : 0;
              if (avail > 0 && srcCh) {
                const copyFirst = Math.min(avail, firstLen);
                q.set(srcCh.subarray(0, copyFirst), writeIdx);
                if (copyFirst < avail) {
                  q.set(srcCh.subarray(copyFirst, avail), 0);
                }
              }
              if (avail < blockSize) {
                const zeroStart = (writeIdx + avail) & ringMask;
                const zeroCount = blockSize - avail;
                const zeroFirst = Math.min(zeroCount, ringCap - zeroStart);
                q.fill(0, zeroStart, zeroStart + zeroFirst);
                if (zeroFirst < zeroCount) {
                  q.fill(0, 0, zeroCount - zeroFirst);
                }
              }
            }
            qCount += blockSize;
          }

          const reqIn = this.fallbackInResamplers[ch].computeRequiredInputAdvance(neededInternal);
          const pullCount = Math.min(reqIn, qCount);
          this.fallbackInResamplers[ch].processBlock(
            q,
            pullCount,
            this.fallbackResampIn[ch],
            neededInternal,
            readIdx,
            ringMask
          );
          readIdx = (readIdx + pullCount) & ringMask;
          this.fallbackInRingReadIdx[ch] = readIdx;
          this.fallbackInRingCount[ch] = qCount - pullCount;
        }
        if (neededInternal > 0) {
          processedInternalSamples = neededInternal;
          if (!this.fallbackLineOutL || this.fallbackLineOutL.length < neededInternal) {
            this.fallbackLineOutL = new Float32Array(Math.max(neededInternal, 4096));
            this.fallbackLineOutR = new Float32Array(Math.max(neededInternal, 4096));
          }
          const fbLineL = this.fallbackLineOutL;
          const fbLineR = this.fallbackLineOutR!;
          activeKernel.processBlock({
            inputs: this.fallbackResampIn,
            outputs: [this.fallbackOutL, this.fallbackOutR],
            lineOut: [fbLineL, fbLineR],
            blockSize: neededInternal,
          });
          if (
            !activeKernel.isFostexPhonesOff() &&
            !activeKernel.isClarionSpeakerMonitorActive() &&
            activeKernel.monitoring.getMode() === 'remix' &&
            activeKernel.monitoring.getTargetPhonesLevel() <= 0.005 &&
            activeKernel.monitoring.getLastPhonesGain() <= 1e-4
          ) {
            for (let i = 0; i < neededInternal; i++) {
              this.fallbackOutL[i] += fbLineL[i];
              this.fallbackOutR[i] += fbLineR[i];
            }
          }
          if (this.realtimeMixdownRecording) {
            const cL = new Float32Array(fbLineL.subarray(0, neededInternal));
            const cR = new Float32Array(fbLineR.subarray(0, neededInternal));
            this.realtimeMixdownLeftChunks.push(cL);
            this.realtimeMixdownRightChunks.push(cR);
            this.realtimeMixdownSampleCount += neededInternal;
            this.hasRealtimeMixdownTake = true;
            this.realtimeMixdownEndMeters = this.getAudioClockPositionMeters();
            for (let i = 0; i < neededInternal; i++) {
              const aL = Math.abs(cL[i]);
              const aR = Math.abs(cR[i]);
              if (aL > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aL;
              if (aR > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aR;
              if (aL >= 0.9999 || aR >= 0.9999) this.realtimeMixdownHasClipping = true;
            }
          }
        } else {
          processedInternalSamples = 0;
        }
        this.fallbackOutResamplerL.processBlock(this.fallbackOutL, neededInternal, outL, blockSize);
        this.fallbackOutResamplerR.processBlock(this.fallbackOutR, neededInternal, outR, blockSize);
      }

      if (perfActive) {
        const elapsedMs = this.fallbackPerfTracker.now() - perfStartMs;
        this.fallbackPerfTracker.recordBlock(
          elapsedMs,
          processedInternalSamples,
          activeKernel.routingEngine.getVectorizedLinearChainCount(),
          activeKernel.routingEngine.getIdleGatedChainCount(),
          activeKernel.routingEngine.getActiveChainCount()
        );
        this.fallbackPerfTracker.fillSnapshot(this.perfStatsSlot);
        this.hasPerfStats = true;
      }

      const nextSnap = this.syncTransportSlot();
      this.session.transport = nextSnap;
      this.cassette.currentPositionMeters = nextSnap.positionMeters;
      this.lastTelemetryAudioCtxTimeSec = this.ctx?.currentTime ?? null;
      this.lastTelemetryPosMeters = nextSnap.positionMeters;
      this.lastTelemetryVelocityMps = nextSnap.linearVelocityMetersPerSec;
      this.lastTelemetryTransportState = nextSnap.state;

      const deltaMeters = Math.abs(nextSnap.positionMeters - prevPos);
      if (
        nextSnap.state === 'FAST_FORWARD' ||
        nextSnap.state === 'REWIND' ||
        nextSnap.state === 'ZERO_RETURN' ||
        nextSnap.state === 'SEARCH_MEMORY'
      ) {
        this.lastShuttleMeters += deltaMeters;
        if (this.lastShuttleMeters > 1.0) {
          applyTransportStress(this.cassette, this.lastShuttleMeters, false);
          this.transport.setMediumWowFlutterPercent(
            computeCassetteAdditionalWowFlutterPercent(this.cassette)
          );
          this.lastShuttleMeters = 0;
        }
      }

      const anyFostexPlayPunch = Boolean(
        this.hardwareConfig.controls.hasTrackRecStateMachine &&
          nextSnap.state === 'PLAY' &&
          this.session.trackRecStates?.some((s) => s === 'record')
      );
      const anyClarionPlayPunch = this.isClarionPlayPunchActive(nextSnap.state);
      const isEngagingOrRecording =
        nextSnap.state === 'RECORD' ||
        nextSnap.state === 'STARTING' ||
        nextSnap.state === 'SETTLING' ||
        anyFostexPlayPunch ||
        anyClarionPlayPunch;
      if (
        (this.activeRecordStartMeters !== null ||
          this.activeFostexLiveTrackStartMeters.some((m) => m !== null)) &&
        !isEngagingOrRecording
      ) {
        this.finalizeActiveRecordingRegion(nextSnap.positionMeters);
        fallbackSamplesSinceActivity = 0;
        this.onUpdate?.();
      } else if (
        (nextSnap.state === 'RECORD' && this.activeRecordStartMeters !== null) ||
        anyFostexPlayPunch ||
        anyClarionPlayPunch
      ) {
        fallbackSamplesSinceActivity += blockSize;
        if (fallbackSamplesSinceActivity >= fallbackActivityIntervalSamples) {
          fallbackSamplesSinceActivity = 0;
          this.recomputeTrackSignalActivity();
          this.onUpdate?.();
        }
      }

      fallbackSamplesSinceTelemetry += blockSize;
      const stateChanged = nextSnap.state !== lastFallbackTransportState;
      if (stateChanged || fallbackSamplesSinceTelemetry >= fallbackTelemetryIntervalSamples) {
        fallbackSamplesSinceTelemetry = 0;
        lastFallbackTransportState = nextSnap.state;
        if (this.liveTelemetryListeners.size > 0) {
          const live = this.collectFallbackLiveTelemetryOnAudioThread();
          if (stateChanged || live !== lastFallbackEmittedLive) {
            lastFallbackEmittedLive = live;
            for (const cb of this.liveTelemetryListeners) {
              cb(live);
            }
          }
        }
      }
    };
  }

  private getMediaDevicesApi(): MediaDevicesLike | undefined {
    if (this.options.mediaDevices) return this.options.mediaDevices;
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      return navigator.mediaDevices as unknown as MediaDevicesLike;
    }
    return undefined;
  }

  private async refreshMicPermissionState(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
    try {
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        const status = await navigator.permissions.query({
          name: 'microphone' as PermissionName,
        });
        if (status?.state === 'granted' || status?.state === 'prompt' || status?.state === 'denied') {
          this.micPermissionState = status.state;
          return status.state;
        }
      }
    } catch {
      // Headless / Firefox / mocks may not support querying 'microphone'
    }
    return this.micPermissionState;
  }

  private handleUnexpectedDeviceDisconnect(deviceId: string, labelHint?: string): void {
    const entry = this.deviceStreams.get(deviceId);
    if (!entry) return;
    const label =
      labelHint ||
      this.enumeratedAudioDevices.find((d) => d.deviceId === deviceId)?.label ||
      `Interfaz (${deviceId})`;
    this.disconnectDeviceStreamEntry(deviceId, entry);
    this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
    this.rebuildInputRoutingMatrix();
    this.lastAudioErrorCategory = 'device-disconnected';
    this.audioInputError = `Dispositivo de audio desconectado (${label}). Reconectá la interfaz USB y volvé a pulsar "Conectar / Detectar Placa".`;
    this.onUpdate?.();
  }

  public async refreshAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
    await this.refreshMicPermissionState();
    const md = this.getMediaDevicesApi();
    if (!md?.enumerateDevices) {
      return this.listAudioInputDevices();
    }
    try {
      const all = await md.enumerateDevices();
      const audioInputs = all.filter((d) => d.kind === 'audioinput');
      const audioOutputs = all.filter((d) => d.kind === 'audiooutput');
      this.hasCompletedEnumeration = true;
      this.hasEnumeratedZeroInputs = audioInputs.length === 0;
      this.enumeratedAudioDevices = audioInputs.map((d) => ({
        deviceId: d.deviceId,
        label: sanitizeAudioDeviceLabel(d.label ?? ''),
      }));
      this.enumeratedOutputDevices = audioOutputs.map((d) => ({
        deviceId: d.deviceId,
        label: sanitizeAudioDeviceLabel(d.label ?? '') || `Salida (${d.deviceId.slice(0, 8)})`,
      }));
      this.hasEnumeratedDeviceLabels = this.enumeratedAudioDevices.some((d) => d.label.length > 0);

      // Detect active USB interfaces that ended or disappeared on devicechange
      for (const [devId, entry] of Array.from(this.deviceStreams.entries())) {
        const tracks = entry.stream.getAudioTracks?.() ?? [];
        const endedTrack = tracks.length > 0 && tracks.every((t) => t.readyState === 'ended');
        const vanishedFromList =
          entry.listedAtConnect &&
          devId !== 'default' &&
          !audioInputs.some((d) => d.deviceId === devId);
        if (endedTrack || vanishedFromList || this.hasEnumeratedZeroInputs) {
          this.handleUnexpectedDeviceDisconnect(devId);
        }
      }

      this.onUpdate?.();
    } catch {
      // Ignore enumeration rejection in headless/sandbox environments
    }
    return this.listAudioInputDevices();
  }

  public listAudioInputDevices(): AudioInputDeviceInfo[] {
    const devices: AudioInputDeviceInfo[] = [];
    const seen = new Set<string>();

    const defaultEntry = this.enumeratedAudioDevices.find((d) => d.deviceId === 'default');
    const defaultStream = this.deviceStreams.get('default');
    const firstConnectedStream = this.deviceStreams.values().next().value as
      | { channelCount: number }
      | undefined;
    const defaultChannels = defaultStream?.channelCount ?? firstConnectedStream?.channelCount ?? 2;

    const defaultLabel = defaultEntry?.label
      ? sanitizeAudioDeviceLabel(defaultEntry.label)
      : 'Placa predeterminada del sistema';

    devices.push({
      deviceId: 'default',
      label: defaultLabel,
      channelCount: defaultChannels,
      connected: Boolean(defaultStream) || this.deviceStreams.size > 0,
      physicalInputs: buildPhysicalInputDescriptors(defaultChannels, false),
    });
    seen.add('default');

    for (const d of this.enumeratedAudioDevices) {
      if (!d.deviceId || seen.has(d.deviceId)) continue;
      seen.add(d.deviceId);
      const activeStream = this.deviceStreams.get(d.deviceId);
      const channels = activeStream?.channelCount ?? 2;
      const sanitizedLabel =
        sanitizeAudioDeviceLabel(d.label) || `Interfaz de audio (${d.deviceId.slice(0, 8)})`;
      devices.push({
        deviceId: d.deviceId,
        label: sanitizedLabel,
        channelCount: channels,
        connected: Boolean(activeStream),
        physicalInputs: buildPhysicalInputDescriptors(channels, false),
      });
    }

    // Preserve any active non-default stream even if enumerateDevices hasn't listed it yet
    for (const [devId, entry] of this.deviceStreams.entries()) {
      if (!seen.has(devId)) {
        seen.add(devId);
        devices.push({
          deviceId: devId,
          label: `Interfaz (${devId.slice(0, 8)})`,
          channelCount: entry.channelCount,
          connected: true,
          physicalInputs: buildPhysicalInputDescriptors(entry.channelCount, false),
        });
      }
    }

    devices.push({
      deviceId: 'test-synth',
      label: 'Sinte de prueba interno',
      channelCount: 1,
      connected: true,
      isVirtual: true,
      physicalInputs: buildPhysicalInputDescriptors(1, true),
    });

    return devices;
  }

  public rebuildInputRoutingMatrix(): void {
    if (!this.ctx || !this.inputMerger || !this.slotInputGains) return;

    const safeDisconnect = (node: AudioNode | null | undefined) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    };

    safeDisconnect(this.testSynthGain);
    for (const entry of this.deviceStreams.values()) {
      if (entry.splitter) {
        safeDisconnect(entry.splitter);
      } else {
        safeDisconnect(entry.source);
      }
    }

    const chCount = this.session.mixer.channels.length;
    for (let slotIdx = 0; slotIdx < chCount && slotIdx < this.slotInputGains.length; slotIdx++) {
      const ch = this.session.mixer.channels[slotIdx];
      const targetGain = this.slotInputGains[slotIdx];
      const devId = ch?.audioInputDeviceId ?? 'default';
      const inCh = Math.max(1, Math.min(6, ch?.audioInputChannel ?? 1));

      if (devId === 'test-synth' || (devId === 'default' && this.externalSourceMode === 'test-synth')) {
        this.testSynthGain?.connect(targetGain);
        continue;
      }

      const streamEntry =
        this.deviceStreams.get(devId) ??
        (devId === 'default' ? this.deviceStreams.values().next().value : undefined);

      if (!streamEntry) continue;

      if (streamEntry.splitter) {
        if (inCh <= streamEntry.channelCount) {
          const outIdx = Math.min(streamEntry.splitter.numberOfOutputs - 1, inCh - 1);
          streamEntry.splitter.connect(targetGain, outIdx, 0);
        }
      } else if (inCh === 1) {
        streamEntry.source.connect(targetGain);
      }
    }
  }

  public getChannelInputSignalLevels(): number[] {
    const chCount = this.hardwareConfig.controls.channelCount;
    const out: number[] = new Array(chCount).fill(0);
    const hasDspTelemetry = this.hasWorkletTelemetry || this.kernel !== null;
    const activeTel = hasDspTelemetry ? this.getActiveTelemetrySnapshot() : null;

    if (this.slotAnalysers && this.ctx && this.ctx.state === 'running') {
      if (!this.analyserScratch) {
        this.analyserScratch = new Float32Array(new ArrayBuffer(256 * 4));
      }
      const buf = this.analyserScratch;
      const hasRealStream =
        this.micStream !== null ||
        this.deviceStreams.size > 0;
      for (let i = 0; i < chCount; i++) {
        const analyser = this.slotAnalysers[i];
        let peak = 0;
        if (analyser && typeof analyser.getFloatTimeDomainData === 'function') {
          analyser.getFloatTimeDomainData(buf);
          for (let s = 0; s < buf.length; s++) {
            const a = Math.abs(buf[s]);
            if (a > peak) peak = a;
          }
        }
        const dspPeak =
          activeTel && i < activeTel.channelMeters.length
            ? activeTel.channelMeters[i].input.instant * NOMINAL_0VU_INTERNAL
            : 0;
        const resolvedPeak = Math.max(peak, dspPeak);
        out[i] = resolvedPeak;
        this.lastSignalPeakPerChannel[i] = resolvedPeak;
        const devId = this.session.mixer.channels[i]?.audioInputDeviceId ?? 'default';
        if (resolvedPeak > 0.002 && (hasRealStream || devId === 'test-synth')) {
          this.signalObservedPerChannel[i] = true;
        }
      }
      return out;
    }

    if (activeTel) {
      for (let i = 0; i < chCount && i < activeTel.channelMeters.length; i++) {
        out[i] = activeTel.channelMeters[i].input.instant * NOMINAL_0VU_INTERNAL;
        this.lastSignalPeakPerChannel[i] = out[i];
      }
    }
    return out;
  }

  public async ensureAudioContext(): Promise<AudioContext> {
    if (this.ctx) {
      if (this.initPromise) {
        await this.initPromise;
      }
      if (!this.ctx) {
        throw new Error('AudioEngine disposed during audio initialization.');
      }
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return this.ctx;
    }

    if (this.initPromise) {
      const ctx = await this.initPromise;
      if (this.ctx && ctx?.state === 'suspended') {
        await ctx.resume();
      }
      return ctx;
    }

    this.initPromise = (async () => {
      const ctx = this.createWebAudioContext();
      this.ctx = ctx;
      this.deviceSampleRate = ctx.sampleRate || PROJECT_SAMPLE_RATE;

      const MAX_SLOTS = 6;
      this.inputMerger = ctx.createChannelMerger(MAX_SLOTS);
      try {
        this.inputMerger.channelInterpretation = 'discrete';
      } catch {
        // Ignore on minimal Web Audio mocks
      }
      const gains: GainNode[] = [];
      for (let i = 0; i < 4; i++) {
        gains.push(ctx.createGain());
      }
      this.testSynthGain = ctx.createGain();
      for (let i = 4; i < MAX_SLOTS; i++) {
        gains.push(ctx.createGain());
      }
      this.slotInputGains = gains;
      this.micInputGain = gains[0];

      const hasAnalyser = typeof ctx.createAnalyser === 'function';
      const analysers: AnalyserNode[] | null = hasAnalyser
        ? Array.from({ length: MAX_SLOTS }, () => ctx.createAnalyser())
        : null;
      this.slotAnalysers = analysers;

      for (let i = 0; i < MAX_SLOTS; i++) {
        try {
          gains[i].channelCount = 1;
          gains[i].channelCountMode = 'explicit';
          gains[i].channelInterpretation = 'discrete';
        } catch {
          // Ignore on minimal Web Audio mocks
        }
        gains[i].connect(this.inputMerger, 0, i);
        if (analysers) {
          analysers[i].fftSize = 256;
          gains[i].connect(analysers[i]);
        }
      }
      this.rebuildInputRoutingMatrix();

      try {
        await this.attachAudioWorkletProcessor(ctx);
      } catch {
        // Explicit fallback ONLY when AudioWorklet cannot be loaded or is unsupported
        this.attachScriptProcessorFallback(ctx);
      }
      return ctx;
    })();

    try {
      const ctx = await this.initPromise;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      this.audioEngineError = null;
      if (this.lastAudioErrorCategory === 'audio-engine-error') {
        this.lastAudioErrorCategory = 'none';
      }
      return ctx;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? 'Error desconocido de Web Audio');
      this.audioEngineError = `Error al inicializar el motor de audio: ${msg}`;
      this.lastAudioErrorCategory = 'audio-engine-error';
      this.onUpdate?.();
      throw err;
    } finally {
      this.initPromise = null;
    }
  }

  private canCreateAudioContextInEnv(): boolean {
    if (this.options.createAudioContext) return true;
    if (typeof window === 'undefined') return false;
    const w = window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
    return Boolean(w.AudioContext || w.webkitAudioContext);
  }

  private disconnectDeviceStreamEntry(
    deviceId: string,
    entry: {
      deviceId: string;
      stream: MediaStream;
      source: MediaStreamAudioSourceNode;
      splitter: ChannelSplitterNode | null;
      channelCount: number;
    }
  ): void {
    const trackCleanup = this.deviceStreamTrackCleanups.get(deviceId);
    if (trackCleanup) {
      try {
        trackCleanup();
      } catch {
        // ignore
      }
      this.deviceStreamTrackCleanups.delete(deviceId);
    }
    try {
      entry.splitter?.disconnect();
    } catch {
      // ignore
    }
    try {
      entry.source.disconnect();
    } catch {
      // ignore
    }
    entry.stream.getTracks?.().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    if (this.micStream === entry.stream) {
      this.micStream = null;
      this.micSource = null;
      this.micSplitter = null;
    }
    for (let i = 0; i < this.signalObservedPerChannel.length; i++) {
      const slotDev = this.session.mixer.channels[i]?.audioInputDeviceId ?? 'default';
      if (slotDev === deviceId || this.deviceStreams.size <= 1) {
        this.signalObservedPerChannel[i] = false;
        this.lastSignalPeakPerChannel[i] = 0;
      }
    }
    this.deviceStreams.delete(deviceId);
  }

  private recomputeAvailablePhysicalInputs(): number {
    if (this.deviceStreams.size === 0) {
      return 2;
    }
    let highestCh = 0;
    let liveCount = 0;
    for (const [devId, entry] of Array.from(this.deviceStreams.entries())) {
      const tracks = entry.stream.getAudioTracks?.() ?? [];
      const hasLive =
        tracks.length === 0 ||
        tracks.some((t) => !t.readyState || t.readyState === 'live');
      if (!hasLive) {
        this.disconnectDeviceStreamEntry(devId, entry);
        continue;
      }
      liveCount += 1;
      if (entry.channelCount > highestCh) {
        highestCh = entry.channelCount;
      }
    }
    if (liveCount === 0) {
      return 2;
    }
    return Math.max(1, Math.min(6, Math.max(highestCh, liveCount)));
  }

  private applyAvailablePhysicalInputsCount(nextCount: number): void {
    const clamped = Math.max(1, Math.min(6, Math.floor(nextCount)));
    this.availablePhysicalInputs = clamped;
    this.kernel?.setAvailablePhysicalInputs(clamped);
    this.postWorkletMessage({
      type: 'availablePhysicalInputs',
      value: clamped,
    });
  }

  private checkAudioCaptureEnvironment(): string | null {
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      return 'Contexto no seguro (HTTP): el navegador exige HTTPS o localhost para acceder a la placa de audio.';
    }
    if (typeof document !== 'undefined') {
      const docPolicy = document as unknown as {
        permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
        featurePolicy?: { allowsFeature?: (name: string) => boolean };
      };
      const allowedByPolicy =
        docPolicy.permissionsPolicy?.allowsFeature?.('microphone') ??
        docPolicy.featurePolicy?.allowsFeature?.('microphone');
      if (allowedByPolicy === false) {
        return 'Acceso bloqueado por Permissions-Policy del contenedor/iframe (microphone deshabilitado). Abrí la aplicación fuera del iframe restringido o habilitá allow="microphone".';
      }
    }
    return null;
  }

  private isFatalDeviceAccessError(err: unknown): boolean {
    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (
      name === 'NotAllowedError' ||
      name === 'PermissionDeniedError' ||
      name === 'SecurityError' ||
      name === 'NotFoundError' ||
      name === 'DevicesNotFoundError' ||
      name === 'NotReadableError' ||
      name === 'TrackStartError' ||
      name === 'AbortError'
    ) {
      return true;
    }
    return /permission denied|notallowed|dismissed|security|requested device not found/i.test(msg);
  }

  private isPermissionOrSecurityError(err: unknown): boolean {
    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return (
      name === 'NotAllowedError' ||
      name === 'PermissionDeniedError' ||
      name === 'SecurityError' ||
      /permission denied|notallowed|dismissed|security/i.test(msg)
    );
  }

  private async diagnoseAudioPermissionError(
    err: unknown
  ): Promise<{ message: string; category: AudioDiagnosticCategory }> {
    const envBlock = this.checkAudioCaptureEnvironment();
    if (envBlock) return { message: envBlock, category: 'permission-denied' };

    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');

    if (/permission denied by system/i.test(msg)) {
      this.micPermissionState = 'denied';
      return {
        category: 'permission-denied',
        message:
          'Permiso denegado por el sistema ("Permission denied by system"). Windows/macOS o el contenedor está bloqueando el micrófono para el navegador. En Windows: Configuración → Privacidad y seguridad → Micrófono → activá "Acceso al micrófono" y "Permitir que las aplicaciones de escritorio accedan al micrófono" (en macOS: Ajustes del Sistema → Privacidad y seguridad → Micrófono). Luego recargá la página y volvé a pulsar "Conectar / Detectar Placa".',
      };
    }

    if (this.isPermissionOrSecurityError(err)) {
      const permState = await this.refreshMicPermissionState();

      if (/dismissed/i.test(msg)) {
        return {
          category: 'permission-denied',
          message:
            'Ventana de permiso cerrada sin autorizar el micrófono. Volvé a pulsar "Conectar / Detectar Placa" y elegí "Permitir".',
        };
      }
      if (permState === 'denied' || /permission denied/i.test(msg)) {
        this.micPermissionState = 'denied';
        return {
          category: 'permission-denied',
          message:
            'Permiso de micrófono denegado en el navegador para este sitio. Hacé clic en el icono de candado/permisos junto a la URL, habilitá "Micrófono: Permitir", recargá y volvé a pulsar "Conectar / Detectar Placa".',
        };
      }
      return {
        category: 'permission-denied',
        message: `Acceso al micrófono bloqueado por permisos del navegador o del iframe (${msg || name || 'NotAllowedError'}).`,
      };
    }

    if (
      name === 'NotFoundError' ||
      name === 'DevicesNotFoundError' ||
      /notfound|requested device not found/i.test(msg)
    ) {
      return {
        category: 'no-device',
        message:
          'No se detectó ninguna placa de audio ni micrófono conectado en el sistema operativo. Verificá la conexión USB de la placa.',
      };
    }

    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
      return {
        category: 'device-busy',
        message: `La placa de audio está ocupada en modo exclusivo por otra aplicación (DAW/ASIO/llamada) o falló al abrir el driver (${msg || name}). Cerrá los demás programas de audio y reintentá.`,
      };
    }

    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return {
        category: 'audio-engine-error',
        message: `La placa de audio no aceptó el formato o cantidad de canales solicitados (${msg || name}).`,
      };
    }

    return {
      category: 'audio-engine-error',
      message: msg || 'No se pudo conectar la entrada de micrófono/línea.',
    };
  }

  public clearAudioInputError(): void {
    if (this.audioInputError !== null || this.lastAudioErrorCategory !== 'none') {
      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      this.onUpdate?.();
    }
  }

  public async connectAudioInputDevice(
    deviceId = 'default',
    forceReconnect = false
  ): Promise<{ ok: boolean; deviceId: string; channels: number; error?: string }> {
    const targetId = deviceId && deviceId.trim().length > 0 ? deviceId.trim() : 'default';
    if (targetId === 'test-synth') {
      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      await this.ensureAudioContext();
      this.rebuildInputRoutingMatrix();
      this.onUpdate?.();
      return { ok: true, deviceId: 'test-synth', channels: 1 };
    }

    const envErr = this.checkAudioCaptureEnvironment();
    if (envErr) {
      this.audioInputError = envErr;
      this.lastAudioErrorCategory = 'permission-denied';
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: envErr,
      };
    }

    const md = this.getMediaDevicesApi();
    if (!md?.getUserMedia) {
      const msg =
        'Este navegador o entorno no expone captura de dispositivos de audio (navigator.mediaDevices.getUserMedia no disponible).';
      this.audioInputError = msg;
      this.lastAudioErrorCategory = 'audio-engine-error';
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: msg,
      };
    }

    try {
      const ctx = await this.ensureAudioContext();
      let entry = this.deviceStreams.get(targetId);

      if (entry) {
        const tracks = entry.stream.getAudioTracks?.() ?? [];
        const hasLive =
          tracks.length === 0 ||
          tracks.some((t) => !t.readyState || t.readyState === 'live');
        if (!hasLive || (forceReconnect && entry.channelCount < 2)) {
          this.disconnectDeviceStreamEntry(targetId, entry);
          entry = undefined;
        }
      }

      if (!entry) {
        const baseAudio: MediaTrackConstraints = {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        };

        const attempts: MediaTrackConstraints[] =
          targetId !== 'default'
            ? [
                { ...baseAudio, deviceId: { exact: targetId }, channelCount: { min: 2, ideal: 4 } },
                { ...baseAudio, deviceId: { exact: targetId }, channelCount: { ideal: 2 } },
                { ...baseAudio, deviceId: { ideal: targetId }, channelCount: { ideal: 2 } },
                { ...baseAudio, deviceId: { ideal: targetId } },
                baseAudio,
              ]
            : [
                { ...baseAudio, channelCount: { min: 2, ideal: 4 } },
                { ...baseAudio, channelCount: { ideal: 2 } },
                baseAudio,
              ];

        let stream: MediaStream | null = null;
        let lastErr: unknown = null;
        for (const audioConstraint of attempts) {
          try {
            stream = await md.getUserMedia({ audio: audioConstraint });
            break;
          } catch (err) {
            lastErr = err;
            if (this.isFatalDeviceAccessError(err)) {
              break;
            }
          }
        }
        if (!stream) {
          throw lastErr ?? new Error('No se pudo abrir el stream de audio.');
        }

        const track = stream.getAudioTracks?.()?.[0];
        let settings = track?.getSettings?.();
        const caps = track?.getCapabilities?.() as
          | (MediaTrackCapabilities & { channelCount?: { min?: number; max?: number } })
          | undefined;

        if (
          track &&
          typeof track.applyConstraints === 'function' &&
          (typeof settings?.channelCount !== 'number' || settings.channelCount < 2) &&
          typeof caps?.channelCount?.max === 'number' &&
          caps.channelCount.max >= 2
        ) {
          try {
            await track.applyConstraints({
              ...baseAudio,
              channelCount: Math.min(6, caps.channelCount.max),
            });
            settings = track.getSettings?.() ?? settings;
          } catch {
            // Ignore if browser rejects post-acquire channelCount update
          }
        }

        const source = ctx.createMediaStreamSource(stream);
        try {
          source.channelCountMode = 'max';
          source.channelInterpretation = 'discrete';
        } catch {
          // Ignore on minimal Web Audio mocks
        }

        const settingsCh =
          typeof settings?.channelCount === 'number' && settings.channelCount > 0
            ? settings.channelCount
            : 0;
        const capsMaxCh =
          typeof caps?.channelCount?.max === 'number' && caps.channelCount.max > 0
            ? caps.channelCount.max
            : 0;
        const sourceCh =
          typeof source.channelCount === 'number' && source.channelCount > 0
            ? source.channelCount
            : 0;

        const rawChannelCount =
          settingsCh > 0
            ? settingsCh
            : capsMaxCh > 0
              ? Math.min(6, capsMaxCh)
              : sourceCh > 0
                ? sourceCh
                : 2;
        const channelCount = Math.max(1, Math.min(6, Math.floor(rawChannelCount)));

        const splitter =
          typeof ctx.createChannelSplitter === 'function'
            ? ctx.createChannelSplitter(Math.max(2, channelCount))
            : null;
        if (splitter) {
          try {
            splitter.channelInterpretation = 'discrete';
          } catch {
            // Ignore on minimal Web Audio mocks
          }
          source.connect(splitter);
        }

        const listedAtConnect = this.enumeratedAudioDevices.some((d) => d.deviceId === targetId);
        entry = {
          deviceId: targetId,
          stream,
          source,
          splitter,
          channelCount,
          listedAtConnect,
        };
        this.deviceStreams.set(targetId, entry);

        if (track && typeof track.addEventListener === 'function') {
          const devLabelHint =
            this.enumeratedAudioDevices.find((d) => d.deviceId === targetId)?.label ||
            sanitizeAudioDeviceLabel(track.label || '') ||
            targetId;
          const onEnded = () => {
            this.handleUnexpectedDeviceDisconnect(targetId, devLabelHint);
          };
          track.addEventListener('ended', onEnded);
          this.deviceStreamTrackCleanups.set(targetId, () => {
            try {
              track.removeEventListener?.('ended', onEnded);
            } catch {
              // ignore
            }
          });
        }

        if (!this.micStream) {
          this.micStream = stream;
          this.micSource = source;
          this.micSplitter = splitter;
        }
        this.micPermissionState = 'granted';

        await this.refreshAudioInputDevices();

        // If Windows/macOS 'default' endpoint opened mono (1 ch) while the real named device exposes >= 2 ch,
        // probe the matching real hardware deviceId automatically so Entrada física 1 & 2 work cleanly.
        if (targetId === 'default' && entry.channelCount === 1) {
          const defaultLabel =
            this.enumeratedAudioDevices.find((d) => d.deviceId === 'default')?.label ?? '';
          const strippedDefault = sanitizeAudioDeviceLabel(defaultLabel)
            .replace(/^(predeterminad[ao]|default)\s*[-–:]\s*/i, '')
            .trim()
            .toLowerCase();
          const candidate =
            this.enumeratedAudioDevices.find(
              (d) =>
                d.deviceId !== 'default' &&
                d.deviceId !== 'communications' &&
                strippedDefault.length > 0 &&
                sanitizeAudioDeviceLabel(d.label).toLowerCase().includes(strippedDefault)
            ) ??
            this.enumeratedAudioDevices.find(
              (d) =>
                d.deviceId !== 'default' &&
                d.deviceId !== 'communications' &&
                typeof settings?.deviceId === 'string' &&
                d.deviceId === settings.deviceId
            );

          if (candidate && !this.deviceStreams.has(candidate.deviceId)) {
            const realRes = await this.connectAudioInputDevice(candidate.deviceId, true);
            if (realRes.ok && realRes.channels >= 2) {
              const realEntry = this.deviceStreams.get(candidate.deviceId);
              if (realEntry) {
                for (let chIdx = 0; chIdx < this.session.mixer.channels.length; chIdx++) {
                  const ch = this.session.mixer.channels[chIdx];
                  if ((ch.audioInputDeviceId ?? 'default') === 'default') {
                    this.session.mixer.channels[chIdx] = {
                      ...ch,
                      audioInputDeviceId: candidate.deviceId,
                    };
                    this.kernel?.setChannelState(chIdx, this.session.mixer.channels[chIdx]);
                    this.postWorkletMessage({
                      type: 'channel',
                      index: chIdx,
                      params: { ...this.session.mixer.channels[chIdx] },
                    });
                  }
                }
                entry = realEntry;
              }
            }
          }
        }

        this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
      }

      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      this.externalSourceMode = 'microphone';
      this.rebuildInputRoutingMatrix();
      this.onUpdate?.();
      return { ok: true, deviceId: entry.deviceId, channels: entry.channelCount };
    } catch (err) {
      if (this.audioEngineError && this.lastAudioErrorCategory === 'audio-engine-error') {
        this.audioInputError = this.audioEngineError;
        this.onUpdate?.();
        return {
          ok: false,
          deviceId: targetId,
          channels: this.availablePhysicalInputs,
          error: this.audioEngineError,
        };
      }
      const diag = await this.diagnoseAudioPermissionError(err);
      this.audioInputError = diag.message;
      this.lastAudioErrorCategory = diag.category;
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: diag.message,
      };
    }
  }

  public async connectMicrophone(): Promise<{ ok: boolean; channels: number; error?: string }> {
    this.audioInputError = null;
    const activeNonDefault = Array.from(
      new Set(
        this.session.mixer.channels
          .map((c) => c.audioInputDeviceId ?? 'default')
          .filter((id) => id !== 'default' && id !== 'test-synth')
      )
    );
    const res = await this.connectAudioInputDevice('default', true);
    if (!res.ok) {
      return {
        ok: false,
        channels: this.availablePhysicalInputs,
        error: res.error,
      };
    }
    for (const devId of activeNonDefault) {
      await this.connectAudioInputDevice(devId, true);
    }
    return {
      ok: res.ok,
      channels: Math.max(res.channels, this.availablePhysicalInputs),
      error: res.error,
    };
  }

  public async setChannelAudioInput(
    channelIndex: number,
    deviceId: string,
    inputChannel: 1 | 2 | 3 | 4 | 5 | 6
  ): Promise<{ ok: boolean; error?: string }> {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (channelIndex < 0 || channelIndex >= chCount) {
      return { ok: false, error: 'Índice de canal inválido.' };
    }
    const clampedInput = Math.max(1, Math.min(6, Math.floor(inputChannel))) as 1 | 2 | 3 | 4 | 5 | 6;
    const normalizedDevice = deviceId && deviceId.trim().length > 0 ? deviceId.trim() : 'default';

    const prev = this.session.mixer.channels[channelIndex];
    const next: ChannelMixerState = {
      ...prev,
      audioInputDeviceId: normalizedDevice,
      audioInputChannel: clampedInput,
    };
    this.session.mixer.channels[channelIndex] = next;
    this.kernel?.setChannelState(channelIndex, next);
    this.postWorkletMessage({ type: 'channel', index: channelIndex, params: { ...next } });

    if (normalizedDevice !== 'test-synth') {
      if (!this.deviceStreams.size && clampedInput > this.availablePhysicalInputs) {
        this.setAvailablePhysicalInputs(clampedInput);
      }
      const md = this.getMediaDevicesApi();
      if (md?.getUserMedia && !this.deviceStreams.has(normalizedDevice)) {
        const res = await this.connectAudioInputDevice(normalizedDevice);
        if (!res.ok) {
          this.rebuildInputRoutingMatrix();
          this.onUpdate?.();
          return { ok: false, error: res.error };
        }
      } else {
        this.externalSourceMode = 'microphone';
      }
    } else if (this.canCreateAudioContextInEnv()) {
      this.audioInputError = null;
      await this.ensureAudioContext();
    }

    this.rebuildInputRoutingMatrix();
    this.onUpdate?.();
    return { ok: true };
  }

  public async setExternalSourceMode(mode: 'microphone' | 'test-synth'): Promise<void> {
    this.externalSourceMode = mode;
    if (mode === 'test-synth') {
      await this.ensureAudioContext();
      this.applyAvailablePhysicalInputsCount(1);
    } else {
      this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
    }
    this.rebuildInputRoutingMatrix();
    this.onUpdate?.();
  }

  public async triggerTestSynthNote(freqHz: number, durationSec = 0.4): Promise<void> {
    const ctx = await this.ensureAudioContext();
    if (!this.testSynthGain) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freqHz, now);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freqHz * 1.003, now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(480, now + durationSec);

    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.55, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(env);
    env.connect(this.testSynthGain);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + durationSec + 0.02);
    osc2.stop(now + durationSec + 0.02);
  }

  public getSnapshot(): EngineUiSnapshot {
    const tSnap = this.syncTransportSlot();
    const activeTelemetry = this.getActiveTelemetrySnapshot();
    const compat = this.getCassetteCompatibilityAnalysis();
    return {
      session: this.session,
      cassette: this.cassette,
      secondaryCassette: this.secondaryCassette,
      reelGeometry: this.syncReelGeometrySlot(tSnap),
      trackSignalActivity: this.trackSignalActivity,
      telemetry: activeTelemetry,
      availablePhysicalInputs: this.availablePhysicalInputs,
      externalSourceMode: this.externalSourceMode,
      micConnected: this.micStream !== null || this.deviceStreams.size > 0,
      micPermissionState: this.micPermissionState,
      audioInputDevices: this.listAudioInputDevices(),
      hasEnumeratedAudioDevices: this.hasEnumeratedDeviceLabels,
      pedalArmed: true,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      accessInserts: this.accessInsertsState.slice(0, this.hardwareConfig.controls.channelCount),
      universalRouting: this.ensureUniversalRouting(),
      machineProfile: this.hardwareConfig.capabilities,
      hardwareConfig: this.hardwareConfig,
      signalArchitecture: this.getSignalArchitecture(),
      cassetteCompatibility: compat,
      transferAvailability: compat.availableTransfers as TransferProcedureAvailability[],
      experimentalLabConfig: this.experimentalLabConfig,
      headCouplerSnapshot: this.getHeadCouplerSnapshot(),
      automation: this.getAutomationState(),
      realtimeMixdown: this.getRealtimeMixdownStatus(),
      audioBackend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: PROJECT_SAMPLE_RATE,
      pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
      workletError: this.workletError,
      audioInputError: this.audioInputError,
      loop: this.getNormalizedSessionLoop(),
      loopError: this.loopError,
      availableMaterialMeters: this.getAvailableMaterialMeters(),
      performanceProfile: this.performanceProfileState,
      performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
      performanceStats: this.getPerformanceStats(),
    };
  }

  private isPermanentReferenceProtected(): boolean {
    return Boolean(this.cassette?.isPermanentReference);
  }

  private isPrimaryTapeWriteProtected(): boolean {
    return Boolean(
      this.cassette?.isPermanentReference || this.cassette?.shellState?.writeProtected
    );
  }

  private isSecondaryTapeWriteProtected(): boolean {
    return Boolean(
      this.secondaryCassette?.isPermanentReference ||
        this.secondaryCassette?.shellState?.writeProtected
    );
  }

  private getEffectiveCassetteBiasOffset(
    cassette: CassetteState = this.cassette,
    machineNominalBias = 0.5
  ): number {
    const profile = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];
    const optimal = profile.optimalBias.value;
    const recordedBias = cassette.recordedBiasTrim ?? optimal;
    return Math.max(0.05, Math.min(0.95, machineNominalBias + (recordedBias - optimal)));
  }

  private syncClarionSecondaryExtensionId(): void {
    if (
      this.hardwareConfig.identity.machineId !== 'clarion-5500' ||
      !this.secondaryCassette
    ) {
      return;
    }
    const prev = this.getClarion5500Extension();
    if (prev.secondaryCassetteId === this.secondaryCassette.id) return;
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'clarion-5500': {
        ...prev,
        secondaryCassetteId: this.secondaryCassette.id,
      },
    };
  }

  private getPermanentReferenceWriteBlockError(): string {
    return 'Cinta de referencia permanente protegida contra borrado, grabación o modificación. Duplicá como copia editable para modificar.';
  }

  private getPrimaryTapeWriteBlockError(): string {
    if (this.cassette?.isPermanentReference) {
      return this.getPermanentReferenceWriteBlockError();
    }
    return 'Cassette protegido contra escritura (lengüeta física de protección activa). Desactivá la protección o usá otro cassette para grabar.';
  }

  private getActiveMachineNrSystemForCompatibility(): PortastudioHardwareConfig['noiseReduction']['system'] {
    if (this.hardwareConfig.noiseReduction.system === 'dbx-type-ii') {
      return this.session.mixer.dbxGlobalEnabled ? 'dbx-type-ii' : 'none';
    }
    if (this.hardwareConfig.noiseReduction.system === 'dolby-c') {
      return this.session.mixer.dolbyCServiceBypass ? 'none' : 'dolby-c';
    }
    if (this.hardwareConfig.noiseReduction.system === 'dolby-b') {
      return this.isDolbyBEnabled() ? 'dolby-b' : 'none';
    }
    if (this.hardwareConfig.noiseReduction.system === 'dolby-b-c') {
      const m0 = this.getYamahaTrackDolbyMode(0);
      if (m0 === 'dolby-c') return 'dolby-c';
      if (m0 === 'dolby-b') return 'dolby-b';
      return 'none';
    }
    return 'none';
  }

  private getHeadCouplingPayload(): {
    cassette: CassetteState;
    activeMachineSpeedMps: number;
    experimentalLab: ExperimentalLabConfig;
  } {
    return {
      cassette: this.cassette,
      activeMachineSpeedMps: this.getActiveNominalSpeedMetersPerSec(),
      experimentalLab: this.experimentalLabConfig,
    };
  }

  private syncPreviewHeadCoupler(): void {
    this.previewHeadCoupler.configure({
      cassette: this.cassette,
      hardwareConfig: this.hardwareConfig,
      activeMachineSpeedMps: this.getActiveNominalSpeedMetersPerSec(),
      experimentalLab: this.experimentalLabConfig,
    });
  }

  private pushHeadCouplingToBackends(): void {
    this.syncPreviewHeadCoupler();
    const payload = this.getHeadCouplingPayload();
    this.kernel?.configureHeadCoupling(payload);
    this.postWorkletMessage({ type: 'headCoupling', ...payload });
  }

  public getHeadCouplerSnapshot(): PhysicalHeadCouplerSnapshot {
    return this.previewHeadCoupler.getSnapshot();
  }

  public getExperimentalLabConfig(): ExperimentalLabConfig {
    return this.experimentalLabConfig;
  }

  public setExperimentalLabConfig(patch: Partial<ExperimentalLabConfig>): ExperimentalLabConfig {
    this.experimentalLabConfig = sanitizeExperimentalLabConfig({
      ...this.experimentalLabConfig,
      ...patch,
    });
    this.pushHeadCouplingToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return this.experimentalLabConfig;
  }

  public analyzeCassetteBundleCompatibility(bundle: StoredCassetteBundle): TapeCompatibilityAnalysis {
    return analyzeTapeCompatibility(bundle.state, this.hardwareConfig, {
      activeMachineSpeedIps: this.transport.getTapeSpeedIps(),
      activeMachineNrSystem: this.getActiveMachineNrSystemForCompatibility(),
      experimentalLab: this.experimentalLabConfig,
    });
  }

  public getCassetteCompatibilityAnalysis(): TapeCompatibilityAnalysis {
    return analyzeTapeCompatibility(this.cassette, this.hardwareConfig, {
      activeMachineSpeedIps: this.transport.getTapeSpeedIps(),
      activeMachineNrSystem: this.getActiveMachineNrSystemForCompatibility(),
      experimentalLab: this.experimentalLabConfig,
    });
  }

  public getTransferAvailability(): TransferProcedureAvailability[] {
    return [...this.getCassetteCompatibilityAnalysis().availableTransfers];
  }

  public createPermanentReferenceCassetteBundle(sourceMachineId?: MachineId): StoredCassetteBundle {
    const requestedId = sourceMachineId ?? CANONICAL_PERMANENT_REFERENCE_MACHINE_ID;
    const resolved = this.caseHost.resolveMachine(requestedId);
    const refCfg = resolved.hardwareConfig;
    const isCanonical = refCfg.identity.machineId === CANONICAL_PERMANENT_REFERENCE_MACHINE_ID;

    if (isCanonical) {
      const cachedCanonical = this.caseHost.getPermanentReferenceBundle();
      if (cachedCanonical) {
        return cachedCanonical;
      }
    }

    const sampleRate = PROJECT_SAMPLE_RATE;
    const stems = generateDemoFourTrackSession(sampleRate);
    const trackCount = refCfg.controls.trackCount;
    const speedMps = refCfg.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    const isYamaha = refCfg.identity.machineId === 'yamaha-mt44';
    const isClarion = refCfg.identity.machineId === 'clarion-5500';
    const isFostexX15 = refCfg.identity.machineId === 'fostex-x15';

    const refCassetteBase = createCassetteState({
      id: isCanonical
        ? 'cas-ref-permanent-1982-tascam-246'
        : `cas-ref-permanent-1982-${refCfg.identity.machineId}`,
      label: `REFERENCIA PERMANENTE 1982 · ${refCfg.identity.shortName}`,
      formulationId: 'tdk-sa',
      lengthCode: refCfg.cassette.defaultLengthCode,
      hardwareConfig: refCfg,
    });

    const refNr: PortastudioHardwareConfig['noiseReduction']['system'] =
      refCfg.noiseReduction.system === 'dbx-type-ii' && refCfg.noiseReduction.enabledByDefault
        ? 'dbx-type-ii'
        : refCfg.noiseReduction.system === 'dolby-c'
        ? 'dolby-c'
        : refCfg.noiseReduction.system === 'dolby-b' && refCfg.noiseReduction.enabledByDefault
        ? 'dolby-b'
        : refCfg.noiseReduction.system === 'dolby-b-c'
        ? 'dolby-b'
        : 'none';

    const refCassette: CassetteState = {
      ...refCassetteBase,
      isPermanentReference: true,
      referenceMaterialId: isCanonical
        ? CANONICAL_PERMANENT_REFERENCE_MATERIAL_ID
        : `case-ref-1982-${refCfg.identity.machineId}-4track`,
      recordedSpeedIps: refCfg.tapeSpeed.nominalSpeedIps,
      recordedSpeedMetersPerSec: speedMps,
      recordedOrientation: refCfg.cassette.defaultFormatSpec.unidirectional
        ? 'unidirectional-forward'
        : 'bidirectional',
      recordedPhysicalDistribution: buildRecordedPhysicalDistribution(
        refCassetteBase.format,
        trackCount,
        CANONICAL_PERMANENT_REFERENCE_INSTRUMENTS
      ),
      recordedNrSystem: refNr,
      recordedEqMicroseconds: refCfg.heads.tapeEqMicroseconds.value,
      recordedAzimuthDeg: 0,
      recordedTrackCount: trackCount,
      recordedFormulationId: 'tdk-sa',
      recordedBiasTrim: 0.5,
      recordedCalibrationTrimDb: 0,
      sourceMachineLabel: refCfg.identity.shortName,
    };

    const refTape = new SparseTapeMedium(
      refCassette.totalLengthMeters,
      speedMps,
      sampleRate,
      trackCount
    );

    const activeStemCount = Math.min(4, trackCount);
    for (let ch = 0; ch < activeStemCount; ch++) {
      let encoder: { processSample: (x: number) => number } | null = null;
      if (refNr === 'dbx-type-ii') {
        encoder = new DbxTypeIIEncoder(sampleRate);
      } else if (refNr === 'dolby-c') {
        encoder = new DolbyCEncoder(sampleRate);
      } else if (refNr === 'dolby-b') {
        if (isYamaha) {
          const mtCh = new Mt44DolbyNe652Channel(sampleRate);
          mtCh.setMode('dolby-b');
          encoder = { processSample: (x: number) => mtCh.processEncodeSample(x) };
        } else if (isFostexX15) {
          encoder = new DolbyBEncoder(sampleRate, FOSTEX_X15_DOLBY_B_CONFIG);
        } else {
          encoder = new DolbyBEncoder(sampleRate);
        }
      }

      const preamp = !isYamaha ? createChannelPreamp(sampleRate, refCfg.preamp) : null;
      preamp?.setTrimDb(0, true);
      const eq246 =
        !isYamaha && refCfg.equalizer.circuitModel === 'tascam-246'
          ? new ParametricEq246(sampleRate, refCfg.equalizer)
          : null;
      eq246?.update(250, 0, 3000, 0, true);

      const mtTape = isYamaha ? new Mt44MagneticTapeChannel(sampleRate, ch) : null;
      if (mtTape) {
        mtTape.configureCassetteProfile('tdk-sa', 0.5, 1.0);
      }
      const tapeStage = isYamaha ? null : new MagneticTapeStage(sampleRate, refCfg.tapeStage, ch);
      tapeStage?.configure('tdk-sa', 0.5, 1.0, isClarion || isFostexX15 ? 70 : undefined);
      if (isFostexX15) {
        tapeStage?.setTapeSpeedRatio(0.5);
      }

      const src = stems[ch];
      const dst = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) {
        const nominal = src[i] * NOMINAL_0VU_INTERNAL;
        const preamped = preamp ? preamp.processSample(nominal, true) : nominal;
        const eqOut = eq246 ? eq246.processSample(preamped) : preamped;
        const enc = encoder ? encoder.processSample(eqOut) : eqOut;
        dst[i] = mtTape ? mtTape.processRecordSample(enc, false) : tapeStage!.processRecordSample(enc);
      }
      refTape.writeBlock(ch, 0, dst, dst.length);
    }

    const maxActiveSeconds = Math.max(
      refCassette.durationMinutes * 60,
      stems[0].length / sampleRate + 1
    );
    const bundle: StoredCassetteBundle = {
      state: refCassette,
      sampleRate,
      chunks: serializeTapeMediumToChunks(refTape, maxActiveSeconds, sampleRate),
      updatedAtMs: Date.now(),
    };

    if (isCanonical) {
      this.caseHost.setPermanentReferenceBundle(bundle);
      if (typeof indexedDB !== 'undefined') {
        void saveCassetteToLibrary(bundle).catch(() => {});
      }
    }

    return bundle;
  }

  public async hydratePermanentReferenceFromLibrary(): Promise<StoredCassetteBundle> {
    const cachedCanonical = this.caseHost.getPermanentReferenceBundle();
    if (cachedCanonical) {
      return cachedCanonical;
    }
    if (typeof indexedDB !== 'undefined') {
      try {
        const stored = await getCassetteFromLibrary('cas-ref-permanent-1982-tascam-246');
        if (stored && Array.isArray(stored.chunks) && stored.chunks.length > 0) {
          this.caseHost.setPermanentReferenceBundle(stored);
          return stored;
        }
      } catch {
        // Fallback to initial creation below if IndexedDB read fails
      }
    }
    return this.createPermanentReferenceCassetteBundle(CANONICAL_PERMANENT_REFERENCE_MACHINE_ID);
  }

  private configureActiveSessionForMountedPermanentReference(): void {
    const activeStemCount = Math.min(
      4,
      this.cassette.recordedTrackCount ?? this.hardwareConfig.controls.trackCount
    );
    const refSpeed =
      this.cassette.recordedSpeedMetersPerSec ??
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    const refSeconds =
      generateDemoFourTrackSession(PROJECT_SAMPLE_RATE)[0].length / PROJECT_SAMPLE_RATE;
    const refEndMeters = nominalSecondsToMeters(refSeconds, refSpeed);

    for (let t = 0; t < this.session.tracks.length; t++) {
      this.session.tracks[t].recordings = [];
      if (t < activeStemCount) {
        this.recordingEngine.commitRecordedRegion({
          session: this.session,
          cassette: this.cassette,
          trackIndex: t as 0 | 1 | 2 | 3,
          startMeters: 0,
          endMeters: refEndMeters,
          generation: 1,
          recordingLevel: 0,
          dbxEnabled: this.cassette.recordedNrSystem === 'dbx-type-ii',
          nrMode:
            this.cassette.recordedNrSystem === 'dolby-c'
              ? 'dolby-c'
              : this.cassette.recordedNrSystem === 'dolby-b'
              ? 'dolby-b'
              : 'off',
          eraseState: 'clean',
          operationType: 'record',
        });
      }
    }

    for (let ch = 0; ch < Math.min(activeStemCount, this.session.mixer.channels.length); ch++) {
      this.session.mixer.channels[ch] = {
        ...this.session.mixer.channels[ch],
        inputSelect: 'tape',
        recArmed: false,
      };
    }

    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      this.syncYamahaRecordedRegionsFromSession();
      const ext = this.getYamahaMt44Extension();
      const mm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      const syncedExt = normalizeYamahaMt44SystemSessionExtension({
        ...ext,
        mt44: {
          ...ext.mt44,
          tracks: ext.mt44.tracks.map((tr) => ({
            ...tr,
            mode: 'play' as const,
          })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
        mm30: {
          ...mm30,
          channels: mm30.channels.map((ch) => ({
            ...ch,
            inputSource: 'tape' as const,
          })),
        } as unknown as Record<string, unknown>,
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': syncedExt,
      };
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const ext = this.getClarion5500Extension();
      const syncedExt = normalizeClarion5500SystemSessionExtension({
        ...ext,
        xd5500: {
          ...ext.xd5500,
          punchInArmed: false,
          channels: ext.xd5500.channels.map((ch) => ({
            ...ch,
            mode: 'play' as const,
          })) as Clarion5500SystemSessionExtension['xd5500']['channels'],
        },
        xa5500: {
          ...ext.xa5500,
          channels: ext.xa5500.channels.map((ch) => ({
            ...ch,
            inputSource: 'xd-tape' as const,
          })) as Clarion5500SystemSessionExtension['xa5500']['channels'],
        },
        interconnect: {
          ...ext.interconnect,
          xaMasterOutToXdRecord: false,
        },
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'clarion-5500': syncedExt,
      };
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const ext = this.getFostexX15Extension();
      const syncedExt = normalizeFostexX15SystemSessionExtension({
        ...ext,
        channels: [
          { ...ext.channels[0], inputSelect: 'tape' as const, recAssign: 'safe' as const },
          { ...ext.channels[1], inputSelect: 'tape' as const, recAssign: 'safe' as const },
        ],
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'fostex-x15': syncedExt,
      };
    }
  }

  public recallPermanentReferenceCassette(sourceMachineId?: MachineId): {
    ok: boolean;
    error?: string;
    compatibility: TapeCompatibilityAnalysis;
  } {
    const bundle = this.createPermanentReferenceCassetteBundle(sourceMachineId);
    const compatibility = this.analyzeCassetteBundleCompatibility(bundle);
    const ins = this.insertCassetteBundle(bundle);
    if (!ins.ok) {
      return {
        ok: false,
        error: ins.error,
        compatibility,
      };
    }

    this.configureActiveSessionForMountedPermanentReference();

    this.session.history.push({
      id: `op-ref-recall-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      type: 'insert-cassette',
      detail: `Cinta de referencia permanente montada (${this.cassette.sourceMachineLabel ?? this.cassette.originMachineId}).`,
    });

    this.recomputeTrackSignalActivity();
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return {
      ok: true,
      compatibility,
    };
  }

  public duplicatePermanentReferenceToEditable(newLabel?: string): {
    ok: boolean;
    error?: string;
    bundle: StoredCassetteBundle;
  } {
    const cleanLabel =
      newLabel?.trim() || `${this.cassette.shellState.label.replace(/\s*\(Copia editable\)$/, '')} (Copia editable)`;
    const provenance: TransferProvenanceRecord = {
      id: `xfer-ref-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      procedure: 'permanent-reference-copy',
      sourceCassetteId: this.cassette.id,
      sourceMachineId: this.cassette.originMachineId,
      targetMachineId: this.hardwareConfig.identity.machineId,
      trackMapping: Array.from(
        { length: Math.min(4, this.tape.trackCount) },
        (_, i) => ({ sourceTrack: i + 1, targetTrack: i + 1 })
      ),
      speedRatioApplied: 1,
      notes: 'Duplicación no destructiva de cinta de referencia permanente a soporte editable.',
    };

    const nextCassette: CassetteState = {
      ...JSON.parse(JSON.stringify(this.cassette)) as CassetteState,
      id: `cas-edit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      isPermanentReference: false,
      shellState: {
        ...this.cassette.shellState,
        label: cleanLabel,
        writeProtected: false,
      },
      transferHistory: [...(this.cassette.transferHistory ?? []), provenance],
      history: {
        entries: [
          ...this.cassette.history.entries,
          {
            id: `hist-dup-${Date.now()}`,
            timestampIso: new Date().toISOString(),
            kind: 'transferred',
            description: provenance.notes,
          },
        ],
      },
    };

    const maxActiveSeconds = Math.max(
      this.cassette.durationMinutes * 60,
      this.tape.totalSamplesPerTrack / Math.max(1, this.session.sampleRate)
    );
    const bundle: StoredCassetteBundle = {
      state: nextCassette,
      sampleRate: this.session.sampleRate,
      chunks: serializeTapeMediumToChunks(this.tape, maxActiveSeconds, this.session.sampleRate),
      updatedAtMs: Date.now(),
    };

    const mounted = this.insertCassetteBundle(bundle);
    if (!mounted.ok) {
      return { ok: false, error: mounted.error, bundle };
    }
    return { ok: true, bundle };
  }

  public executeTapeTransfer(
    procedure: TransferProcedureId,
    options?: {
      targetMachineId?: MachineId;
      label?: string;
      sourceTracks?: number[];
      mountResult?: boolean;
    }
  ): {
    ok: boolean;
    error?: string;
    bundle?: StoredCassetteBundle;
    provenance?: TransferProvenanceRecord;
  } {
    if (procedure === 'permanent-reference-copy') {
      const res = this.duplicatePermanentReferenceToEditable(options?.label);
      const latestProv = res.bundle.state.transferHistory?.[res.bundle.state.transferHistory.length - 1];
      return {
        ok: res.ok,
        error: res.error,
        bundle: res.bundle,
        provenance: latestProv,
      };
    }

    const compat = this.getCassetteCompatibilityAnalysis();
    const targetResolved = this.caseHost.resolveMachine(
      options?.targetMachineId ?? this.hardwareConfig.identity.machineId
    );
    const targetCfg = targetResolved.hardwareConfig;
    const sampleRate = this.session.sampleRate || PROJECT_SAMPLE_RATE;

    if (procedure === 'compatible-tape-dub') {
      const targetGeom = getPhysicalTapeGeometry(targetCfg.cassette.defaultFormatSpec.formatId);
      if (
        compat.tapeGeometry.mediumFamily !== targetGeom.mediumFamily ||
        Math.abs(compat.tapeGeometry.tapeWidthMm - targetGeom.tapeWidthMm) >= 0.05
      ) {
        return {
          ok: false,
          error: `Duplicado físico incompatible: ${compat.tapeGeometry.mediumLabel} (${compat.tapeGeometry.tapeWidthMm} mm) no corresponde a ${targetCfg.identity.shortName} (${targetGeom.tapeWidthMm} mm). Usá salida de línea o Master estéreo.`,
        };
      }
    }

    // Determine source playback reader machine (either current machine if mountable/lab-enabled, or cassette origin machine for analog line-out transfer)
    const canReadOnCurrent = compat.canMountNormally || this.experimentalLabConfig.enabled;
    const sourceCfg = canReadOnCurrent
      ? this.hardwareConfig
      : this.caseHost.resolveMachine(this.cassette.originMachineId as MachineId).hardwareConfig;

    const maxEndMeters = Math.max(
      this.session.tracks.reduce(
        (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
        0
      ),
      0.5
    );
    const sourceHostSpeed = canReadOnCurrent
      ? this.getActiveNominalSpeedMetersPerSec()
      : sourceCfg.tapeSpeed.nominalSpeedMetersPerSec;
    const durationSec = Math.max(
      2,
      Math.min(180, metersToNominalSeconds(maxEndMeters, sourceHostSpeed))
    );
    const totalSamples = Math.max(1024, Math.ceil(durationSec * sampleRate));

    const targetCassetteBase = createCassetteState({
      id: `cas-xfer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label:
        options?.label?.trim() ||
        `${this.cassette.shellState.label} → ${targetCfg.identity.shortName}`,
      formulationId: this.cassette.formulationId,
      lengthCode: targetCfg.cassette.defaultLengthCode,
      hardwareConfig: targetCfg,
    });
    const targetSpeedMps = targetCfg.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    const targetTrackCount = targetCfg.controls.trackCount;
    const targetTape = new SparseTapeMedium(
      targetCassetteBase.totalLengthMeters,
      targetSpeedMps,
      sampleRate,
      targetTrackCount
    );

    const isTargetYamaha = targetCfg.identity.machineId === 'yamaha-mt44';
    const isTargetClarion = targetCfg.identity.machineId === 'clarion-5500';
    const isTargetX15 = targetCfg.identity.machineId === 'fostex-x15';
    const targetNr: PortastudioHardwareConfig['noiseReduction']['system'] =
      targetCfg.noiseReduction.system === 'dbx-type-ii' && targetCfg.noiseReduction.enabledByDefault
        ? 'dbx-type-ii'
        : targetCfg.noiseReduction.system === 'dolby-c'
        ? 'dolby-c'
        : targetCfg.noiseReduction.system === 'dolby-b' && targetCfg.noiseReduction.enabledByDefault
        ? 'dolby-b'
        : targetCfg.noiseReduction.system === 'dolby-b-c'
        ? 'dolby-b'
        : 'none';

    const createTargetPrintChain = (trackIdx: number) => {
      let encoder: { processSample: (x: number) => number } | null = null;
      if (targetNr === 'dbx-type-ii') encoder = new DbxTypeIIEncoder(sampleRate);
      else if (targetNr === 'dolby-c') encoder = new DolbyCEncoder(sampleRate);
      else if (targetNr === 'dolby-b') {
        if (isTargetYamaha) {
          const mtCh = new Mt44DolbyNe652Channel(sampleRate);
          mtCh.setMode('dolby-b');
          encoder = { processSample: (x: number) => mtCh.processEncodeSample(x) };
        } else if (isTargetX15) {
          encoder = new DolbyBEncoder(sampleRate, FOSTEX_X15_DOLBY_B_CONFIG);
        } else {
          encoder = new DolbyBEncoder(sampleRate);
        }
      }
      const mtTape = isTargetYamaha ? new Mt44MagneticTapeChannel(sampleRate, trackIdx) : null;
      if (mtTape) mtTape.configureCassetteProfile(targetCassetteBase.formulationId, 0.5, 1.0);
      const tapeStage = isTargetYamaha
        ? null
        : new MagneticTapeStage(sampleRate, targetCfg.tapeStage, trackIdx);
      tapeStage?.configure(
        targetCassetteBase.formulationId,
        0.5,
        1.0,
        isTargetClarion || isTargetX15 ? 70 : undefined
      );
      if (isTargetX15) tapeStage?.setTapeSpeedRatio(0.5);
      return {
        processSample: (s: number) => {
          const enc = encoder ? encoder.processSample(s) : s;
          return mtTape ? mtTape.processRecordSample(enc, false) : tapeStage!.processRecordSample(enc);
        },
      };
    };

    const trackMapping: Array<{ sourceTrack: number; targetTrack: number }> = [];

    if (
      procedure === 'line-outs-direct' ||
      procedure === 'stereo-master-out' ||
      procedure === 'bounce-mixdown'
    ) {
      const srcTransport = new TransportEngine(
        this.cassette.totalLengthMeters,
        sourceCfg.transport,
        sourceCfg.cassette.defaultFormatSpec,
        extractTransportControls(sourceCfg.controls)
      );
      if (canReadOnCurrent && sourceCfg.controls.hasDualTapeSpeed) {
        srcTransport.setTapeSpeedIps(this.transport.getTapeSpeedIps());
      }
      const srcKernel = new Tascam244DspKernel(
        sampleRate,
        this.tape,
        srcTransport,
        sourceCfg,
        canReadOnCurrent ? this.secondaryTape : null
      );
      srcKernel.setMonitoringMode('remix');
      srcKernel.setMasterFader(this.session.mixer.masterFader, true);
      srcKernel.setAuxReturnGain(this.auxReturnGainState, true);
      srcKernel.setCassetteProfile(
        this.cassette.formulationId,
        this.getEffectiveCassetteBiasOffset(),
        this.cassette.magneticState.coercivityRetention,
        this.cassette.defects,
        this.cassette.recordedCalibrationTrimDb ?? 0,
        this.isPrimaryTapeWriteProtected()
      );
      srcKernel.configureHeadCoupling({
        cassette: this.cassette,
        activeMachineSpeedMps: sourceHostSpeed,
        experimentalLab: canReadOnCurrent ? this.experimentalLabConfig : DEFAULT_EXPERIMENTAL_LAB_CONFIG,
      });
      if (procedure === 'stereo-master-out' || procedure === 'bounce-mixdown') {
        srcKernel.setAutomationState(this.getAutomationState());
      }
      const requestedTracks =
        options?.sourceTracks && options.sourceTracks.length > 0
          ? options.sourceTracks
          : null;
      const chCount = Math.min(srcKernel.channelCount, this.session.mixer.channels.length);
      for (let i = 0; i < chCount; i++) {
        const curCh = this.session.mixer.channels[i];
        const included = requestedTracks ? requestedTracks.includes(i) : true;
        srcKernel.setChannelState(
          i,
          {
            ...curCh,
            inputSelect: included && i < this.tape.trackCount ? 'tape' : curCh.inputSelect,
            mute: !included ? true : curCh.mute,
            fader: curCh.fader > 0.05 ? curCh.fader : 0.72,
            monitorEnabled: false,
            monitorLevel: 0,
          },
          true
        );
      }
      srcTransport.pressPlay();
      const rendered = renderKernelOffline({
        kernel: srcKernel,
        totalSamples,
        blockSize: 256,
        useLineOut: true,
      });

      const writeChCount = Math.min(2, targetTrackCount);
      for (let t = 0; t < writeChCount; t++) {
        const chain = createTargetPrintChain(t);
        const srcArr = t === 0 ? rendered.left : rendered.right;
        const dstArr = new Float32Array(totalSamples);
        for (let i = 0; i < totalSamples; i++) {
          dstArr[i] = chain.processSample(srcArr[i] / 2.5);
        }
        targetTape.writeBlock(t, 0, dstArr, totalSamples);
        trackMapping.push({ sourceTrack: t + 1, targetTrack: t + 1 });
      }
    } else {
      // 'individual-track-transfer' or 'compatible-tape-dub'
      const sourceCount = this.cassette.recordedTrackCount ?? compat.tapeGeometry.physicalAudioTrackCount;
      const maxPairable = Math.min(sourceCount, targetTrackCount);
      const selectedSources =
        options?.sourceTracks && options.sourceTracks.length > 0
          ? options.sourceTracks.slice(0, targetTrackCount)
          : Array.from({ length: maxPairable }, (_, i) => i);

      const readerCoupler = new PhysicalTapeHeadCoupler(sampleRate);
      readerCoupler.configure({
        cassette: this.cassette,
        hardwareConfig: sourceCfg,
        activeMachineSpeedMps: sourceHostSpeed,
        experimentalLab: canReadOnCurrent ? this.experimentalLabConfig : DEFAULT_EXPERIMENTAL_LAB_CONFIG,
      });
      const recSpeedMps =
        this.cassette.recordedSpeedMetersPerSec ?? compat.tapeGeometry.nominalSpeedCmPerSec / 100;

      for (let targetIdx = 0; targetIdx < selectedSources.length && targetIdx < targetTrackCount; targetIdx++) {
        const srcIdx = selectedSources[targetIdx];
        const chain = createTargetPrintChain(targetIdx);
        const dstArr = new Float32Array(totalSamples);
        for (let i = 0; i < totalSamples; i++) {
          const posMeters = (i / sampleRate) * recSpeedMps;
          const rawCoupled = readerCoupler.readCoupledTrackSample(
            this.tape,
            srcIdx,
            posMeters,
            true
          );
          dstArr[targetIdx >= 0 ? i : i] = chain.processSample(rawCoupled);
        }
        targetTape.writeBlock(targetIdx, 0, dstArr, totalSamples);
        trackMapping.push({ sourceTrack: srcIdx + 1, targetTrack: targetIdx + 1 });
      }
    }

    const provenance: TransferProvenanceRecord = {
      id: `xfer-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      procedure:
        procedure === 'bounce-mixdown'
          ? 'stereo-master-out'
          : procedure,
      sourceCassetteId: this.cassette.id,
      sourceMachineId: this.cassette.originMachineId,
      targetMachineId: targetCfg.identity.machineId,
      trackMapping,
      speedRatioApplied: Number(compat.playbackRateMultiplier.toFixed(4)),
      notes: `Transferencia "${procedure}" desde ${this.cassette.sourceMachineLabel ?? this.cassette.originMachineId} hacia ${targetCfg.identity.shortName} sin alterar el soporte original.`,
    };

    const transferredState: CassetteState = {
      ...targetCassetteBase,
      isPermanentReference: false,
      recordedSpeedIps: targetCfg.tapeSpeed.nominalSpeedIps,
      recordedSpeedMetersPerSec: targetSpeedMps,
      recordedNrSystem: targetNr,
      recordedEqMicroseconds: targetCfg.heads.tapeEqMicroseconds.value,
      recordedTrackCount: targetTrackCount,
      sourceMachineLabel: targetCfg.identity.shortName,
      transferHistory: [...(this.cassette.transferHistory ?? []), provenance],
      history: {
        entries: [
          ...targetCassetteBase.history.entries,
          {
            id: `hist-xfer-${Date.now()}`,
            timestampIso: new Date().toISOString(),
            kind: 'transferred',
            description: provenance.notes,
            tracks: trackMapping.map((m) => m.targetTrack),
          },
        ],
      },
    };

    const bundle: StoredCassetteBundle = {
      state: transferredState,
      sampleRate,
      chunks: serializeTapeMediumToChunks(targetTape, Math.max(durationSec + 2, 10), sampleRate),
      updatedAtMs: Date.now(),
    };

    const shouldMount =
      options?.mountResult !== false &&
      (targetCfg.identity.machineId === this.hardwareConfig.identity.machineId ||
        this.analyzeCassetteBundleCompatibility(bundle).canMountNormally);

    if (shouldMount) {
      const ins = this.insertCassetteBundle(bundle);
      if (!ins.ok) {
        return { ok: false, error: ins.error, bundle, provenance };
      }
      const transferEndMeters = nominalSecondsToMeters(totalSamples / sampleRate, targetSpeedMps);
      for (let t = 0; t < this.session.tracks.length; t++) {
        this.session.tracks[t].recordings = [];
      }
      for (const m of trackMapping) {
        const trIdx = (m.targetTrack - 1) as 0 | 1 | 2 | 3;
        if (trIdx >= 0 && trIdx < this.session.tracks.length) {
          this.recordingEngine.commitRecordedRegion({
            session: this.session,
            cassette: this.cassette,
            trackIndex: trIdx,
            startMeters: 0,
            endMeters: transferEndMeters,
            generation: 1,
            recordingLevel: 0,
            dbxEnabled: targetNr === 'dbx-type-ii',
            nrMode: targetNr === 'dolby-c' ? 'dolby-c' : targetNr === 'dolby-b' ? 'dolby-b' : 'off',
            eraseState: 'clean',
            operationType: 'record',
          });
          if (this.session.mixer.channels[trIdx]) {
            this.session.mixer.channels[trIdx] = {
              ...this.session.mixer.channels[trIdx],
              inputSelect: 'tape',
              recArmed: false,
            };
          }
        }
      }
      this.recomputeTrackSignalActivity();
      this.syncSessionToKernel(true, 'none');
      this.persistCurrentWorkspaceToCase();
      this.notifyAllListeners();
    }

    return {
      ok: true,
      bundle,
      provenance,
    };
  }

  // ---- C.A.S.E. Automation System ----

  public getAudioClockPositionMeters(): number {
    const snap = this.transport.getSnapshot();
    const maxLen = Math.max(0.1, this.cassette.totalLengthMeters);
    if (
      this.ctx &&
      this.ctx.state === 'running' &&
      Number.isFinite(this.ctx.currentTime) &&
      typeof this.lastTelemetryAudioCtxTimeSec === 'number' &&
      Number.isFinite(this.lastTelemetryAudioCtxTimeSec) &&
      (this.lastTelemetryTransportState === 'PLAY' ||
        this.lastTelemetryTransportState === 'RECORD')
    ) {
      const dtSec = Math.max(0, Math.min(0.25, this.ctx.currentTime - this.lastTelemetryAudioCtxTimeSec));
      const vel =
        Math.abs(this.lastTelemetryVelocityMps) > 1e-6
          ? this.lastTelemetryVelocityMps
          : this.getActiveNominalSpeedMetersPerSec();
      const basePos = Number.isFinite(this.lastTelemetryPosMeters)
        ? this.lastTelemetryPosMeters
        : snap.positionMeters;
      return Math.max(0, Math.min(maxLen, basePos + dtSec * vel));
    }
    return Math.max(0, Math.min(maxLen, snap.positionMeters));
  }

  private getAutomationContext(): AutomationHardwareContext {
    return {
      routingConfig: this.session.universalRouting,
      hardwareConfig: this.hardwareConfig,
      session: this.session,
    };
  }

  public getAutomationState(): CaseAutomationState {
    const clean = sanitizeCaseAutomationState(
      this.session.automation,
      this.getAutomationContext()
    );
    this.session.automation = clean;
    return clean;
  }

  private pushAutomationToBackends(): void {
    const state = this.getAutomationState();
    this.kernel?.setAutomationState(state);
    this.postWorkletMessage({ type: 'automationState', automation: state });
  }

  public replaceAutomationState(nextState: CaseAutomationState, persist = true): CaseAutomationState {
    const clean = sanitizeCaseAutomationState(nextState, this.getAutomationContext());
    this.session.automation = clean;
    this.pushAutomationToBackends();
    if (persist) {
      this.persistCurrentWorkspaceToCase();
    }
    this.notifyAllListeners();
    return clean;
  }

  public setAutomationEnabled(enabled: boolean): CaseAutomationState {
    const next: CaseAutomationState = {
      ...this.getAutomationState(),
      enabled: Boolean(enabled),
    };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public setAutomationMode(mode: AutomationMode): CaseAutomationState {
    if (mode !== 'latch' && this.activeLatchedValues.size > 0) {
      this.commitLatchedAutomationPoints(this.getAudioClockPositionMeters());
    }
    const next: CaseAutomationState = {
      ...this.getAutomationState(),
      globalMode: mode,
    };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public setAutomationTouchReturnSeconds(seconds: number): CaseAutomationState {
    const clamped = Math.max(0.02, Math.min(5, Number.isFinite(seconds) ? seconds : DEFAULT_TOUCH_RETURN_SECONDS));
    const next: CaseAutomationState = {
      ...this.getAutomationState(),
      touchReturnSeconds: clamped,
    };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public setAutomationChannelConfig(
    channelNumber: number,
    patch: Partial<AutomationChannelConfig>
  ): CaseAutomationState {
    const cur = this.getAutomationState();
    const key = String(Math.max(1, Math.floor(channelNumber)));
    const prevCfg: AutomationChannelConfig = cur.channelConfigs?.[key] ?? {
      enabled: true,
      mode: 'inherit',
    };
    const nextCfg: AutomationChannelConfig = {
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prevCfg.enabled,
      mode: patch.mode !== undefined ? patch.mode : prevCfg.mode,
    };
    const next: CaseAutomationState = {
      ...cur,
      channelConfigs: {
        ...(cur.channelConfigs ?? {}),
        [key]: nextCfg,
      },
    };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public setAutomationTouch(target: AutomationTargetKey, touched: boolean): CaseAutomationState {
    const cur = this.getAutomationState();
    const touchedMap = { ...(cur.touchedTargets ?? {}) };
    const glidesMap = { ...(cur.touchReleaseGlides ?? {}) };
    const { mode: effMode } = getEffectiveAutomationMode(cur, target);
    const tState = this.transport.getState();
    const isPlaying = tState === 'PLAY' || tState === 'RECORD';

    if (touched) {
      touchedMap[target] = true;
      delete glidesMap[target];
    } else {
      delete touchedMap[target];
      if (isPlaying && effMode === 'touch') {
        const lane = cur.lanes.find((l) => l.target === target);
        if (lane && lane.points.length > 0) {
          const releasePos = this.getAudioClockPositionMeters();
          const curVal = extractCurrentTargetValueFromSession(
            target,
            this.session,
            this.hardwareConfig
          );
          const returnSec = Math.max(
            0.02,
            Math.min(5, cur.touchReturnSeconds ?? DEFAULT_TOUCH_RETURN_SECONDS)
          );
          const vel = Math.max(
            0.01,
            Math.abs(this.lastTelemetryVelocityMps) > 1e-4
              ? Math.abs(this.lastTelemetryVelocityMps)
              : this.getActiveNominalSpeedMetersPerSec()
          );
          const endPos = Math.min(
            Math.max(0.1, this.cassette.totalLengthMeters),
            releasePos + vel * returnSec
          );
          if (Number.isFinite(curVal) && endPos > releasePos + 1e-5) {
            glidesMap[target] = {
              startMeters: releasePos,
              endMeters: endPos,
              fromValue: curVal,
            };
          }
        }
      }
    }
    const next: CaseAutomationState = {
      ...cur,
      touchedTargets: touchedMap,
      touchReleaseGlides: glidesMap,
    };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.notifyAllListeners();
    return next;
  }

  private commitLatchedAutomationPoints(positionMeters: number): void {
    if (this.activeLatchedValues.size === 0) return;
    let cur = this.getAutomationState();
    const ctx = this.getAutomationContext();
    let changed = false;
    for (const [target, val] of this.activeLatchedValues.entries()) {
      const { enabled, mode } = getEffectiveAutomationMode(cur, target);
      if (enabled && mode === 'latch') {
        cur = upsertAutomationPoint(cur, target, positionMeters, val, 0.002, undefined, ctx);
        changed = true;
      }
    }
    this.activeLatchedValues.clear();
    if (changed) {
      this.session.automation = cur;
      this.pushAutomationToBackends();
      this.persistCurrentWorkspaceToCase();
    }
  }

  public upsertAutomationPoint(
    target: AutomationTargetKey,
    positionMeters: number,
    value: number
  ): CaseAutomationState {
    const next = upsertAutomationPoint(
      this.getAutomationState(),
      target,
      positionMeters,
      value,
      0.004,
      undefined,
      this.getAutomationContext()
    );
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public removeAutomationPoint(target: AutomationTargetKey, pointId: string): CaseAutomationState {
    const next = removeAutomationPoint(this.getAutomationState(), target, pointId);
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public clearAutomationLane(target: AutomationTargetKey): CaseAutomationState {
    const cur = clearAutomationLane(this.getAutomationState(), target);
    const glides = { ...(cur.touchReleaseGlides ?? {}) };
    delete glides[target];
    this.activeLatchedValues.delete(target);
    const next: CaseAutomationState = { ...cur, touchReleaseGlides: glides };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public setAutomationLaneConfig(
    target: AutomationTargetKey,
    patch: { bypassed?: boolean; mode?: 'inherit' | AutomationMode }
  ): CaseAutomationState {
    const cur = this.getAutomationState();
    const exists = cur.lanes.some((l) => l.target === target);
    const lanes = exists
      ? cur.lanes.map((lane) =>
          lane.target === target
            ? {
                ...lane,
                ...(patch.bypassed !== undefined ? { bypassed: patch.bypassed } : {}),
                ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
              }
            : lane
        )
      : [
          ...cur.lanes,
          (() => {
            const parts = target.startsWith('ch:') ? target.split(':') : null;
            const chIdx = parts && parts.length === 3 ? Number(parts[1]) - 1 : -1;
            const ch = chIdx >= 0 ? this.session.mixer.channels[chIdx] : undefined;
            const machineId = this.hardwareConfig.identity.machineId;
            const meta = describeAutomationTarget(
              target,
              this.session.universalRouting,
              this.hardwareConfig,
              ch?.eqModelId ?? machineId,
              ch?.preampModelId ?? machineId
            );
            return {
              id: `lane-${target}`,
              target,
              label: meta.label,
              min: meta.min,
              max: meta.max,
              defaultValue: meta.defaultValue,
              unit: meta.unit,
              stepCurve: meta.stepCurve,
              interpolation: meta.interpolation,
              bypassed: Boolean(patch.bypassed),
              mode: patch.mode ?? 'inherit',
              points: [],
            };
          })(),
        ];
    const next: CaseAutomationState = {
      ...cur,
      lanes,
    };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public listAutomatableTargets(): ListedAutomationTarget[] {
    return listAutomatableTargetsForSession(this.session, this.hardwareConfig);
  }

  public getAutomationTargetValue(target: AutomationTargetKey): number {
    return extractCurrentTargetValueFromSession(target, this.session, this.hardwareConfig);
  }

  /**
   * Headless machine-agnostic parameter setter for any AutomationTargetKey.
   * Synchronizes session, DSP kernel, Worklet, machine extensions, and armed automation recording.
   */
  public setAutomationTargetValue(target: AutomationTargetKey, rawValue: number): boolean {
    if (!Number.isFinite(rawValue)) return false;
    const routing = this.ensureUniversalRouting();
    if (!isAutomationTargetSupportedForSession(target, this.session, this.hardwareConfig)) {
      return false;
    }
    const machineId = this.hardwareConfig.identity.machineId;

    if (target.startsWith('ch:')) {
      const parts = target.split(':');
      if (parts.length !== 3) return false;
      const chIdx = Number(parts[1]) - 1;
      const param = parts[2];
      const ch = this.session.mixer.channels[chIdx];
      if (!Number.isInteger(chIdx) || chIdx < 0 || !ch) return false;

      const value = clampAutomationValue(
        target,
        rawValue,
        routing,
        this.hardwareConfig,
        ch.eqModelId ?? machineId,
        ch.preampModelId ?? machineId
      );

      if (param === 'fxSendA' || param === 'fxSendB') {
        const busId = param === 'fxSendA' ? 'fx-bus-1' : 'fx-bus-2';
        const ensured = this.ensureUniversalRouting();
        const conn = ensured.connections.find(
          (c) =>
            c.type === 'send' &&
            c.sourceNodeId === `ch-${chIdx + 1}` &&
            c.destinationNodeId === busId
        );
        if (!conn) return false;
        this.updateUniversalConnectionParams(conn.id, {
          enabled: value > 1e-4,
          gain: value,
        });
        return true;
      }

      if (machineId === 'clarion-5500' && chIdx < 4) {
        if (param === 'xaEffectAssign') {
          this.updateClarion5500Extension((ext) => {
            const channels = ext.xa5500.channels.map((c, idx) =>
              idx === chIdx ? { ...c, effectAssign: value >= 0.5 } : c
            ) as Clarion5500SystemSessionExtension['xa5500']['channels'];
            return { ...ext, xa5500: { ...ext.xa5500, channels } };
          });
          return true;
        }
        if (param === 'monitorLevel') {
          this.updateClarion5500Extension((ext) => {
            const channels = ext.xa5500.channels.map((c, idx) =>
              idx === chIdx ? { ...c, monitorLevel: value } : c
            ) as Clarion5500SystemSessionExtension['xa5500']['channels'];
            return { ...ext, xa5500: { ...ext.xa5500, channels } };
          });
          return true;
        }
        if (
          param === 'fader' ||
          param === 'pan' ||
          param === 'mute' ||
          param === 'solo' ||
          param === 'trimDb' ||
          param === 'eqLowMidGainDb' ||
          param === 'eqLowMidFreqHz' ||
          param === 'eqMidHighGainDb' ||
          param === 'eqMidHighFreqHz'
        ) {
          this.updateClarion5500Extension((ext) => {
            const channels = ext.xa5500.channels.map((c, idx) => {
              if (idx !== chIdx) return c;
              if (param === 'fader') return { ...c, fader: value };
              if (param === 'pan') return { ...c, pan: value };
              if (param === 'mute') return { ...c, mute: value >= 0.5 };
              if (param === 'solo') return { ...c, solo: value >= 0.5 };
              if (param === 'trimDb') return { ...c, inputTrimDb: value };
              if (param === 'eqLowMidGainDb') return { ...c, bassDb: value };
              if (param === 'eqLowMidFreqHz') return { ...c, eqLowMidFreqHz: value };
              if (param === 'eqMidHighGainDb') return { ...c, trebleDb: value };
              return { ...c, eqMidHighFreqHz: value };
            }) as Clarion5500SystemSessionExtension['xa5500']['channels'];
            return { ...ext, xa5500: { ...ext.xa5500, channels } };
          });
          return true;
        }
      }

      const next: ChannelMixerState = { ...ch };
      switch (param) {
        case 'fader':
          next.fader = value;
          break;
        case 'pan':
          next.pan = value;
          break;
        case 'mute':
          next.mute = value >= 0.5;
          break;
        case 'solo':
          next.solo = value >= 0.5;
          break;
        case 'trimDb':
          next.trimDb = value;
          break;
        case 'lineBGain':
          next.lineBGain = value;
          break;
        case 'auxGain':
          next.auxGain = value;
          break;
        case 'auxPan':
          next.auxPan = value;
          break;
        case 'auxMode':
          next.auxMode = value >= 1.5 ? 'post' : value >= 0.5 ? 'pre' : 'off';
          break;
        case 'aux2Gain':
          next.aux2Gain = value;
          break;
        case 'aux2Pan':
          next.aux2Pan = value;
          break;
        case 'aux2Mode':
          next.aux2Mode = value >= 1.5 ? 'post' : value >= 0.5 ? 'pre' : 'off';
          break;
        case 'eqLowMidGainDb':
          next.eqLowMidGainDb = value;
          break;
        case 'eqLowMidFreqHz':
          next.eqLowMidFreqHz = value;
          break;
        case 'eqMidHighGainDb':
          next.eqMidHighGainDb = value;
          break;
        case 'eqMidHighFreqHz':
          next.eqMidHighFreqHz = value;
          break;
        case 'eqHighGainDb':
          next.eqHighGainDb = value;
          break;
        case 'eqHighFreqHz':
          next.eqHighFreqHz = value;
          break;
        case 'tapeCueGain':
          next.tapeCueGain = value;
          break;
        case 'tapeCuePan':
          next.tapeCuePan = value;
          break;
        case 'monmixLevel':
          next.monmixLevel = value;
          break;
        case 'monitorLevel':
          next.monitorLevel = value;
          break;
        case 'busAssignGroup':
          next.busAssignGroup = value >= 1.5 ? '3-4' : value >= 0.5 ? '1-2' : 'off';
          break;
        case 'busLAssign':
          next.busLAssign = value >= 1.5 ? 3 : value >= 0.5 ? 1 : 'off';
          break;
        case 'busRAssign':
          next.busRAssign = value >= 1.5 ? 4 : value >= 0.5 ? 2 : 'off';
          break;
        case 'pgmAssign0':
        case 'pgmAssign1':
        case 'pgmAssign2':
        case 'pgmAssign3': {
          const b = Number(param.slice('pgmAssign'.length));
          const arr: [boolean, boolean, boolean, boolean] = [
            ...(next.pgmAssign ?? [false, false, false, false]),
          ] as [boolean, boolean, boolean, boolean];
          arr[b] = value >= 0.5;
          next.pgmAssign = arr;
          break;
        }
        default:
          return false;
      }
      this.updateChannel(chIdx, next);
      return true;
    }

    const value = clampAutomationValue(target, rawValue, routing, this.hardwareConfig);

    if (target === 'master:fader') {
      this.setMasterFader(value);
      return true;
    }
    if (target === 'auxReturn:gain') {
      this.setAuxReturnGain(value);
      return true;
    }
    if (target === 'master:phonesLevel') {
      this.setPhonesLevel(value);
      return true;
    }
    if (target === 'master:auxIn1Level') {
      this.setFostexAuxInLevels(value, this.session.mixer.auxIn2Level ?? 1);
      return true;
    }
    if (target === 'master:auxIn2Level') {
      this.setFostexAuxInLevels(this.session.mixer.auxIn1Level ?? 1, value);
      return true;
    }
    if (target === 'master:insertChainBypass') {
      const ensured = this.ensureUniversalRouting();
      const conn =
        ensured.connections.find((c) => c.id === 'conn-insert-master') ??
        ensured.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
        );
      if (!conn) return false;
      this.updateUniversalConnectionParams(conn.id, { chainBypassed: value >= 0.5 });
      return true;
    }
    if (target.startsWith('master:fxBusBypass:')) {
      const busId = target.slice('master:fxBusBypass:'.length);
      this.updateUniversalReturnState(busId, { chainBypassed: value >= 0.5 });
      return true;
    }

    if (machineId === 'yamaha-mt44') {
      if (
        target === 'master:mm30AuxInLevel' ||
        target === 'master:graphicEqEnabled' ||
        target.startsWith('master:graphicEqBand:') ||
        target === 'master:echoEnabled' ||
        target === 'master:echoTime' ||
        target === 'master:echoRepeat' ||
        target === 'master:echoLevel'
      ) {
        this.updateYamahaMt44Extension((ext) => {
          const mm30 = { ...((ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState()) };
          if (target === 'master:mm30AuxInLevel') {
            mm30.auxInLevel = value;
          } else if (target === 'master:graphicEqEnabled') {
            mm30.graphicEqEnabled = value >= 0.5;
          } else if (target.startsWith('master:graphicEqBand:')) {
            const b = Math.max(0, Math.min(6, Math.round(Number(target.slice('master:graphicEqBand:'.length)))));
            const bands = [...mm30.graphicEqBandsDb] as Mm30SessionState['graphicEqBandsDb'];
            bands[b] = value;
            mm30.graphicEqBandsDb = bands;
          } else if (target === 'master:echoEnabled') {
            mm30.echo = { ...mm30.echo, enabled: value >= 0.5 };
          } else if (target === 'master:echoTime') {
            mm30.echo = { ...mm30.echo, time: value };
          } else if (target === 'master:echoRepeat') {
            mm30.echo = { ...mm30.echo, repeat: value };
          } else if (target === 'master:echoLevel') {
            mm30.echo = { ...mm30.echo, level: value };
          }
          return { ...ext, mm30: mm30 as unknown as Record<string, unknown> };
        });
        return true;
      }
    } else if (machineId === 'clarion-5500') {
      if (
        target === 'master:graphicEqEnabled' ||
        target.startsWith('master:graphicEqBand:') ||
        target === 'master:echoMode' ||
        target === 'master:echoDelayMs' ||
        target === 'master:echoRepeat' ||
        target === 'master:echoLevel'
      ) {
        this.updateClarion5500Extension((ext) => {
          const xa = { ...ext.xa5500 };
          if (target === 'master:graphicEqEnabled') {
            xa.graphicEqEnabled = value >= 0.5;
          } else if (target.startsWith('master:graphicEqBand:')) {
            const b = Math.max(0, Math.min(6, Math.round(Number(target.slice('master:graphicEqBand:'.length)))));
            const bands = [...xa.graphicEqBandsDb] as typeof xa.graphicEqBandsDb;
            bands[b] = value;
            xa.graphicEqBandsDb = bands;
          } else if (target === 'master:echoMode') {
            xa.echo = {
              ...xa.echo,
              mode: value >= 1.5 ? 'echo-2' : value >= 0.5 ? 'echo-1' : 'off',
            };
          } else if (target === 'master:echoDelayMs') {
            xa.echo = { ...xa.echo, delayMs: value };
          } else if (target === 'master:echoRepeat') {
            xa.echo = { ...xa.echo, repeat: value };
          } else if (target === 'master:echoLevel') {
            xa.echo = { ...xa.echo, level: value };
          }
          return { ...ext, xa5500: xa };
        });
        return true;
      }
    }

    if (target.startsWith('monmix:')) {
      const parts = target.split(':');
      const tr = Number(parts[1]) - 1;
      if (!Number.isInteger(tr) || tr < 0 || tr >= 4) return false;
      this.updateFostexX15Extension((ext) => {
        const monmix = ext.monmix.map((m, idx) =>
          idx !== tr
            ? m
            : parts[2] === 'pan'
            ? { ...m, pan: value }
            : { ...m, gain: value }
        ) as FostexX15SystemSessionExtension['monmix'];
        return { ...ext, monmix };
      });
      return true;
    }

    if (target.startsWith('return:')) {
      const parts = target.split(':');
      if (parts.length !== 3) return false;
      const retId = parts[1];
      const param = parts[2];
      if (param === 'volume') this.updateUniversalReturnState(retId, { volume: value });
      else if (param === 'pan') this.updateUniversalReturnState(retId, { pan: value });
      else if (param === 'mute') this.updateUniversalReturnState(retId, { mute: value >= 0.5 });
      else if (param === 'solo') this.updateUniversalReturnState(retId, { solo: value >= 0.5 });
      else if (param === 'chainBypassed') {
        this.updateUniversalReturnState(retId, { chainBypassed: value >= 0.5 });
      } else return false;
      return true;
    }

    if (target.startsWith('bus:')) {
      const parts = target.split(':');
      if (parts.length !== 3) return false;
      const busId = parts[1];
      const param = parts[2];
      if (param === 'gain') this.updateUniversalBusState(busId, { gain: value });
      else if (param === 'pan') this.updateUniversalBusState(busId, { pan: value });
      else if (param === 'muted') this.updateUniversalBusState(busId, { muted: value >= 0.5 });
      else if (param === 'chainBypassed') {
        this.updateUniversalBusState(busId, { chainBypassed: value >= 0.5 });
      } else return false;
      return true;
    }

    if (target.startsWith('fx:')) {
      const firstColon = target.indexOf(':');
      const secondColon = target.indexOf(':', firstColon + 1);
      if (secondColon <= firstColon + 1) return false;
      const slotId = target.slice(firstColon + 1, secondColon);
      const paramKey = target.slice(secondColon + 1);
      if (!slotId || !paramKey) return false;
      if (paramKey === 'bypass') {
        this.updateUniversalSlotParams(slotId, {}, value >= 0.5);
      } else {
        this.updateUniversalSlotParams(slotId, { [paramKey]: value });
      }
      return true;
    }

    return false;
  }

  private recordAutomationChangeIfArmed(target: AutomationTargetKey, value: number): void {
    if (!Number.isFinite(value)) return;
    const state = this.getAutomationState();
    if (!state.enabled) return;
    const tState = this.transport.getState();
    if (tState !== 'PLAY' && tState !== 'RECORD') return;
    const lane = state.lanes.find((l) => l.target === target);
    const { enabled: effEnabled, mode: effMode } = getEffectiveAutomationMode(state, target, lane);
    if (!effEnabled) return;
    const isTouched = Boolean(state.touchedTargets?.[target]);
    if (
      effMode === 'write' ||
      effMode === 'latch' ||
      (effMode === 'touch' && isTouched)
    ) {
      const posMeters = this.getAudioClockPositionMeters();
      let baseState = state;
      if (effMode === 'touch' && state.touchReleaseGlides?.[target]) {
        const glides = { ...(state.touchReleaseGlides ?? {}) };
        delete glides[target];
        baseState = { ...state, touchReleaseGlides: glides };
      }
      if (effMode === 'latch') {
        this.activeLatchedValues.set(target, value);
      }
      const updated = upsertAutomationPoint(
        baseState,
        target,
        posMeters,
        value,
        0.006,
        undefined,
        this.getAutomationContext()
      );
      this.session.automation = updated;
      this.pushAutomationToBackends();
    }
  }

  // ---- Realtime Mixdown Capture ----

  public getRealtimeMixdownStatus(): RealtimeMixdownStatus {
    return {
      recording: this.realtimeMixdownRecording,
      durationSeconds: this.realtimeMixdownSampleCount / Math.max(1, this.session.sampleRate),
      sampleCount: this.realtimeMixdownSampleCount,
      hasRecordedTake: this.hasRealtimeMixdownTake,
      startedAtIso: this.realtimeMixdownStartedAtIso,
      startMeters: this.realtimeMixdownStartMeters,
      currentMeters: this.realtimeMixdownRecording
        ? this.getAudioClockPositionMeters()
        : this.realtimeMixdownEndMeters,
      peakLinear: this.realtimeMixdownPeakLinear,
      hasClipping: this.realtimeMixdownHasClipping,
    };
  }

  public startRealtimeMixdown(): { ok: boolean; error?: string } {
    const compat = this.getCassetteCompatibilityAnalysis();
    if (!compat.canMountNormally && !this.experimentalLabConfig.enabled) {
      return {
        ok: false,
        error: compat.blockedReason ?? 'Soporte físicamente incompatible para captura en tiempo real.',
      };
    }
    this.realtimeMixdownLeftChunks = [];
    this.realtimeMixdownRightChunks = [];
    this.realtimeMixdownSampleCount = 0;
    this.hasRealtimeMixdownTake = false;
    this.realtimeMixdownStartedAtIso = new Date().toISOString();
    this.realtimeMixdownStartMeters = this.getAudioClockPositionMeters();
    this.realtimeMixdownEndMeters = this.realtimeMixdownStartMeters;
    this.realtimeMixdownPeakLinear = 0;
    this.realtimeMixdownHasClipping = false;
    this.realtimeMixdownRecording = true;
    this.postWorkletMessage({ type: 'setRealtimeMixdownRecording', enabled: true });
    this.notifyAllListeners();
    return { ok: true };
  }

  public stopRealtimeMixdown(
    deviceUsed = 'Grabador Estéreo Externo (Tiempo Real · 24-bit)',
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      exportConfig?: MixdownExportConfig;
    }
  ): {
    ok: boolean;
    error?: string;
    wavBlob?: Blob;
    externalSupport?: ExternalStereoSupport;
    durationSeconds: number;
    metrics?: MixdownAudioMetrics;
    versionRecord?: MixdownVersionRecord;
  } {
    this.realtimeMixdownRecording = false;
    this.postWorkletMessage({ type: 'setRealtimeMixdownRecording', enabled: false });

    const total = this.realtimeMixdownSampleCount;
    if (total <= 0) {
      this.notifyAllListeners();
      return {
        ok: false,
        error: 'No se capturó audio durante la toma en tiempo real. Reproducí la cinta con la captura armada.',
        durationSeconds: 0,
      };
    }

    const left = new Float32Array(total);
    const right = new Float32Array(total);
    let offset = 0;
    for (let i = 0; i < this.realtimeMixdownLeftChunks.length; i++) {
      const cL = this.realtimeMixdownLeftChunks[i];
      const cR = this.realtimeMixdownRightChunks[i];
      const copyLen = Math.min(cL.length, total - offset);
      left.set(cL.subarray(0, copyLen), offset);
      right.set(cR.subarray(0, copyLen), offset);
      offset += copyLen;
    }

    const endedAtIso = new Date().toISOString();
    const startedAtIso = this.realtimeMixdownStartedAtIso ?? endedAtIso;
    const startMeters = this.realtimeMixdownStartMeters;
    const endMeters = Math.max(startMeters, this.realtimeMixdownEndMeters, this.getAudioClockPositionMeters());

    const sampleRate = this.session.sampleRate || PROJECT_SAMPLE_RATE;
    const wavArrayBuffer = encodePcmWav([left, right], sampleRate, PROJECT_PCM_BIT_DEPTH);
    const wavBlob = new Blob([wavArrayBuffer], { type: 'audio/wav' });
    const metrics = measureStereoAudioMetrics(left, right, sampleRate);
    const versionNumber = options?.versionNumber ?? 1;
    const mixName =
      options?.mixName?.trim() || `${this.cassette.shellState.label} — Mix Tiempo Real v${versionNumber}`;

    const externalSupport = createExternalStereoSupport({
      id: `ext-rt-${Date.now()}`,
      title: mixName,
      deviceUsed,
      sourceMachineId: this.session.machineId,
      sourceCassetteId: this.cassette.id,
      sampleRate,
      left,
      right,
    });

    const versionRecord: MixdownVersionRecord = {
      id: `mix-rt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      versionNumber,
      name: mixName,
      notes: options?.notes?.trim() ?? '',
      createdAtIso: endedAtIso,
      startedAtIso,
      endedAtIso,
      startMeters,
      endMeters,
      captureMode: 'realtime',
      machineId: this.session.machineId,
      sessionId: this.session.id,
      cassetteId: this.cassette.id,
      cassetteLabel: this.cassette.shellState.label,
      deviceUsed,
      sampleRate,
      bitDepth: 24,
      durationSeconds: total / sampleRate,
      leftChannel: left,
      rightChannel: right,
      metrics,
      warnings: metrics.hasClipping
        ? [`Se detectaron ${metrics.clippedSamples} muestras con clipping durante la toma en vivo.`]
        : [],
      mixerSnapshot: JSON.parse(JSON.stringify(this.session.mixer)),
      routingSnapshot: cloneUniversalRoutingConfig(this.ensureUniversalRouting()),
      automationSnapshot: sanitizeCaseAutomationState(
        this.getAutomationState(),
        this.getAutomationContext()
      ),
      machineExtensionsSnapshot: this.session.machineExtensions
        ? JSON.parse(JSON.stringify(this.session.machineExtensions))
        : undefined,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      ...(options?.exportConfig ? { exportConfig: JSON.parse(JSON.stringify(options.exportConfig)) } : {}),
      exports: [],
    };

    this.session.history.push({
      id: `op-mix-rt-${Date.now()}`,
      timestampIso: endedAtIso,
      type: 'export-mixdown',
      detail: `Mixdown en tiempo real capturado (${(total / sampleRate).toFixed(2)}s, pico ${metrics.peakDbfs.toFixed(1)} dBFS, 48kHz 24-bit PCM).`,
    });
    this.notifyAllListeners();

    return {
      ok: true,
      wavBlob,
      externalSupport,
      durationSeconds: total / sampleRate,
      metrics,
      versionRecord,
    };
  }

  public getPerformanceProfile(): PerformanceProfileId {
    return this.performanceProfileState;
  }

  public setPerformanceProfile(profile: PerformanceProfileId): void {
    const spec = resolvePerformanceProfile(profile);
    this.performanceProfileState = spec.id;
    this.fallbackPerfTracker.setProfile(spec.id);
    this.perfStatsSlot.activeProfile = spec.id;
    this.kernel?.setPerformanceProfile(spec.id);
    this.postWorkletMessage({ type: 'setPerformanceProfile', profile: spec.id });
    if (
      this.audioBackend === 'scriptprocessor-fallback' &&
      this.ctx &&
      this.fallbackProcessorNode
    ) {
      const oldNode = this.fallbackProcessorNode;
      oldNode.onaudioprocess = null;
      try {
        oldNode.disconnect();
      } catch {
        // ignore
      }
      this.fallbackProcessorNode = null;
      this.attachScriptProcessorFallback(this.ctx);
    }
    this.onUpdate?.();
  }

  public isPerformanceInstrumentationEnabled(): boolean {
    return this.performanceInstrumentationEnabled;
  }

  public setPerformanceInstrumentationEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    this.performanceInstrumentationEnabled = next;
    this.fallbackPerfTracker.setEnabled(next);
    if (!next) {
      this.hasPerfStats = false;
      this.perfStatsSlot.enabled = false;
    } else {
      this.perfStatsSlot.enabled = true;
    }
    this.postWorkletMessage({ type: 'setPerformanceInstrumentation', enabled: next });
    this.onUpdate?.();
  }

  public getPerformanceStats(): DspPerformanceStats | null {
    if (!this.performanceInstrumentationEnabled) return null;
    if (this.audioBackend === 'scriptprocessor-fallback' && this.fallbackPerfTracker.isEnabled()) {
      this.fallbackPerfTracker.fillSnapshot(this.perfStatsSlot);
      return { ...this.perfStatsSlot };
    }
    if (this.hasPerfStats) {
      return { ...this.perfStatsSlot };
    }
    return createInitialPerformanceStats(
      PROJECT_SAMPLE_RATE,
      this.performanceProfileState,
      true
    );
  }

  public resetPerformanceStats(): void {
    this.fallbackPerfTracker.resetCounters();
    copyPerformanceStats(
      this.perfStatsSlot,
      createInitialPerformanceStats(
        PROJECT_SAMPLE_RATE,
        this.performanceProfileState,
        this.performanceInstrumentationEnabled
      )
    );
    this.hasPerfStats = false;
    this.postWorkletMessage({ type: 'resetPerformanceStats' });
    this.onUpdate?.();
  }

  public getAudioBackendStatus(): {
    backend: AudioRealtimeBackend;
    deviceSampleRate: number;
    projectSampleRate: number;
    pcmBitDepth: 24;
    workletErrorCount: number;
    workletError: string | null;
    performanceProfile: PerformanceProfileId;
    performanceInstrumentationEnabled: boolean;
  } {
    return {
      backend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: PROJECT_SAMPLE_RATE,
      pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
      workletErrorCount: this.workletErrorCount,
      workletError: this.workletError,
      performanceProfile: this.performanceProfileState,
      performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
    };
  }

  public getImmutableSourceAsset(id: string): ImmutableSourceAsset | undefined {
    return this.immutableSources.get(id);
  }

  public listSourceAssets(): ImmutableSourceAsset[] {
    return Array.from(this.immutableSources.values());
  }

  public injectWorkletTestError(message?: string): void {
    this.postWorkletMessage({ type: 'injectTestError', message });
  }

  public setAvailablePhysicalInputs(count: number): void {
    this.availablePhysicalInputs = Math.max(1, Math.min(6, Math.floor(count)));
    this.kernel?.setAvailablePhysicalInputs(this.availablePhysicalInputs);
    this.postWorkletMessage({ type: 'availablePhysicalInputs', value: this.availablePhysicalInputs });
    this.onUpdate?.();
  }

  public getConnectionDiagnostics(): ConnectionDiagnosticsSnapshot {
    const liveLevels = this.getChannelInputSignalLevels();
    const detectedInputs = this.listAudioInputDevices();
    const detectedOutputs: AudioOutputDeviceInfo[] = this.enumeratedOutputDevices.map((d) => ({ ...d }));
    const secureContext = typeof window === 'undefined' ? true : window.isSecureContext !== false;
    let permissionsPolicyAllowed = true;
    if (typeof document !== 'undefined') {
      const docPolicy = document as unknown as {
        permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
        featurePolicy?: { allowsFeature?: (name: string) => boolean };
      };
      const allowed =
        docPolicy.permissionsPolicy?.allowsFeature?.('microphone') ??
        docPolicy.featurePolicy?.allowsFeature?.('microphone');
      if (allowed === false) permissionsPolicyAllowed = false;
    }
    const md = this.getMediaDevicesApi();
    const mediaDevicesAvailable = Boolean(md?.getUserMedia);
    const micConnected = this.micStream !== null || this.deviceStreams.size > 0;

    const resolvedRouting = this.hardwareConfig.recording.resolveRouting(
      this.session.recordingMode,
      this.session.mixer.channels,
      this.availablePhysicalInputs
    );

    const hasFatalError =
      Boolean(this.audioEngineError) ||
      Boolean(this.workletError) ||
      !secureContext ||
      !permissionsPolicyAllowed ||
      this.lastAudioErrorCategory === 'permission-denied' ||
      this.lastAudioErrorCategory === 'no-device' ||
      this.lastAudioErrorCategory === 'device-busy' ||
      this.lastAudioErrorCategory === 'device-disconnected' ||
      this.lastAudioErrorCategory === 'audio-engine-error' ||
      this.micPermissionState === 'denied' ||
      (this.hasCompletedEnumeration && this.hasEnumeratedZeroInputs && !micConnected);

    let category: AudioDiagnosticCategory = 'none';
    if (this.audioEngineError || this.workletError || this.lastAudioErrorCategory === 'audio-engine-error') {
      category = 'audio-engine-error';
    } else if (
      !secureContext ||
      !permissionsPolicyAllowed ||
      this.lastAudioErrorCategory === 'permission-denied' ||
      this.micPermissionState === 'denied'
    ) {
      category = 'permission-denied';
    } else if (this.lastAudioErrorCategory === 'device-disconnected') {
      category = 'device-disconnected';
    } else if (this.lastAudioErrorCategory === 'device-busy') {
      category = 'device-busy';
    } else if (
      this.lastAudioErrorCategory === 'no-device' ||
      (this.hasCompletedEnumeration && this.hasEnumeratedZeroInputs && !micConnected)
    ) {
      category = 'no-device';
    }

    const channels: ChannelConnectionDiagnostic[] = this.session.mixer.channels.map((ch, idx) => {
      const devId = ch.audioInputDeviceId ?? 'default';
      const inCh = (ch.audioInputChannel ?? 1) as 1 | 2 | 3 | 4 | 5 | 6;
      const devInfo = detectedInputs.find((d) => d.deviceId === devId);
      const streamEntry =
        this.deviceStreams.get(devId) ??
        (devId === 'default' ? this.deviceStreams.values().next().value : undefined);
      const isSynth = devId === 'test-synth';
      const streamConnected = isSynth ? Boolean(this.ctx) : Boolean(streamEntry);
      const availDevCh = isSynth
        ? 1
        : (streamEntry?.channelCount ?? devInfo?.channelCount ?? 0);
      const peak = Math.max(liveLevels[idx] ?? 0, this.lastSignalPeakPerChannel[idx] ?? 0);
      const signalVerified = Boolean(this.signalObservedPerChannel[idx]);
      const isExternal = isExternalChannelInput(ch.inputSelect);

      const armedTracks: Array<1 | 2 | 3 | 4> = [];
      for (const assign of resolvedRouting.assignments) {
        if (assign.contributingChannels.includes(idx)) {
          armedTracks.push((assign.trackIndex + 1) as 1 | 2 | 3 | 4);
        }
      }

      let status: DiagnosticSeverity = 'yellow';
      let statusText = 'Pendiente de verificación de señal';

      if (this.audioEngineError) {
        status = 'red';
        statusText = 'Motor de audio con error';
      } else if (!isExternal) {
        if (ch.inputSelect === 'tape' && idx < 4) {
          const hasTapeAudio = this.tape.getAllocatedChunkIds(idx).length > 0;
          status = 'yellow';
          statusText = hasTapeAudio
            ? 'Fuente CINTA lista (comprobar audio en salida física)'
            : 'Fuente CINTA sin audio grabado en pista';
        } else {
          status = 'yellow';
          statusText = 'Canal en OFF (sin entrada asignada)';
        }
      } else if (hasFatalError && !isSynth) {
        status = 'red';
        if (category === 'permission-denied') statusText = 'Permiso de micrófono denegado o bloqueado';
        else if (category === 'device-disconnected') statusText = 'Dispositivo USB desconectado';
        else if (category === 'device-busy') statusText = 'Placa ocupada por otra aplicación';
        else if (category === 'no-device') statusText = 'Sin placa física detectada';
        else statusText = 'Error al abrir entrada de audio';
      } else if (streamConnected && availDevCh > 0 && inCh > availDevCh) {
        status = 'red';
        statusText = `Entrada física ${inCh} excede los ${availDevCh} canales abiertos del dispositivo`;
      } else if (streamConnected && signalVerified) {
        status = 'green';
        statusText = isSynth
          ? 'Flujo verificado (Sinte interno)'
          : 'Conexión y flujo de señal real comprobados';
      } else if (streamConnected) {
        status = 'yellow';
        statusText = 'Conectado pero sin señal entrante aún (verificá ganancia/instrumento)';
      } else {
        status = 'yellow';
        statusText = 'Pendiente de conectar / autorizar placa y enviar señal';
      }

      return {
        channelIndex: idx,
        channelNumber: (idx + 1) as 1 | 2 | 3 | 4 | 5 | 6,
        inputSelect: ch.inputSelect,
        assignedDeviceId: devId,
        assignedDeviceLabel: devInfo?.label ?? (isSynth ? 'Sinte de prueba interno' : devId),
        assignedInputChannel: inCh,
        streamConnected,
        availableDeviceChannels: availDevCh,
        liveSignalPeak: peak,
        signalVerified,
        recArmed: ch.recArmed !== false && isExternal && armedTracks.length > 0,
        armedTracks,
        monitorEnabled: Boolean(ch.monitorEnabled),
        monitorSource: ch.monitorSource === 'input' ? 'input' : 'channel',
        monitorLevel: ch.monitorLevel ?? 0,
        status,
        statusText,
      };
    });

    const anyExternalVerified = channels.some(
      (c) => isExternalChannelInput(c.inputSelect) && c.status === 'green'
    );
    const anyChannelRed = channels.some((c) => c.status === 'red');

    let overallStatus: DiagnosticSeverity;
    let summaryText: string;
    let actionHint: string;

    if (category !== 'none' || anyChannelRed) {
      overallStatus = 'red';
      if (category === 'none') category = 'audio-engine-error';
      switch (category) {
        case 'no-device':
          summaryText = 'No se detectó ninguna placa o entrada de audio activa.';
          actionHint =
            'Conectá tu PreSonus AudioBox GO por USB en Windows, verificá en Configuración de sonido de Windows que aparezca como entrada/salida activa y pulsá "Conectar / Detectar Placa".';
          break;
        case 'permission-denied':
          summaryText = 'Permiso denegado o bloqueado por navegador/sistema operativo.';
          actionHint =
            this.audioInputError ??
            'Habilitá el permiso de micrófono en Windows y en el candado del navegador junto a la URL, recargá y volvé a autorizar.';
          break;
        case 'device-busy':
          summaryText = 'Interfaz ocupada en modo exclusivo por otro programa.';
          actionHint =
            'Cerrá DAWs, ASIO exclusivo, OBS o videollamadas que estén bloqueando la placa en Windows y reintentá.';
          break;
        case 'device-disconnected':
          summaryText = 'La interfaz de audio conectada se desconectó durante la sesión.';
          actionHint =
            'Volvé a conectar el cable USB de la placa, esperá 2 segundos a que Windows la reconozca y pulsá "Conectar / Detectar Placa".';
          break;
        case 'audio-engine-error':
        default:
          summaryText =
            this.audioEngineError ??
            this.workletError ??
            this.audioInputError ??
            'Error en el motor de audio Web Audio.';
          actionHint =
            'Verificá que la tasa de muestreo de Windows no esté bloqueada y pulsá "Conectar / Detectar Placa" para reiniciar el flujo.';
          break;
      }
    } else if (anyExternalVerified) {
      overallStatus = 'green';
      category = 'none';
      summaryText = 'Señal física real verificada en tiempo real en la consola.';
      actionHint =
        'Confirmá el audio saliente de auriculares/monitores escuchando tus pistas antes de declarar el sistema listo en campo.';
    } else {
      overallStatus = 'yellow';
      category = 'input-silent';
      summaryText = micConnected
        ? 'Placa conectada, pero aún no se recibió señal de audio entrante.'
        : 'Detección pendiente de autorización y comprobación física de señal.';
      actionHint = micConnected
        ? 'Enviá audio real por IN 1 (Mic/Line) o IN 2 (Line/Inst) y verificá que el pico supere 0.002 para validar en VERDE.'
        : 'Pulsá "Conectar / Detectar Placa", autorizá el navegador y tocá o hablá por la entrada asignada.';
    }

    const audioEngineStatus: DiagnosticSeverity =
      this.audioEngineError || this.workletError
        ? 'red'
        : this.ctx && this.ctx.state === 'running'
        ? 'green'
        : 'yellow';

    const masterOutActive = this.ctx?.state === 'running' && this.session.mixer.masterFader > 0.01;
    const phonesActive = this.ctx?.state === 'running' && this.phonesLevelState > 0.01;

    return {
      machineId: this.hardwareConfig.identity.machineId,
      machineName: this.hardwareConfig.identity.displayName,
      overallStatus,
      category,
      summaryText,
      actionHint,
      environment: {
        secureContext,
        permissionsPolicyAllowed,
        mediaDevicesAvailable,
        permissionState: this.micPermissionState,
      },
      audioEngine: {
        backend: this.audioBackend,
        contextState: this.ctx ? this.ctx.state : 'uninitialized',
        deviceSampleRate: this.deviceSampleRate,
        projectSampleRate: PROJECT_SAMPLE_RATE,
        pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
        error: this.audioEngineError ?? this.workletError,
        status: audioEngineStatus,
        performanceProfile: this.performanceProfileState,
        performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
        performanceStats: this.getPerformanceStats(),
      },
      detectedInputs,
      detectedOutputs,
      hasEnumeratedDevices: this.hasEnumeratedDeviceLabels || this.hasCompletedEnumeration,
      micConnected,
      availablePhysicalInputs: this.availablePhysicalInputs,
      lastError: this.audioEngineError ?? this.audioInputError ?? this.workletError,
      channels,
      outputs: {
        masterFader: this.session.mixer.masterFader,
        phonesLevel: this.phonesLevelState,
        auxReturnGain: this.auxReturnGainState,
        monitoringMode: this.session.monitoringMode,
        lineOutStatus: this.audioEngineError
          ? 'red'
          : masterOutActive
          ? 'yellow'
          : 'yellow',
        lineOutNote:
          this.session.mixer.masterFader <= 0.01
            ? 'MASTER en 0.00 — subí Master Fader y comprobá escucha física en Main Out L/R'
            : 'Motor encaminado a destino L/R; requiere verificación auditiva física en monitores',
        phonesStatus: this.audioEngineError ? 'red' : phonesActive ? 'yellow' : 'yellow',
        phonesNote:
          this.phonesLevelState <= 0.01
            ? 'PHONES LEVEL en 0.00 — subí PHONES si monitoreás por auriculares sin sangrado al Master'
            : 'Ruta de auriculares activa por software; requiere comprobación física en salida Phones',
        mixdownWavStatus: 'green',
        mixdownWavNote: 'Render offline PCM 24-bit / 48 kHz verificado automáticamente en DSP',
      },
    };
  }

  public isDolbyBEnabled(): boolean {
    if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      return this.getFostexX15Extension().dolbyBEnabled;
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      return this.getClarion5500Extension().xd5500.dolbyBEnabled;
    }
    return (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    );
  }

  public isDolbyCEnabled(): boolean {
    return (
      this.hardwareConfig.noiseReduction.system === 'dolby-c' &&
      !this.session.mixer.dolbyCServiceBypass
    );
  }

  public selectMachine(
    machineId: MachineId,
    options: {
      seedDemo?: boolean;
      preserveWorkspace?: boolean;
      carryPermanentReference?: boolean;
      carryCurrentCassette?: boolean;
    } = {}
  ): {
    ok: boolean;
    resolvedMachineId: MachineId;
    usedFallback: boolean;
    reason?: string;
  } {
    this.stop();
    const prevCassette = this.cassette;
    const prevTape = this.tape;
    this.persistCurrentWorkspaceToCase();

    this.resetCachedLiveTelemetry();
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
    this.activeFostexLiveTrackStartMeters.fill(null);
    this.activeYamahaLiveTrackStartMeters.fill(null);
    this.lastShuttleMeters = 0;
    this.loopError = null;

    const shouldPreserve = options.preserveWorkspace !== false && options.seedDemo !== false;
    const shouldCarryPermanentRef =
      prevCassette?.isPermanentReference === true &&
      shouldPreserve &&
      options.carryPermanentReference !== false;
    const shouldCarryTape = Boolean(options.carryCurrentCassette) || shouldCarryPermanentRef;

    const activated = this.caseHost.activateMachine(machineId, {
      preserveExisting: shouldPreserve,
      sampleRate: PROJECT_SAMPLE_RATE,
    });
    const resolved = activated.resolved;
    const ws = activated.workspace;

    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine.setHardwareConfig(this.hardwareConfig);
    this.resizeTelemetryBuffersForActiveMachine();

    const compatForCarry = shouldCarryTape
      ? analyzeTapeCompatibility(prevCassette, this.hardwareConfig, {
          experimentalLab: this.experimentalLabConfig,
        })
      : null;
    const canCarryOntoTarget =
      shouldCarryTape && Boolean(compatForCarry?.canMountNormally || this.experimentalLabConfig.enabled);

    this.cassette = canCarryOntoTarget ? prevCassette : ws.cassette;
    this.tape = canCarryOntoTarget ? prevTape : ws.tape;
    this.secondaryCassette = ws.secondaryCassette ?? null;
    this.secondaryTape = ws.secondaryTape ?? null;
    this.session = ws.session;
    this.session.cassetteId = this.cassette.id;
    this.auxReturnGainState = ws.auxReturnGain;
    this.auxLoopbackState = ws.auxLoopback;
    this.phonesLevelState = ws.phonesLevel;
    this.availablePhysicalInputs = ws.availablePhysicalInputs;
    this.externalSourceMode = ws.externalSourceMode;
    this.immutableSources.clear();
    for (const [k, v] of ws.immutableSources.entries()) {
      this.immutableSources.set(k, v);
    }

    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    if (canCarryOntoTarget) {
      const clampedPos = Math.max(
        0,
        Math.min(this.cassette.totalLengthMeters, this.cassette.currentPositionMeters ?? 0)
      );
      this.transport.restoreSnapshot({
        ...this.transport.getSnapshot(),
        positionMeters: clampedPos,
      });
    } else {
      this.transport.restoreSnapshot(ws.transportSnapshot);
    }
    this.syncCassetteDurationForActiveSpeed();
    this.session.automation = sanitizeCaseAutomationState(
      this.session.automation,
      this.getAutomationContext()
    );

    this.kernel = null;
    if (this.deviceStreams.size > 0) {
      this.availablePhysicalInputs = Math.max(
        this.availablePhysicalInputs,
        this.recomputeAvailablePhysicalInputs()
      );
    }
    if (canCarryOntoTarget && this.cassette.isPermanentReference) {
      this.configureActiveSessionForMountedPermanentReference();
      this.recomputeTrackSignalActivity();
    } else if (!canCarryOntoTarget && !activated.restoredExisting && options.seedDemo !== false) {
      this.seedDemoCassetteContent();
    } else {
      this.recomputeTrackSignalActivity();
    }
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      this.syncSessionMixerFromYamahaMt44Extension(this.getYamahaMt44Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      this.syncSessionMixerFromClarion5500Extension(this.getClarion5500Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      this.syncSessionMixerFromFostexX15Extension(this.getFostexX15Extension(), false);
    }
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();

    return {
      ok: !resolved.usedFallback,
      resolvedMachineId: resolved.resolvedMachineId,
      usedFallback: resolved.usedFallback,
      reason: resolved.reason,
    };
  }

  public resetToDemoCassette(): void {
    this.stop();
    this.resetCachedLiveTelemetry();
    this.cassette = createCassetteState({
      id: `cas-demo-1982-${Date.now()}`,
      label: 'SESIÓN 1982 · TDK SA',
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE,
      this.hardwareConfig.controls.trackCount
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      const secBase = createCassetteState({
        id: `cas-sec-demo-${Date.now()}`,
        label: 'MASTER ESTÉREO · XA-5500',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      this.secondaryCassette = {
        ...secBase,
        format: 'conventional-stereo-cassette',
        originMachineId: this.hardwareConfig.identity.machineId,
        totalLengthMeters: 85.725,
        durationMinutes: 30,
      };
      this.secondaryTape = new SparseTapeMedium(85.725, 0.047625, PROJECT_SAMPLE_RATE, 2);
    } else {
      this.secondaryCassette = null;
      this.secondaryTape = null;
    }
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.kernel = null;
    this.auxReturnGainState = 0;
    this.auxLoopbackState = false;
    this.phonesLevelState = 0;
    this.session = createInitialSessionForMachine({
      id: `sess-demo-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: PROJECT_SAMPLE_RATE,
      title: 'Sesión Demo 1982',
    });
    this.seedDemoCassetteContent();
    this.session.automation = sanitizeCaseAutomationState(
      this.session.automation,
      this.getAutomationContext()
    );
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public getTapeMedium(): SparseTapeMedium {
    return this.tape;
  }

  public getCassetteBundle(): StoredCassetteBundle {
    const maxActiveSeconds = Math.max(
      this.cassette.durationMinutes * 60,
      this.tape.totalSamplesPerTrack / Math.max(1, this.session.sampleRate)
    );
    return {
      state: this.cassette,
      sampleRate: this.session.sampleRate,
      chunks: serializeTapeMediumToChunks(this.tape, maxActiveSeconds, this.session.sampleRate),
      updatedAtMs: Date.now(),
    };
  }

  public exportPortableCassetteJson(): string {
    return exportPortableCassettePackage(this.cassette, this.tape, this.session.sampleRate);
  }

  public exportPortableSecondaryCassetteJson(): string | null {
    if (!this.secondaryCassette || !this.secondaryTape) return null;
    return exportPortableCassettePackage(
      this.secondaryCassette,
      this.secondaryTape,
      this.session.sampleRate
    );
  }

  public insertCassetteBundle(bundle: StoredCassetteBundle): { ok: boolean; error?: string } {
    const compat = this.analyzeCassetteBundleCompatibility(bundle);
    if (!compat.canMountNormally && !this.experimentalLabConfig.enabled) {
      return {
        ok: false,
        error:
          compat.blockedReason ??
          `El cassette con formato "${bundle.state.format}" no es compatible físicamente con ${this.hardwareConfig.identity.shortName}.`,
      };
    }
    this.stop();
    this.resetCachedLiveTelemetry();
    const hostSpeed = this.getActiveNominalSpeedMetersPerSec();
    const declaredSpeed = bundle.state.recordedSpeedMetersPerSec;
    const expectedPhysicalDuration = bundle.state.totalLengthMeters / (Math.max(1e-6, hostSpeed) * 60);
    const hasLegacyDurationOrRateMismatch =
      Math.abs((bundle.state.durationMinutes ?? expectedPhysicalDuration) - expectedPhysicalDuration) > 0.05 ||
      Math.abs((bundle.sampleRate ?? PROJECT_SAMPLE_RATE) - PROJECT_SAMPLE_RATE) >= 0.5;
    const isLegacySameFormatWithoutFootprint =
      !bundle.state.isPermanentReference &&
      bundle.state.format === this.hardwareConfig.cassette.defaultFormatSpec.formatId &&
      (declaredSpeed === undefined ||
        (Math.abs(declaredSpeed - hostSpeed) < 1e-4 && hasLegacyDurationOrRateMismatch));
    const preparedBundle: StoredCassetteBundle = isLegacySameFormatWithoutFootprint
      ? normalizeCassetteBundleForSpeed(bundle, hostSpeed, this.session.sampleRate)
      : {
          ...bundle,
          state: JSON.parse(JSON.stringify(bundle.state)) as CassetteState,
        };
    const storageSpeed =
      preparedBundle.state.recordedSpeedMetersPerSec ??
      getPhysicalTapeGeometry(preparedBundle.state.format).nominalSpeedCmPerSec / 100;
    this.cassette = preparedBundle.state;
    this.tape = restoreTapeMediumFromChunks(
      this.cassette,
      preparedBundle.chunks,
      this.session.sampleRate,
      storageSpeed,
      preparedBundle.sampleRate
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    if (this.cassette.currentPositionMeters > 0) {
      const snap = this.transport.getSnapshot();
      this.transport.restoreSnapshot({
        ...snap,
        positionMeters: Math.max(0, Math.min(this.cassette.totalLengthMeters, this.cassette.currentPositionMeters)),
      });
    }
    this.syncCassetteDurationForActiveSpeed();
    this.kernel = null;
    this.session.cassetteId = this.cassette.id;
    this.session.loop = { enabled: false, inMeters: null, outMeters: null };
    this.loopError = null;
    this.session.transport = this.transport.getSnapshot();
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.pushHeadCouplingToBackends();
    this.recomputeTrackSignalActivity();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public insertNewBlankCassette(params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }): void {
    this.stop();
    this.resetCachedLiveTelemetry();
    const form: TapeFormulationId = isValidTapeFormulationId(params.formulationId)
      ? params.formulationId
      : 'tdk-sa';
    this.cassette = createCassetteState({
      id: `cas-${Date.now()}`,
      label: params.label,
      formulationId: form,
      lengthCode: params.lengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      this.session.sampleRate,
      this.hardwareConfig.controls.trackCount
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.kernel = null;
    this.auxReturnGainState = 0;
    this.auxLoopbackState = false;
    this.phonesLevelState = 0;
    this.session = createInitialSessionForMachine({
      id: `sess-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: this.session.sampleRate,
      title: params.label,
    });
    this.session.automation = createDefaultAutomationState();
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.pushHeadCouplingToBackends();
    this.recomputeTrackSignalActivity();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public getSecondaryCassetteState(): CassetteState | null {
    return this.secondaryCassette;
  }

  public getSecondaryTapeMedium(): SparseTapeMedium | null {
    return this.secondaryTape;
  }

  public getSecondaryCassetteBundle(): StoredCassetteBundle | undefined {
    if (!this.secondaryCassette || !this.secondaryTape) return undefined;
    const maxActiveSeconds = Math.max(
      this.secondaryCassette.durationMinutes * 60,
      this.secondaryTape.totalSamplesPerTrack / Math.max(1, this.session.sampleRate)
    );
    return {
      state: this.secondaryCassette,
      sampleRate: this.session.sampleRate,
      chunks: serializeTapeMediumToChunks(
        this.secondaryTape,
        maxActiveSeconds,
        this.session.sampleRate
      ),
      updatedAtMs: Date.now(),
    };
  }

  public insertNewBlankSecondaryCassette(params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }): void {
    const form: TapeFormulationId = isValidTapeFormulationId(params.formulationId)
      ? params.formulationId
      : 'tdk-sa';
    const base = createCassetteState({
      id: `cas-sec-${Date.now()}`,
      label: params.label,
      formulationId: form,
      lengthCode: params.lengthCode,
    });
    const totalLengthMeters = params.lengthCode === 'C-90' ? 128.5875 : 85.725;
    const durationMinutes = params.lengthCode === 'C-90' ? 45 : 30;
    this.secondaryCassette = {
      ...base,
      format: 'conventional-stereo-cassette',
      originMachineId: this.hardwareConfig.identity.machineId,
      totalLengthMeters,
      durationMinutes,
    };
    this.secondaryTape = new SparseTapeMedium(
      totalLengthMeters,
      0.047625,
      this.session.sampleRate,
      2
    );
    this.kernel = null;
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.workletTapeEpoch.secondary += 1;
    this.resetWorkletDeckSyncState('secondary');
    this.postWorkletMessage({
      type: 'loadTapeChunks',
      deck: 'secondary',
      totalLengthMeters,
      nominalSpeedMetersPerSec: 0.047625,
      replaceExisting: true,
      tapeEpoch: this.workletTapeEpoch.secondary,
    });
    this.syncClarionSecondaryExtensionId();
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public insertSecondaryCassetteBundle(bundle: StoredCassetteBundle): {
    ok: boolean;
    error?: string;
  } {
    if (!this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      return { ok: false, error: 'Este modelo no posee deck estéreo secundario.' };
    }
    const geom = getPhysicalTapeGeometry(bundle.state.format);
    if (geom.mediumFamily !== 'compact-cassette' || Math.abs(geom.tapeWidthMm - 3.81) > 0.25) {
      return {
        ok: false,
        error: `Formato "${geom.mediumLabel}" (${geom.tapeWidthMm.toFixed(2)} mm) físicamente incompatible (Clase D) con el deck estéreo Clarion XA-5500 (Compact Cassette 3.81 mm).`,
      };
    }
    const speed = 0.047625;
    const normalizedBundle = normalizeCassetteBundleForSpeed(
      bundle,
      speed,
      this.session.sampleRate
    );
    this.secondaryCassette = {
      ...normalizedBundle.state,
      format: bundle.state.format,
    };
    this.secondaryTape = restoreTapeMediumFromChunks(
      this.secondaryCassette,
      normalizedBundle.chunks,
      this.session.sampleRate,
      speed,
      normalizedBundle.sampleRate
    );
    this.syncClarionSecondaryExtensionId();
    this.kernel = null;
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.workletTapeEpoch.secondary += 1;
    this.resetWorkletDeckSyncState('secondary');
    this.postWorkletMessage({
      type: 'loadTapeChunks',
      deck: 'secondary',
      totalLengthMeters: this.secondaryCassette.totalLengthMeters,
      nominalSpeedMetersPerSec: speed,
      binaryChunks: this.extractBinaryChunksForWorklet([0, 1], this.secondaryTape, 'secondary'),
      replaceExisting: true,
      tapeEpoch: this.workletTapeEpoch.secondary,
    });
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public setCassetteWriteProtected(protectedFlag: boolean): { ok: boolean; error?: string } {
    if (this.cassette.isPermanentReference && !protectedFlag) {
      return {
        ok: false,
        error: this.getPermanentReferenceWriteBlockError(),
      };
    }
    const nextProtected = Boolean(protectedFlag);
    this.cassette = {
      ...this.cassette,
      shellState: {
        ...this.cassette.shellState,
        writeProtected: nextProtected,
      },
      history: {
        entries: [
          ...this.cassette.history.entries,
          {
            id: `hist-wp-${Date.now()}`,
            timestampIso: new Date().toISOString(),
            kind: 'edited',
            description: nextProtected
              ? 'Lengüeta de protección contra escritura activada (solo lectura).'
              : 'Lengüeta de protección contra escritura liberada (grabación habilitada).',
          },
        ],
      },
    };
    const effectiveWriteProtected = this.isPrimaryTapeWriteProtected();
    this.kernel?.setPrimaryWriteProtected(effectiveWriteProtected);
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: this.getEffectiveCassetteBiasOffset(),
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
      calibrationTrimDb: this.cassette.recordedCalibrationTrimDb ?? 0,
      writeProtected: effectiveWriteProtected,
      mediumWowFlutterPercent: computeCassetteAdditionalWowFlutterPercent(this.cassette),
    });
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public setSecondaryCassetteWriteProtected(protectedFlag: boolean): { ok: boolean; error?: string } {
    if (!this.secondaryCassette) {
      return { ok: false, error: 'No hay cassette montado en el deck estéreo secundario XA-5500.' };
    }
    if (this.secondaryCassette.isPermanentReference && !protectedFlag) {
      return { ok: false, error: this.getPermanentReferenceWriteBlockError() };
    }
    const nextProtected = Boolean(protectedFlag);
    this.secondaryCassette = {
      ...this.secondaryCassette,
      shellState: {
        ...this.secondaryCassette.shellState,
        writeProtected: nextProtected,
      },
    };
    const effectiveWriteProtected = this.isSecondaryTapeWriteProtected();
    this.kernel?.setSecondaryCassetteProfile(
      this.secondaryCassette.magneticState.coercivityRetention,
      this.secondaryCassette.defects,
      effectiveWriteProtected,
      this.secondaryCassette.recordedCalibrationTrimDb ?? 0
    );
    this.postWorkletMessage({
      type: 'secondaryCassetteProfile',
      coercivityRetention: this.secondaryCassette.magneticState.coercivityRetention,
      defects: [...this.secondaryCassette.defects],
      writeProtected: effectiveWriteProtected,
      calibrationTrimDb: this.secondaryCassette.recordedCalibrationTrimDb ?? 0,
    });
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public loadFullSession(
    session: Omit<Tascam244Session, 'machineId'> & { machineId?: MachineId | null },
    bundle?: StoredCassetteBundle,
    secondaryBundle?: StoredCassetteBundle
  ): void {
    this.stop();
    this.resetCachedLiveTelemetry();
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
    this.activeFostexLiveTrackStartMeters.fill(null);
    this.activeYamahaLiveTrackStartMeters.fill(null);
    this.lastShuttleMeters = 0;
    this.loopError = null;

    const normalized = normalizeLoadedSession(session);
    const resolved = this.caseHost.resolveMachine(normalized.machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine.setHardwareConfig(this.hardwareConfig);
    this.resizeTelemetryBuffersForActiveMachine();

    const legacySessionRate =
      typeof normalized.sampleRate === 'number' &&
      Number.isFinite(normalized.sampleRate) &&
      normalized.sampleRate > 0
        ? normalized.sampleRate
        : PROJECT_SAMPLE_RATE;
    const targetRate = PROJECT_SAMPLE_RATE;
    const speed =
      this.hardwareConfig.controls.hasDualTapeSpeed && normalized.transport?.tapeSpeedIps === 1.875
        ? 0.047625
        : this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    let tapeReplaced = false;
    if (bundle) {
      const effectiveBundle: StoredCassetteBundle =
        typeof bundle.sampleRate === 'number' &&
        Number.isFinite(bundle.sampleRate) &&
        bundle.sampleRate > 0
          ? bundle
          : { ...bundle, sampleRate: legacySessionRate };
      const declaredSpeed = effectiveBundle.state.recordedSpeedMetersPerSec;
      const expectedPhysicalDuration =
        effectiveBundle.state.totalLengthMeters / (Math.max(1e-6, speed) * 60);
      const hasLegacyDurationOrRateMismatch =
        Math.abs((effectiveBundle.state.durationMinutes ?? expectedPhysicalDuration) - expectedPhysicalDuration) > 0.05 ||
        Math.abs((effectiveBundle.sampleRate ?? targetRate) - targetRate) >= 0.5;
      const isLegacySameFormat =
        !effectiveBundle.state.isPermanentReference &&
        effectiveBundle.state.format === this.hardwareConfig.cassette.defaultFormatSpec.formatId &&
        (declaredSpeed === undefined ||
          (Math.abs(declaredSpeed - speed) < 1e-4 && hasLegacyDurationOrRateMismatch));
      const preparedBundle: StoredCassetteBundle = isLegacySameFormat
        ? normalizeCassetteBundleForSpeed(effectiveBundle, speed, targetRate)
        : {
            ...effectiveBundle,
            state: JSON.parse(JSON.stringify(effectiveBundle.state)) as CassetteState,
          };
      const storageSpeed =
        preparedBundle.state.recordedSpeedMetersPerSec ??
        getPhysicalTapeGeometry(preparedBundle.state.format).nominalSpeedCmPerSec / 100;
      this.cassette = preparedBundle.state;
      this.tape = restoreTapeMediumFromChunks(
        this.cassette,
        preparedBundle.chunks,
        targetRate,
        storageSpeed,
        preparedBundle.sampleRate
      );
      tapeReplaced = true;
    } else if (this.cassette.format !== this.hardwareConfig.cassette.defaultFormatSpec.formatId) {
      this.cassette = createCassetteState({
        id: normalized.cassetteId || `cas-${Date.now()}`,
        label: normalized.productionMetadata?.title || `SESIÓN · ${this.hardwareConfig.identity.shortName}`,
        formulationId: this.hardwareConfig.cassette.recommendedFormulations[0] ?? 'tdk-sa',
        lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
        hardwareConfig: this.hardwareConfig,
      });
      this.tape = new SparseTapeMedium(
        this.cassette.totalLengthMeters,
        speed,
        targetRate,
        this.hardwareConfig.controls.trackCount
      );
      tapeReplaced = true;
    } else if (!this.cassette.isPermanentReference) {
      // Ensure currently mounted cassette metadata remains speed-coherent if session changed speed/duration
      const expectedMinutes = this.cassette.totalLengthMeters / (Math.max(1e-6, speed) * 60);
      if (Math.abs(this.cassette.durationMinutes - expectedMinutes) > 0.05) {
        this.cassette = normalizeCassetteBundleForSpeed(
          {
            state: this.cassette,
            sampleRate: targetRate,
            chunks: [],
            updatedAtMs: Date.now(),
          },
          speed,
          targetRate
        ).state;
      }
    }

    this.auxReturnGainState = normalized.auxReturnGain ?? 0;
    this.auxLoopbackState = Boolean(normalized.auxLoopback);
    this.phonesLevelState = normalized.phonesLevel ?? 0;

    const maxLen = Math.max(1, this.cassette.totalLengthMeters);
    const clampedTransportPos = Math.max(0, Math.min(maxLen, normalized.transport.positionMeters));
    const clampedZeroRef = Math.max(0, Math.min(maxLen, normalized.transport.zeroReferenceMeters));
    const rawLoopIn = normalized.loop?.inMeters ?? null;
    const rawLoopOut = normalized.loop?.outMeters ?? null;
    const clampedLoopIn =
      rawLoopIn !== null ? Math.max(0, Math.min(maxLen, rawLoopIn)) : null;
    const clampedLoopOut =
      rawLoopOut !== null ? Math.max(0, Math.min(maxLen, rawLoopOut)) : null;
    const loopValidAfterClamp =
      clampedLoopIn !== null && clampedLoopOut !== null && clampedLoopOut > clampedLoopIn;

    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.transport.restoreSnapshot({
      ...normalized.transport,
      positionMeters: clampedTransportPos,
      zeroReferenceMeters: clampedZeroRef,
    });

    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      if (secondaryBundle) {
        const secNorm = normalizeCassetteBundleForSpeed(
          secondaryBundle,
          0.047625,
          targetRate
        );
        this.secondaryCassette = {
          ...secNorm.state,
          format: secNorm.state.format,
        };
        this.secondaryTape = restoreTapeMediumFromChunks(
          this.secondaryCassette,
          secNorm.chunks,
          targetRate,
          0.047625,
          secNorm.sampleRate
        );
      } else if (!this.secondaryCassette || !this.secondaryTape) {
        const secBase = createCassetteState({
          id: `cas-sec-${Date.now()}`,
          label: 'MASTER ESTÉREO · XA-5500',
          formulationId: 'tdk-sa',
          lengthCode: 'C-60',
        });
        this.secondaryCassette = {
          ...secBase,
          format: 'conventional-stereo-cassette',
          originMachineId: this.hardwareConfig.identity.machineId,
          totalLengthMeters: 85.725,
          durationMinutes: 30,
        };
        this.secondaryTape = new SparseTapeMedium(85.725, 0.047625, targetRate, 2);
      }
      tapeReplaced = true;
    } else {
      this.secondaryCassette = null;
      this.secondaryTape = null;
    }

    this.kernel = null;
    this.activeLatchedValues.clear();
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryPosMeters = clampedTransportPos;
    this.lastTelemetryVelocityMps = 0;
    this.lastTelemetryTransportState = normalized.transport.state;
    this.resetCachedLiveTelemetry();
    this.session = {
      ...normalized,
      sampleRate: targetRate,
      cassetteId: this.cassette.id,
      automation: sanitizeCaseAutomationState(normalized.automation, {
        routingConfig: normalized.universalRouting,
        hardwareConfig: this.hardwareConfig,
        session: normalized,
      }),
      loop: {
        enabled: Boolean(normalized.loop?.enabled) && loopValidAfterClamp,
        inMeters: clampedLoopIn,
        outMeters: clampedLoopOut,
      },
      transport: this.transport.getSnapshot(),
    };
    this.syncCassetteDurationForActiveSpeed();
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      this.syncSessionMixerFromYamahaMt44Extension(this.getYamahaMt44Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      this.syncClarionSecondaryExtensionId();
      this.syncSessionMixerFromClarion5500Extension(this.getClarion5500Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      this.syncSessionMixerFromFostexX15Extension(this.getFostexX15Extension(), false);
    }
    this.ensureUniversalRouting();
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, tapeReplaced ? 'full' : 'none');
    this.recomputeTrackSignalActivity();
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  /**
   * Duplica la sesión actual (consola, ruteo FX y automatización) conservando intacto
   * el contenido magnético del cassette (Tape Data) para probar mezclas alternativas sin destruir audio.
   */
  public async duplicateSession(newTitle?: string): Promise<Tascam244Session> {
    this.stop();
    const cur = this.session;
    const nowIso = new Date().toISOString();
    const baseTitle = cur.productionMetadata?.title?.trim() || 'Sesión';
    const nextTitle = newTitle?.trim() || `${baseTitle} (Mezcla alt.)`;
    const dupId = `ses-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const dup: Tascam244Session = {
      ...(JSON.parse(JSON.stringify(cur)) as Tascam244Session),
      id: dupId,
      cassetteId: cur.cassetteId,
      automation: sanitizeCaseAutomationState(cur.automation, this.getAutomationContext()),
      productionMetadata: {
        ...cur.productionMetadata,
        title: nextTitle,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      history: [
        ...(cur.history ?? []),
        {
          id: `op-dup-${Date.now()}`,
          timestampIso: nowIso,
          type: 'duplicate-session',
          detail: `Sesión duplicada para experimento de mezcla (${nextTitle}) manteniendo intacto el cassette ${cur.cassetteId}.`,
        },
      ],
    };
    if (typeof indexedDB !== 'undefined') {
      await saveSessionToDb(dup);
    }
    this.loadFullSession(dup);
    return dup;
  }

  public updateChannel(index: number, rawNext: ChannelMixerState): void {
    const prev = this.session.mixer.channels[index];
    const hasTapeTrackOnChannel =
      index < this.hardwareConfig.controls.trackCount &&
      !this.hardwareConfig.controls.lineBChannelNumbers?.includes(index + 1);
    const next: ChannelMixerState = !hasTapeTrackOnChannel
      ? {
          ...rawNext,
          inputSelect:
            rawNext.inputSelect === 'tape'
              ? prev?.inputSelect && prev.inputSelect !== 'tape'
                ? prev.inputSelect
                : 'off'
              : rawNext.inputSelect,
          recArmed: false,
        }
      : rawNext;
    this.session.mixer.channels[index] = { ...next };
    this.kernel?.setChannelState(index, next);
    this.postWorkletMessage({ type: 'channel', index, params: { ...next } });
    const chNum = index + 1;
    if (prev) {
      if (Math.abs(next.fader - prev.fader) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), next.fader);
      }
      if (Math.abs(next.pan - prev.pan) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'pan'), next.pan);
      }
      if (Boolean(next.mute) !== Boolean(prev.mute)) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'mute'), next.mute ? 1 : 0);
      }
      if (Boolean(next.solo) !== Boolean(prev.solo)) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'solo'), next.solo ? 1 : 0);
      }
      if (Math.abs(next.trimDb - prev.trimDb) > 1e-4) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'trimDb'), next.trimDb);
      }
      if (Math.abs((next.lineBGain ?? 0) - (prev.lineBGain ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'lineBGain'), next.lineBGain ?? 0);
      }
      if (Math.abs(next.auxGain - prev.auxGain) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'auxGain'), next.auxGain);
      }
      if (Math.abs(next.auxPan - prev.auxPan) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'auxPan'), next.auxPan);
      }
      if (next.auxMode !== prev.auxMode) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'auxMode'),
          next.auxMode === 'post' ? 2 : next.auxMode === 'pre' ? 1 : 0
        );
      }
      if (Math.abs((next.aux2Gain ?? 0) - (prev.aux2Gain ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'aux2Gain'), next.aux2Gain ?? 0);
      }
      if (Math.abs((next.aux2Pan ?? 0) - (prev.aux2Pan ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'aux2Pan'), next.aux2Pan ?? 0);
      }
      if ((next.aux2Mode ?? 'post') !== (prev.aux2Mode ?? 'post')) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'aux2Mode'),
          next.aux2Mode === 'post' ? 2 : next.aux2Mode === 'pre' ? 1 : 0
        );
      }
      if (Math.abs(next.eqLowMidGainDb - prev.eqLowMidGainDb) > 1e-4) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'),
          next.eqLowMidGainDb
        );
      }
      if (Math.abs(next.eqMidHighGainDb - prev.eqMidHighGainDb) > 1e-4) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'),
          next.eqMidHighGainDb
        );
      }
      if (Math.abs((next.eqHighGainDb ?? 0) - (prev.eqHighGainDb ?? 0)) > 1e-4) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqHighGainDb'),
          next.eqHighGainDb ?? 0
        );
      }
      if (Math.abs(next.eqLowMidFreqHz - prev.eqLowMidFreqHz) > 1e-3) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'),
          next.eqLowMidFreqHz
        );
      }
      if (Math.abs(next.eqMidHighFreqHz - prev.eqMidHighFreqHz) > 1e-3) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'),
          next.eqMidHighFreqHz
        );
      }
      if (Math.abs((next.eqHighFreqHz ?? 10000) - (prev.eqHighFreqHz ?? 10000)) > 1e-3) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqHighFreqHz'),
          next.eqHighFreqHz ?? 10000
        );
      }
      if (Math.abs(next.tapeCueGain - prev.tapeCueGain) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'tapeCueGain'),
          next.tapeCueGain
        );
      }
      if (Math.abs(next.tapeCuePan - prev.tapeCuePan) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'tapeCuePan'),
          next.tapeCuePan
        );
      }
      if (Math.abs((next.monmixLevel ?? 0) - (prev.monmixLevel ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'monmixLevel'),
          next.monmixLevel ?? 0
        );
      }
      if (Math.abs((next.monitorLevel ?? 0) - (prev.monitorLevel ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'monitorLevel'),
          next.monitorLevel ?? 0
        );
      }
      if ((next.busAssignGroup ?? 'off') !== (prev.busAssignGroup ?? 'off')) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'busAssignGroup'),
          next.busAssignGroup === '3-4' ? 2 : next.busAssignGroup === '1-2' ? 1 : 0
        );
      }
      if (next.busLAssign !== prev.busLAssign) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'busLAssign'),
          next.busLAssign === 3 ? 3 : next.busLAssign === 1 ? 1 : 0
        );
      }
      if (next.busRAssign !== prev.busRAssign) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'busRAssign'),
          next.busRAssign === 4 ? 4 : next.busRAssign === 2 ? 2 : 0
        );
      }
      if (next.pgmAssign && prev.pgmAssign) {
        const keys = ['pgmAssign0', 'pgmAssign1', 'pgmAssign2', 'pgmAssign3'] as const;
        for (let b = 0; b < 4; b++) {
          if (Boolean(next.pgmAssign[b]) !== Boolean(prev.pgmAssign[b])) {
            this.recordAutomationChangeIfArmed(
              makeChannelAutomationTarget(chNum, keys[b]),
              next.pgmAssign[b] ? 1 : 0
            );
          }
        }
      }
    }
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44' && index < 4) {
      const ext = this.getYamahaMt44Extension();
      const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      const mmChannels = rawMm30.channels.map((ch, idx) => {
        if (idx !== index) return ch;
        const inputSource: Mm30SessionState['channels'][number]['inputSource'] =
          next.inputSelect === 'off' ? 'off' : next.inputSelect === 'tape' ? 'tape' : 'mic-line';
        return {
          ...ch,
          inputSource,
          trimDb: next.trimDb,
          toneDb: Math.max(-12, Math.min(12, next.eqMidHighGainDb)),
          fader: next.fader,
          pan: next.pan,
          echoSend: next.auxGain,
          mute: Boolean(next.mute),
          preampModelId: next.preampModelId ?? ch.preampModelId,
          eqModelId: next.eqModelId ?? ch.eqModelId,
          eqLowMidFreqHz: next.eqLowMidFreqHz,
          eqLowMidGainDb: next.eqLowMidGainDb,
          eqMidHighFreqHz: next.eqMidHighFreqHz,
          eqMidHighGainDb: next.eqMidHighGainDb,
        };
      }) as Mm30SessionState['channels'];
      const allowRec = ext.mt44.hasReflectiveFoil !== false || index < 2;
      const targetRecMode = Boolean(next.recArmed) && allowRec ? 'rec' : 'play';
      const tracks = ext.mt44.tracks.map((tr, idx) =>
        idx === index ? { ...tr, mode: targetRecMode } : tr
      ) as YamahaMt44SystemSessionExtension['mt44']['tracks'];
      const syncedExt = normalizeYamahaMt44SystemSessionExtension({
        ...ext,
        mt44: { ...ext.mt44, tracks },
        mm30: { ...rawMm30, channels: mmChannels } as unknown as Record<string, unknown>,
      });
      this.applyYamahaLivePunchTransitions(ext, syncedExt);
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': syncedExt,
      };
      this.kernel?.applyYamahaMt44Extension(syncedExt);
      this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: syncedExt });
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15' && index < 2) {
      const ext = this.getFostexX15Extension();
      const channels = ext.channels.map((ch, idx) => {
        if (idx !== index) return ch;
        const inputSelect: FostexX15SystemSessionExtension['channels'][number]['inputSelect'] =
          next.inputSelect === 'mic-line'
            ? 'mic'
            : next.inputSelect === 'line'
            ? 'line'
            : 'remix';
        let recAssign = ch.recAssign;
        if (next.recArmed === false) {
          recAssign = 'safe';
        } else if (idx === 0 && (next.busLAssign === 1 || next.busLAssign === 3)) {
          recAssign = next.busLAssign;
        } else if (idx === 1 && (next.busRAssign === 2 || next.busRAssign === 4)) {
          recAssign = next.busRAssign;
        }
        return {
          ...ch,
          inputSelect,
          trimDb: Math.max(0, Math.min(40, next.trimDb)),
          fader: next.fader,
          bassDb: Math.max(-12, Math.min(12, next.eqLowMidGainDb)),
          trebleDb: Math.max(-12, Math.min(12, next.eqMidHighGainDb)),
          recAssign,
          audioInputDeviceId: next.audioInputDeviceId,
          audioInputChannel: next.audioInputChannel,
          preampModelId: next.preampModelId ?? ch.preampModelId,
          eqModelId: next.eqModelId ?? ch.eqModelId,
          eqLowMidFreqHz: next.eqLowMidFreqHz,
          eqMidHighFreqHz: next.eqMidHighFreqHz,
        };
      }) as FostexX15SystemSessionExtension['channels'];
      const syncedExt = normalizeFostexX15SystemSessionExtension({
        ...ext,
        channels,
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'fostex-x15': syncedExt,
      };
      this.kernel?.applyFostexX15Extension(syncedExt);
      this.postWorkletMessage({ type: 'fostexX15Extension', extension: syncedExt });
    }
    if (
      prev &&
      (prev.audioInputDeviceId !== next.audioInputDeviceId ||
        prev.audioInputChannel !== next.audioInputChannel)
    ) {
      this.rebuildInputRoutingMatrix();
    }

    const wantsLiveAudio =
      isExternalChannelInput(next.inputSelect) ||
      Boolean(next.monitorEnabled);
    if (wantsLiveAudio && this.canCreateAudioContextInEnv()) {
      void this.ensureAudioContext().catch(() => {});
      const needsExtInput =
        isExternalChannelInput(next.inputSelect) ||
        (Boolean(next.monitorEnabled) && next.monitorSource === 'input');
      const devId = next.audioInputDeviceId ?? 'default';
      const md = this.getMediaDevicesApi();
      const alreadyAuthorized =
        this.deviceStreams.size > 0 ||
        this.micStream !== null ||
        this.hasEnumeratedDeviceLabels;
      if (
        needsExtInput &&
        alreadyAuthorized &&
        devId !== 'test-synth' &&
        this.externalSourceMode === 'microphone' &&
        !this.deviceStreams.has(devId) &&
        md?.getUserMedia
      ) {
        void this.connectAudioInputDevice(devId);
      }
    }

    this.onUpdate?.();
  }

  public restoreFactoryPreampAndEq(channelIndex?: number): void {
    const factoryId = this.hardwareConfig.identity.machineId;
    const factoryTrimMax = this.hardwareConfig.preamp.trimRangeDb.value;
    const factoryEq = this.hardwareConfig.equalizer;
    const factoryEqGainLimit = factoryEq.gainRangeDb.value;
    const isShelving =
      factoryEq.topology === 'two-band-shelving' ||
      factoryEq.topology === 'two-band-bass-treble';
    const chCount = this.session.mixer.channels.length;

    const indices =
      typeof channelIndex === 'number' && channelIndex >= 0 && channelIndex < chCount
        ? [channelIndex]
        : Array.from({ length: chCount }, (_, i) => i);

    for (const idx of indices) {
      const ch = this.session.mixer.channels[idx];
      if (!ch) continue;
      const next: ChannelMixerState = {
        ...ch,
        preampModelId: factoryId,
        eqModelId: factoryId,
        trimDb: Math.max(0, Math.min(factoryTrimMax, ch.trimDb)),
        eqLowMidGainDb: Math.max(-factoryEqGainLimit, Math.min(factoryEqGainLimit, ch.eqLowMidGainDb)),
        eqMidHighGainDb: Math.max(-factoryEqGainLimit, Math.min(factoryEqGainLimit, ch.eqMidHighGainDb)),
        eqLowMidFreqHz: isShelving
          ? factoryEq.lowShelfCornerHz?.value ?? 100
          : Math.max(factoryEq.lowMidMinHz.value, Math.min(factoryEq.lowMidMaxHz.value, ch.eqLowMidFreqHz)),
        eqMidHighFreqHz: isShelving
          ? factoryEq.highShelfCornerHz?.value ?? 10000
          : Math.max(factoryEq.midHighMinHz.value, Math.min(factoryEq.midHighMaxHz.value, ch.eqMidHighFreqHz)),
      };
      this.session.mixer.channels[idx] = next;
      this.kernel?.setChannelState(idx, next);
      this.postWorkletMessage({ type: 'channel', index: idx, params: { ...next } });
    }

    if (factoryId === 'yamaha-mt44') {
      this.updateYamahaMt44Extension((prev) => {
        const rawMm30 = prev.mm30 as {
          channels?: Array<Record<string, unknown>>;
          [k: string]: unknown;
        };
        if (!Array.isArray(rawMm30?.channels)) return prev;
        const nextChannels = rawMm30.channels.map((ch, idx) => {
          if (typeof channelIndex === 'number' && idx !== channelIndex) return ch;
          const trimVal = typeof ch.trimDb === 'number' ? ch.trimDb : 0;
          const toneVal = typeof ch.toneDb === 'number' ? ch.toneDb : 0;
          return {
            ...ch,
            preampModelId: 'yamaha-mt44',
            eqModelId: 'yamaha-mt44',
            trimDb: Math.max(0, Math.min(50, trimVal)),
            toneDb: Math.max(-12, Math.min(12, toneVal)),
            eqLowMidFreqHz: 250,
            eqLowMidGainDb: 0,
            eqMidHighFreqHz: 10000,
            eqMidHighGainDb: Math.max(-12, Math.min(12, toneVal)),
          };
        });
        return {
          ...prev,
          mm30: {
            ...rawMm30,
            channels: nextChannels,
          },
        };
      });
      return;
    }

    if (factoryId === 'clarion-5500') {
      this.updateClarion5500Extension((prev) => ({
        ...prev,
        xa5500: {
          ...prev.xa5500,
          channels: prev.xa5500.channels.map((ch, idx) => {
            if (typeof channelIndex === 'number' && idx !== channelIndex) return ch;
            return {
              ...ch,
              preampModelId: 'clarion-5500',
              eqModelId: 'clarion-5500',
              inputTrimDb: Math.max(0, Math.min(45, ch.inputTrimDb)),
              bassDb: Math.max(-12, Math.min(12, ch.bassDb)),
              trebleDb: Math.max(-12, Math.min(12, ch.trebleDb)),
            };
          }) as typeof prev.xa5500.channels,
        },
      }));
      return;
    }

    if (factoryId === 'fostex-x15') {
      this.updateFostexX15Extension((prev) => ({
        ...prev,
        channels: prev.channels.map((ch, idx) => {
          if (typeof channelIndex === 'number' && idx !== channelIndex) return ch;
          return {
            ...ch,
            preampModelId: 'fostex-x15',
            eqModelId: 'fostex-x15',
            trimDb: Math.max(0, Math.min(40, ch.trimDb)),
            bassDb: Math.max(-12, Math.min(12, ch.bassDb)),
            trebleDb: Math.max(-12, Math.min(12, ch.trebleDb)),
            eqLowMidFreqHz: 100,
            eqMidHighFreqHz: 10000,
          };
        }) as typeof prev.channels,
      }));
      return;
    }

    this.onUpdate?.();
  }

  public setChannelAccessInsert(index: number, insert: AccessInsertType | UniversalProcessorType): void {
    if (index < 0 || index >= this.hardwareConfig.controls.channelCount) return;
    this.accessInsertsState[index] = insert;
    const routing = this.ensureUniversalRouting();
    const channelNumber = index + 1;
    const slotId = `slot-ch${channelNumber}-access`;
    let slot = routing.processorSlots.find((s) => s.id === slotId);
    if (!slot) {
      slot = {
        id: slotId,
        label: `CH ${channelNumber} · Inserción Access`,
        processorType: insert,
        bypassed: false,
        params: getDefaultParamsForProcessor(insert),
      };
      routing.processorSlots.push(slot);
    } else if (slot.processorType !== insert) {
      slot.processorType = insert;
      slot.bypassed = false;
      slot.params = getDefaultParamsForProcessor(insert);
    }

    const pointId = `ch-${channelNumber}:post-preamp`;
    let conn = routing.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
    if (!conn) {
      routing.connections.push({
        id: `conn-insert-ch${channelNumber}-post-preamp`,
        type: 'insert',
        sourceNodeId: pointId,
        destinationNodeId: pointId,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [slotId],
      });
    } else {
      if (!conn.processorSlotIds) conn.processorSlotIds = [];
      if (!conn.processorSlotIds.includes(slotId)) {
        conn.processorSlotIds.unshift(slotId);
      }
      conn.enabled = true;
    }

    if (this.kernel) {
      this.kernel.setChannelAccessInsert(index, insert);
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    } else {
      this.session.universalRouting = cloneUniversalRoutingConfig(routing);
    }
    this.postWorkletMessage({ type: 'accessInsert', index, insert });
    this.onUpdate?.();
  }

  public updateUniversalSlotParams(
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ): void {
    const routing = this.ensureUniversalRouting();
    const prevSlot = routing.processorSlots.find((s) => s.id === slotId);
    const prevParams = prevSlot ? { ...prevSlot.params } : null;
    const prevBypassed = prevSlot?.bypassed;

    const { updatedSlotIds } = applyReelTapeSlotPatch(routing, slotId, params, bypassed);
    if (updatedSlotIds.length === 0) return;

    if (this.kernel) {
      const kRouting = this.kernel.getUniversalRoutingConfig();
      kRouting.reelTapeGroups = routing.reelTapeGroups ? { ...routing.reelTapeGroups } : undefined;
      for (let i = 0; i < updatedSlotIds.length; i++) {
        const id = updatedSlotIds[i];
        const s = routing.processorSlots.find((x) => x.id === id);
        if (!s) continue;
        const kSlot = kRouting.processorSlots.find((x) => x.id === id);
        if (kSlot) {
          kSlot.reelTapeIndependentBackup = s.reelTapeIndependentBackup
            ? { ...s.reelTapeIndependentBackup }
            : undefined;
        }
        const isPrimary = id === slotId;
        this.kernel.routingEngine.updateSlotParameters(
          id,
          s.params,
          isPrimary ? bypassed : undefined,
          false
        );
      }
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    } else {
      this.session.universalRouting = cloneUniversalRoutingConfig(routing);
    }

    for (let i = 0; i < updatedSlotIds.length; i++) {
      const id = updatedSlotIds[i];
      const s = routing.processorSlots.find((x) => x.id === id);
      if (!s) continue;
      const isPrimary = id === slotId;
      this.postWorkletMessage({
        type: 'routingSlotParams',
        slotId: id,
        params: { ...s.params },
        bypassed: isPrimary ? bypassed : undefined,
      });
    }

    if (prevBypassed !== undefined && bypassed !== undefined && bypassed !== prevBypassed) {
      this.recordAutomationChangeIfArmed(
        `fx:${slotId}:bypass` as AutomationTargetKey,
        bypassed ? 1 : 0
      );
    }
    if (prevParams) {
      for (const [paramKey, val] of Object.entries(params)) {
        if (typeof val !== 'number' || !Number.isFinite(val)) continue;
        const oldVal = prevParams[paramKey];
        if (oldVal === undefined || Math.abs(val - oldVal) > 1e-5) {
          this.recordAutomationChangeIfArmed(
            `fx:${slotId}:${paramKey}` as AutomationTargetKey,
            val
          );
        }
      }
    }

    this.syncAccessStateFromRouting();
    this.onUpdate?.();
  }

  public setInspectedReelTapeSlot(slotId: string | null): void {
    this.inspectedReelTapeSlotId = slotId;
    this.kernel?.setInspectedReelTapeSlot(slotId);
    this.postWorkletMessage({ type: 'setInspectedReelTapeSlot', slotId });
  }

  public updateUniversalConnectionParams(
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: SendInsertTap;
      chainBypassed?: boolean;
    }
  ): void {
    const routing = this.ensureUniversalRouting();
    const conn = routing.connections.find((c) => c.id === connId);
    if (!conn) return;

    const prevGain = conn.params.gain;
    const prevEnabled = conn.enabled;
    const prevChainByp = Boolean(conn.chainBypassed);

    if (patch.enabled === true && !conn.enabled && conn.type !== 'insert') {
      const check = validateRoutingConnection(this.machine.capabilities, routing, {
        ...conn,
        enabled: true,
      });
      if (!check.valid) return;
    }

    if (patch.enabled !== undefined) conn.enabled = patch.enabled;
    if (patch.chainBypassed !== undefined) conn.chainBypassed = patch.chainBypassed;
    if (patch.gain !== undefined) conn.params.gain = patch.gain;
    if (patch.pan !== undefined) conn.params.pan = patch.pan;
    if (patch.preFader !== undefined) conn.params.preFader = patch.preFader;
    if (patch.insertTap !== undefined) conn.params.insertTap = patch.insertTap;

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateConnectionParams(connId, patch);
      if (!ok) return;
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    } else {
      this.session.universalRouting = cloneUniversalRoutingConfig(routing);
    }
    this.postWorkletMessage({ type: 'routingConnParams', connId, patch: { ...patch } });

    if (
      (conn.id === 'conn-insert-master' ||
        (conn.type === 'insert' && conn.sourceNodeId === 'master:master-bus')) &&
      patch.chainBypassed !== undefined &&
      Boolean(patch.chainBypassed) !== prevChainByp
    ) {
      this.recordAutomationChangeIfArmed(
        'master:insertChainBypass',
        patch.chainBypassed ? 1 : 0
      );
    }
    const sendMatch = /^conn-send-ch(\d+)-fx-bus-(1|2)$/.exec(connId);
    if (sendMatch) {
      const nextEffective = conn.enabled ? conn.params.gain : 0;
      const prevEffective = prevEnabled ? prevGain : 0;
      if (Math.abs(nextEffective - prevEffective) > 1e-5) {
        const chNum = Number(sendMatch[1]);
        const fxParam = sendMatch[2] === '1' ? 'fxSendA' : 'fxSendB';
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, fxParam),
          nextEffective
        );
      }
    }

    this.onUpdate?.();
  }

  public updateUniversalReturnState(
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ): void {
    const routing = this.ensureUniversalRouting();
    const ret = routing.returns.find((r) => r.id === retId);
    if (!ret) return;

    const prevVol = ret.volume;
    const prevPan = ret.pan;
    const prevMute = Boolean(ret.mute);
    const prevSolo = Boolean(ret.solo);
    const prevChainByp = Boolean(ret.chainBypassed);

    if (patch.volume !== undefined) ret.volume = patch.volume;
    if (patch.pan !== undefined) ret.pan = patch.pan;
    if (patch.mute !== undefined) ret.mute = patch.mute;
    if (patch.solo !== undefined) ret.solo = patch.solo;
    if (patch.chainBypassed !== undefined) ret.chainBypassed = patch.chainBypassed;

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateReturnState(retId, patch);
      if (!ok) return;
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    } else {
      this.session.universalRouting = cloneUniversalRoutingConfig(routing);
    }
    this.postWorkletMessage({ type: 'routingReturnState', retId, patch: { ...patch } });

    if (patch.volume !== undefined && Math.abs(patch.volume - prevVol) > 1e-5) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:volume` as AutomationTargetKey,
        patch.volume
      );
    }
    if (patch.pan !== undefined && Math.abs(patch.pan - prevPan) > 1e-5) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:pan` as AutomationTargetKey,
        patch.pan
      );
    }
    if (patch.mute !== undefined && Boolean(patch.mute) !== prevMute) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:mute` as AutomationTargetKey,
        patch.mute ? 1 : 0
      );
    }
    if (patch.solo !== undefined && Boolean(patch.solo) !== prevSolo) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:solo` as AutomationTargetKey,
        patch.solo ? 1 : 0
      );
    }
    if (patch.chainBypassed !== undefined && Boolean(patch.chainBypassed) !== prevChainByp) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:chainBypassed` as AutomationTargetKey,
        patch.chainBypassed ? 1 : 0
      );
      this.recordAutomationChangeIfArmed(
        `master:fxBusBypass:${retId}` as AutomationTargetKey,
        patch.chainBypassed ? 1 : 0
      );
    }

    this.onUpdate?.();
  }

  public updateUniversalBusState(
    busId: string,
    patch: {
      gain?: number;
      pan?: number;
      muted?: boolean;
      chainBypassed?: boolean;
    }
  ): void {
    const routing = this.ensureUniversalRouting();
    const bus = routing.buses.find((b) => b.id === busId);
    if (!bus) return;

    const prevGain = bus.gain;
    const prevPan = bus.pan;
    const prevMuted = Boolean(bus.muted);
    const prevChainByp = Boolean(bus.chainBypassed);

    if (patch.gain !== undefined) bus.gain = patch.gain;
    if (patch.pan !== undefined) bus.pan = patch.pan;
    if (patch.muted !== undefined) bus.muted = patch.muted;
    if (patch.chainBypassed !== undefined) bus.chainBypassed = patch.chainBypassed;

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateBusState(busId, patch);
      if (!ok) return;
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    } else {
      this.session.universalRouting = cloneUniversalRoutingConfig(routing);
    }
    this.postWorkletMessage({ type: 'routingBusState', busId, patch: { ...patch } });

    if (patch.gain !== undefined && Math.abs(patch.gain - prevGain) > 1e-5) {
      this.recordAutomationChangeIfArmed(`bus:${busId}:gain` as AutomationTargetKey, patch.gain);
    }
    if (patch.pan !== undefined && Math.abs(patch.pan - prevPan) > 1e-5) {
      this.recordAutomationChangeIfArmed(`bus:${busId}:pan` as AutomationTargetKey, patch.pan);
    }
    if (patch.muted !== undefined && Boolean(patch.muted) !== prevMuted) {
      this.recordAutomationChangeIfArmed(
        `bus:${busId}:muted` as AutomationTargetKey,
        patch.muted ? 1 : 0
      );
    }
    if (patch.chainBypassed !== undefined && Boolean(patch.chainBypassed) !== prevChainByp) {
      this.recordAutomationChangeIfArmed(
        `bus:${busId}:chainBypassed` as AutomationTargetKey,
        patch.chainBypassed ? 1 : 0
      );
    }

    this.onUpdate?.();
  }

  public updateUniversalRouting(next: UniversalRoutingGraphConfig): void {
    const sanitized = sanitizeRoutingGraph(
      this.machine.capabilities,
      cloneUniversalRoutingConfig(next)
    ).config;
    this.session.universalRouting = sanitized;
    if (this.kernel) {
      this.kernel.setUniversalRoutingConfig(this.session.universalRouting, false);
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    }
    this.postWorkletMessage({ type: 'universalRouting', config: this.session.universalRouting });
    this.syncAccessStateFromRouting();
    this.onUpdate?.();
  }

  public resetUniversalRouting(): void {
    const def = createDefaultUniversalRoutingConfig(this.machine.capabilities);
    this.updateUniversalRouting(def);
  }

  public getUniversalRoutingOutputConfig(): RoutingEngineOutputConfig {
    const current = this.ensureUniversalRouting().outputConfig;
    const defaults = createDefaultRoutingOutputConfig();
    return current
      ? {
          printReturnsToMixdown: current.printReturnsToMixdown !== false,
          printMasterInsertsToMixdown: current.printMasterInsertsToMixdown !== false,
          printChannelInsertsToRecord: current.printChannelInsertsToRecord !== false,
        }
      : defaults;
  }

  public setUniversalRoutingOutputConfig(patch: Partial<RoutingEngineOutputConfig>): void {
    const routing = cloneUniversalRoutingConfig(this.ensureUniversalRouting());
    routing.outputConfig = {
      ...this.getUniversalRoutingOutputConfig(),
      ...patch,
    };
    this.updateUniversalRouting(routing);
  }

  public setRecordingMode(mode: RecordingMode): void {
    const effectiveMode = this.hardwareConfig.recording.supportedModes.includes(mode)
      ? mode
      : this.hardwareConfig.recording.defaultMode;
    this.session.recordingMode = effectiveMode;
    this.kernel?.setRecordingMode(effectiveMode);
    this.postWorkletMessage({ type: 'recordingMode', value: effectiveMode });
    this.onUpdate?.();
  }

  public setMonitoringMode(mode: MonitoringMode): void {
    this.session.monitoringMode = mode;
    this.kernel?.setMonitoringMode(mode);
    this.postWorkletMessage({ type: 'monitoring', value: mode });
    this.onUpdate?.();
  }

  public setDbxEnabled(enabled: boolean): void {
    const effective =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      (this.hardwareConfig.noiseReduction.switchable
        ? enabled
        : this.hardwareConfig.noiseReduction.enabledByDefault);
    this.session.mixer.dbxGlobalEnabled = effective;
    this.kernel?.setDbxEnabled(effective);
    this.postWorkletMessage({ type: 'dbx', value: effective });
    this.onUpdate?.();
  }

  public setDbxTrackSwitches(patch: {
    tracks12?: boolean;
    tracks34?: boolean;
    track4SyncBypass?: boolean;
  }): void {
    if (!this.hardwareConfig.controls.hasRearDbxSwitches) return;
    if (patch.tracks12 !== undefined) {
      this.session.mixer.dbxTracks12Enabled = Boolean(patch.tracks12);
    }
    if (patch.tracks34 !== undefined) {
      this.session.mixer.dbxTracks34Enabled = Boolean(patch.tracks34);
    }
    if (patch.track4SyncBypass !== undefined) {
      this.session.mixer.dbxTrack4SyncBypass = Boolean(patch.track4SyncBypass);
    }
    const t12 = this.session.mixer.dbxTracks12Enabled ?? true;
    const t34 = this.session.mixer.dbxTracks34Enabled ?? true;
    const t4Sync = Boolean(this.session.mixer.dbxTrack4SyncBypass);
    this.kernel?.setDbxTrackSwitches(t12, t34, t4Sync);
    this.postWorkletMessage({
      type: 'dbxSwitches',
      tracks12: t12,
      tracks34: t34,
      track4SyncBypass: t4Sync,
    });
    this.onUpdate?.();
  }

  public setDolbyCServiceBypass(bypass: boolean): void {
    if (this.hardwareConfig.noiseReduction.system !== 'dolby-c') return;
    const next = Boolean(bypass);
    this.session.mixer.dolbyCServiceBypass = next;
    this.kernel?.setDolbyCServiceBypass(next);
    this.postWorkletMessage({ type: 'dolbyCServiceBypass', value: next });
    this.onUpdate?.();
  }

  public setFostexPhonesSource(source: FostexPhonesSource): void {
    this.session.fostexPhonesSource = source;
    this.kernel?.setFostexPhonesSource(source);
    this.postWorkletMessage({ type: 'fostexPhonesSource', value: source });
    this.onUpdate?.();
  }

  public setFostexMeterMode(mode: FostexMeterMode): void {
    this.session.fostexMeterMode = mode === 'mixer' ? 'mixer' : 'recorder';
    this.kernel?.setFostexMeterMode(this.session.fostexMeterMode);
    this.postWorkletMessage({ type: 'fostexMeterMode', value: this.session.fostexMeterMode });
    this.onUpdate?.();
  }

  public setFostexAuxInLevels(auxIn1: number, auxIn2: number): void {
    const prevA1 = this.session.mixer.auxIn1Level ?? 1;
    const prevA2 = this.session.mixer.auxIn2Level ?? 1;
    const a1 = Number.isFinite(auxIn1) ? Math.max(0, Math.min(1, auxIn1)) : 1;
    const a2 = Number.isFinite(auxIn2) ? Math.max(0, Math.min(1, auxIn2)) : 1;
    this.session.mixer.auxIn1Level = a1;
    this.session.mixer.auxIn2Level = a2;
    this.kernel?.setFostexAuxInLevels(a1, a2);
    this.postWorkletMessage({ type: 'fostexAuxInLevels', auxIn1: a1, auxIn2: a2 });
    if (Math.abs(a1 - prevA1) > 1e-5) {
      this.recordAutomationChangeIfArmed('master:auxIn1Level', a1);
    }
    if (Math.abs(a2 - prevA2) > 1e-5) {
      this.recordAutomationChangeIfArmed('master:auxIn2Level', a2);
    }
    this.onUpdate?.();
  }

  public async setFostexTrackRecordState(
    trackIndex: 0 | 1 | 2 | 3,
    nextState: TrackRecordState
  ): Promise<{ ok: boolean; errorMessage?: string }> {
    if (!this.hardwareConfig.controls.hasTrackRecStateMachine) {
      return { ok: false };
    }
    if (
      (nextState === 'record' || nextState === 'record-ready') &&
      this.isPrimaryTapeWriteProtected()
    ) {
      return {
        ok: false,
        errorMessage: this.getPrimaryTapeWriteBlockError(),
      };
    }
    const states: [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState] = [
      ...(this.session.trackRecStates ?? ['safe', 'safe', 'safe', 'safe']),
    ] as [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState];
    const prevState = states[trackIndex];
    if (prevState === nextState) {
      return { ok: true };
    }
    const transportSnap = this.transport.getSnapshot();

    // Entering live RECORD while transport is in PLAY requires valid audio context & inputs
    if (nextState === 'record' && transportSnap.state === 'PLAY') {
      try {
        await this.ensureAudioContext();
      } catch (err) {
        return {
          ok: false,
          errorMessage:
            err instanceof Error ? err.message : 'No se pudo inicializar el motor de audio.',
        };
      }
      this.activeFostexLiveTrackStartMeters[trackIndex] = transportSnap.positionMeters;
    }

    // Punching out of live RECORD while transport stays in PLAY commits the punched region
    if (
      prevState === 'record' &&
      nextState !== 'record' &&
      this.activeFostexLiveTrackStartMeters[trackIndex] !== null
    ) {
      const startM = this.activeFostexLiveTrackStartMeters[trackIndex]!;
      const endM = transportSnap.positionMeters;
      this.activeFostexLiveTrackStartMeters[trackIndex] = null;
      if (endM > startM + 0.002) {
        this.recordingEngine.commitRecordedRegion({
          session: this.session,
          cassette: this.cassette,
          trackIndex,
          startMeters: startM,
          endMeters: endM,
          generation: 1,
          recordingLevel: 0,
          dbxEnabled: false,
          operationType: 'punch-in',
        });
      }
      this.recomputeTrackSignalActivity();
    }

    states[trackIndex] = nextState;
    this.session.trackRecStates = states;
    this.kernel?.setFostexTrackRecStates(states);
    this.postWorkletMessage({ type: 'fostexTrackRecStates', states: [...states] });
    this.notifyAllListeners();
    return { ok: true };
  }

  public getYamahaMt44Extension(): YamahaMt44SystemSessionExtension {
    const existing = this.session.machineExtensions?.['yamaha-mt44'];
    if (existing) {
      return normalizeYamahaMt44SystemSessionExtension(existing);
    }
    const base = createDefaultYamahaMt44SystemSessionExtension();
    const rawMm30 =
      (base.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
    const syncedChannels = rawMm30.channels.map((ch, idx) => {
      const sessCh = this.session.mixer.channels[idx];
      if (!sessCh) return ch;
      const inputSource: Mm30SessionState['channels'][number]['inputSource'] =
        sessCh.inputSelect === 'off'
          ? 'off'
          : sessCh.inputSelect === 'tape'
          ? 'tape'
          : 'mic-line';
      return {
        ...ch,
        inputSource,
        trimDb: sessCh.trimDb,
        fader: sessCh.fader,
        pan: sessCh.pan,
        echoSend: sessCh.auxGain,
        mute: Boolean(sessCh.mute),
        eqLowMidFreqHz: sessCh.eqLowMidFreqHz,
        eqLowMidGainDb: sessCh.eqLowMidGainDb,
        eqMidHighFreqHz: sessCh.eqMidHighFreqHz,
        eqMidHighGainDb: sessCh.eqMidHighGainDb,
      };
    }) as Mm30SessionState['channels'];
    const created: YamahaMt44SystemSessionExtension = {
      ...base,
      mt44: {
        ...base.mt44,
        phonesLevel: this.phonesLevelState,
      },
      mm30: {
        ...rawMm30,
        channels: syncedChannels,
        masterFader: this.session.mixer.masterFader,
        phonesLevel: this.phonesLevelState,
      } as unknown as Record<string, unknown>,
    };
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'yamaha-mt44': created,
    };
    return created;
  }

  private syncYamahaRecordedRegionsFromSession(): void {
    if (this.hardwareConfig.identity.machineId !== 'yamaha-mt44') return;
    const ext = this.getYamahaMt44Extension();
    const tracks = ext.mt44.tracks.map((tr, i) => ({
      ...tr,
      recordedRegions: this.session.tracks[i].recordings.map((r) => ({ ...r })),
    })) as YamahaMt44SystemSessionExtension['mt44']['tracks'];
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'yamaha-mt44': {
        ...ext,
        mt44: {
          ...ext.mt44,
          tracks,
        },
      },
    };
  }

  private syncSessionMixerFromYamahaMt44Extension(
    ext: YamahaMt44SystemSessionExtension,
    pushKernelAndWorklet: boolean
  ): void {
    const mm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
    const chCount = Math.min(4, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      const cur = this.session.mixer.channels[i];
      const mmCh = mm30.channels?.[i];
      const mtTr = ext.mt44.tracks[i];
      if (!cur || !mmCh || !mtTr) continue;

      const mappedInput: ChannelMixerState['inputSelect'] =
        mmCh.inputSource === 'off' ? 'off' : mmCh.inputSource === 'tape' ? 'tape' : 'mic-line';
      const nextRecArmed =
        mtTr.mode === 'rec' && (ext.mt44.hasReflectiveFoil !== false || i < 2);
      const nextPreamp = mmCh.preampModelId ?? 'yamaha-mt44';
      const nextEq = mmCh.eqModelId ?? 'yamaha-mt44';
      const nextLowHz = mmCh.eqLowMidFreqHz ?? 250;
      const nextLowDb = mmCh.eqLowMidGainDb ?? 0;
      const nextHighHz = mmCh.eqMidHighFreqHz ?? 10000;
      const nextHighDb =
        nextEq === 'yamaha-mt44' ? mmCh.toneDb : mmCh.eqMidHighGainDb ?? mmCh.toneDb;

      const changed =
        cur.recArmed !== nextRecArmed ||
        cur.inputSelect !== mappedInput ||
        cur.preampModelId !== nextPreamp ||
        cur.eqModelId !== nextEq ||
        cur.trimDb !== mmCh.trimDb ||
        cur.eqLowMidFreqHz !== nextLowHz ||
        cur.eqLowMidGainDb !== nextLowDb ||
        cur.eqMidHighFreqHz !== nextHighHz ||
        cur.eqMidHighGainDb !== nextHighDb ||
        cur.fader !== mmCh.fader ||
        cur.pan !== mmCh.pan ||
        cur.auxGain !== mmCh.echoSend ||
        Boolean(cur.mute) !== Boolean(mmCh.mute);

      if (!changed) continue;

      const nextCh: ChannelMixerState = {
        ...cur,
        recArmed: nextRecArmed,
        inputSelect: mappedInput,
        preampModelId: nextPreamp,
        eqModelId: nextEq,
        trimDb: mmCh.trimDb,
        eqLowMidFreqHz: nextLowHz,
        eqLowMidGainDb: nextLowDb,
        eqMidHighFreqHz: nextHighHz,
        eqMidHighGainDb: nextHighDb,
        fader: mmCh.fader,
        pan: mmCh.pan,
        auxGain: mmCh.echoSend,
        mute: Boolean(mmCh.mute),
      };
      this.session.mixer.channels[i] = nextCh;

      if (pushKernelAndWorklet) {
        this.kernel?.setChannelState(i, nextCh);
        this.postWorkletMessage({ type: 'channel', index: i, params: { ...nextCh } });
        const chNum = i + 1;
        if (Math.abs(nextCh.fader - cur.fader) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), nextCh.fader);
        }
        if (Math.abs(nextCh.pan - cur.pan) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'pan'), nextCh.pan);
        }
        if (Boolean(nextCh.mute) !== Boolean(cur.mute)) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'mute'), nextCh.mute ? 1 : 0);
        }
        if (Math.abs(nextCh.trimDb - cur.trimDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'trimDb'), nextCh.trimDb);
        }
        if (Math.abs(nextCh.auxGain - cur.auxGain) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'auxGain'), nextCh.auxGain);
        }
        if (Math.abs(nextCh.eqLowMidGainDb - cur.eqLowMidGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'),
            nextCh.eqLowMidGainDb
          );
        }
        if (Math.abs(nextCh.eqMidHighGainDb - cur.eqMidHighGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'),
            nextCh.eqMidHighGainDb
          );
        }
        if (Math.abs(nextCh.eqLowMidFreqHz - cur.eqLowMidFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'),
            nextCh.eqLowMidFreqHz
          );
        }
        if (Math.abs(nextCh.eqMidHighFreqHz - cur.eqMidHighFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'),
            nextCh.eqMidHighFreqHz
          );
        }
        if (
          mappedInput !== cur.inputSelect &&
          isExternalChannelInput(mappedInput) &&
          this.canCreateAudioContextInEnv()
        ) {
          void this.ensureAudioContext().catch(() => {});
        }
      }
    }

    if (
      typeof mm30.masterFader === 'number' &&
      Number.isFinite(mm30.masterFader) &&
      Math.abs(this.session.mixer.masterFader - mm30.masterFader) > 1e-6
    ) {
      this.session.mixer.masterFader = mm30.masterFader;
      if (pushKernelAndWorklet) {
        this.kernel?.setMasterFader(mm30.masterFader);
        this.postWorkletMessage({ type: 'masterFader', value: mm30.masterFader });
        this.recordAutomationChangeIfArmed('master:fader', mm30.masterFader);
      }
    }
  }

  private applyYamahaLivePunchTransitions(
    prev: YamahaMt44SystemSessionExtension,
    next: YamahaMt44SystemSessionExtension
  ): void {
    if (this.isPrimaryTapeWriteProtected()) return;
    const trSnap = this.transport.getSnapshot();
    const isRolling = trSnap.state === 'PLAY' || trSnap.state === 'RECORD';
    if (!isRolling) return;

    let anyArmed = false;
    let committedAny = false;
    for (let t = 0; t < 4; t++) {
      const idx = t as 0 | 1 | 2 | 3;
      const wasRec =
        prev.mt44.tracks[idx]?.mode === 'rec' &&
        (prev.mt44.hasReflectiveFoil !== false || idx < 2);
      const isRec =
        next.mt44.tracks[idx]?.mode === 'rec' &&
        (next.mt44.hasReflectiveFoil !== false || idx < 2);
      if (isRec) anyArmed = true;

      if (!wasRec && isRec) {
        this.disarmLoopForRecordingIfActive();
        if (this.activeYamahaLiveTrackStartMeters[idx] === null) {
          this.activeYamahaLiveTrackStartMeters[idx] = trSnap.positionMeters;
        }
        if (this.canCreateAudioContextInEnv()) {
          void this.ensureAudioContext().catch(() => {});
        }
      } else if (wasRec && !isRec) {
        const startM = this.activeYamahaLiveTrackStartMeters[idx];
        this.activeYamahaLiveTrackStartMeters[idx] = null;
        if (startM !== null && trSnap.positionMeters > startM + 0.002) {
          this.recordingEngine.commitRecordedRegion({
            session: this.session,
            cassette: this.cassette,
            trackIndex: idx,
            startMeters: startM,
            endMeters: trSnap.positionMeters,
            generation: 1,
            recordingLevel: 0,
            dbxEnabled: false,
            nrMode: prev.mt44.tracks[idx]?.dolbyMode ?? 'off',
            operationType: 'punch-in',
          });
          next.mt44.tracks[idx] = {
            ...next.mt44.tracks[idx],
            recordedRegions: this.session.tracks[idx].recordings.map((r) => ({ ...r })),
          };
          committedAny = true;
        }
      }
    }

    if (anyArmed && trSnap.state === 'PLAY') {
      this.transport.pressRecord();
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'record' });
    } else if (!anyArmed && trSnap.state === 'RECORD' && this.activeRecordStartMeters === null) {
      this.transport.punchOutToPlay();
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
    }
    if (committedAny) {
      this.recomputeTrackSignalActivity();
    }
  }

  public updateYamahaMt44Extension(
    updater:
      | YamahaMt44SystemSessionExtension
      | ((prev: YamahaMt44SystemSessionExtension) => YamahaMt44SystemSessionExtension)
  ): YamahaMt44SystemSessionExtension {
    const prev = this.getYamahaMt44Extension();
    const rawNext = typeof updater === 'function' ? updater(prev) : updater;
    let next = normalizeYamahaMt44SystemSessionExtension(rawNext);
    if (this.isPrimaryTapeWriteProtected()) {
      next = normalizeYamahaMt44SystemSessionExtension({
        ...next,
        mt44: {
          ...next.mt44,
          tracks: next.mt44.tracks.map((tr) =>
            tr.mode === 'rec' ? { ...tr, mode: 'play' as const } : tr
          ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
      });
    }
    const prevMm30 = (prev.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
    const nextMm30 = (next.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();

    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'yamaha-mt44': next,
    };

    if (Math.abs(next.mt44.requestedPitchFraction - prev.mt44.requestedPitchFraction) > 1e-6) {
      this.transport.setPitch(next.mt44.requestedPitchFraction);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'pitch', value: next.mt44.requestedPitchFraction });
    }
    if (next.mt44.zeroReturnMode !== prev.mt44.zeroReturnMode) {
      this.transport.setZeroReturnMode(next.mt44.zeroReturnMode);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'zeroReturnMode', value: next.mt44.zeroReturnMode });
    }

    const mm30PhonesChanged = Math.abs((nextMm30.phonesLevel ?? 0.7) - (prevMm30.phonesLevel ?? 0.7)) > 1e-6;
    const mt44PhonesChanged = Math.abs(next.mt44.phonesLevel - prev.mt44.phonesLevel) > 1e-6;
    if (mm30PhonesChanged || mt44PhonesChanged) {
      const nextPhones = mm30PhonesChanged ? nextMm30.phonesLevel : next.mt44.phonesLevel;
      this.phonesLevelState = nextPhones;
      this.session.phonesLevel = nextPhones;
      this.kernel?.setPhonesLevel(nextPhones);
      this.postWorkletMessage({ type: 'phonesLevel', value: nextPhones });
    }

    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      this.syncSessionMixerFromYamahaMt44Extension(next, true);
      this.applyYamahaLivePunchTransitions(prev, next);
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': next,
      };
      if (Math.abs((nextMm30.auxInLevel ?? 0.75) - (prevMm30.auxInLevel ?? 0.75)) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:mm30AuxInLevel', nextMm30.auxInLevel);
      }
      if (Boolean(nextMm30.graphicEqEnabled) !== Boolean(prevMm30.graphicEqEnabled)) {
        this.recordAutomationChangeIfArmed(
          'master:graphicEqEnabled',
          nextMm30.graphicEqEnabled ? 1 : 0
        );
      }
      for (let b = 0; b < 7; b++) {
        const nb = nextMm30.graphicEqBandsDb[b] ?? 0;
        const pb = prevMm30.graphicEqBandsDb[b] ?? 0;
        if (Math.abs(nb - pb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            `master:graphicEqBand:${b as 0 | 1 | 2 | 3 | 4 | 5 | 6}`,
            nb
          );
        }
      }
      if (Boolean(nextMm30.echo.enabled) !== Boolean(prevMm30.echo.enabled)) {
        this.recordAutomationChangeIfArmed('master:echoEnabled', nextMm30.echo.enabled ? 1 : 0);
      }
      if (Math.abs(nextMm30.echo.time - prevMm30.echo.time) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoTime', nextMm30.echo.time);
      }
      if (Math.abs(nextMm30.echo.repeat - prevMm30.echo.repeat) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoRepeat', nextMm30.echo.repeat);
      }
      if (Math.abs(nextMm30.echo.level - prevMm30.echo.level) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoLevel', nextMm30.echo.level);
      }
      if (mm30PhonesChanged || mt44PhonesChanged) {
        this.recordAutomationChangeIfArmed(
          'master:phonesLevel',
          mm30PhonesChanged ? nextMm30.phonesLevel : next.mt44.phonesLevel
        );
      }
    }

    this.kernel?.applyYamahaMt44Extension(next);
    this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
    this.notifyAllListeners();
    return next;
  }

  private mapXaInputSourceToChannelInputSelect(
    src: Clarion5500SystemSessionExtension['xa5500']['channels'][number]['inputSource']
  ): ChannelMixerState['inputSelect'] {
    if (src === 'mic-line') return 'mic-line';
    if (src === 'guitar-hi-z' || src === 'aux') return 'line';
    if (src === 'off') return 'off';
    return 'tape';
  }

  private syncSessionMixerFromClarion5500Extension(
    ext: Clarion5500SystemSessionExtension,
    pushKernelAndWorklet: boolean
  ): void {
    const chCount = Math.min(4, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      const cur = this.session.mixer.channels[i];
      const xdCh = ext.xd5500.channels[i];
      const xaCh = ext.xa5500.channels[i];
      if (!cur || !xdCh || !xaCh) continue;

      const mappedInput = this.mapXaInputSourceToChannelInputSelect(xaCh.inputSource);
      const nextRecArmed = xdCh.mode === 'rec';
      const nextPreamp = xaCh.preampModelId ?? 'clarion-5500';
      const nextEq = xaCh.eqModelId ?? 'clarion-5500';
      const nextLowHz = xaCh.eqLowMidFreqHz ?? 100;
      const nextHighHz = xaCh.eqMidHighFreqHz ?? 10000;

      const changed =
        cur.recArmed !== nextRecArmed ||
        cur.inputSelect !== mappedInput ||
        cur.preampModelId !== nextPreamp ||
        cur.eqModelId !== nextEq ||
        cur.trimDb !== xaCh.inputTrimDb ||
        cur.eqLowMidFreqHz !== nextLowHz ||
        cur.eqLowMidGainDb !== xaCh.bassDb ||
        cur.eqMidHighFreqHz !== nextHighHz ||
        cur.eqMidHighGainDb !== xaCh.trebleDb ||
        cur.fader !== xaCh.fader ||
        cur.pan !== xaCh.pan ||
        cur.mute !== xaCh.mute ||
        cur.solo !== xaCh.solo;

      if (!changed) continue;

      const nextCh: ChannelMixerState = {
        ...cur,
        recArmed: nextRecArmed,
        inputSelect: mappedInput,
        preampModelId: nextPreamp,
        eqModelId: nextEq,
        trimDb: xaCh.inputTrimDb,
        eqLowMidFreqHz: nextLowHz,
        eqLowMidGainDb: xaCh.bassDb,
        eqMidHighFreqHz: nextHighHz,
        eqMidHighGainDb: xaCh.trebleDb,
        fader: xaCh.fader,
        pan: xaCh.pan,
        mute: xaCh.mute,
        solo: xaCh.solo,
      };
      this.session.mixer.channels[i] = nextCh;

      if (pushKernelAndWorklet) {
        this.kernel?.setChannelState(i, nextCh);
        this.postWorkletMessage({ type: 'channel', index: i, params: { ...nextCh } });
        const chNum = i + 1;
        if (Math.abs(nextCh.fader - cur.fader) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), nextCh.fader);
        }
        if (Math.abs(nextCh.pan - cur.pan) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'pan'), nextCh.pan);
        }
        if (Boolean(nextCh.mute) !== Boolean(cur.mute)) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'mute'), nextCh.mute ? 1 : 0);
        }
        if (Boolean(nextCh.solo) !== Boolean(cur.solo)) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'solo'), nextCh.solo ? 1 : 0);
        }
        if (Math.abs(nextCh.trimDb - cur.trimDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'trimDb'), nextCh.trimDb);
        }
        if (Math.abs(nextCh.eqLowMidGainDb - cur.eqLowMidGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'),
            nextCh.eqLowMidGainDb
          );
        }
        if (Math.abs(nextCh.eqMidHighGainDb - cur.eqMidHighGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'),
            nextCh.eqMidHighGainDb
          );
        }
        if (Math.abs(nextCh.eqLowMidFreqHz - cur.eqLowMidFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'),
            nextCh.eqLowMidFreqHz
          );
        }
        if (Math.abs(nextCh.eqMidHighFreqHz - cur.eqMidHighFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'),
            nextCh.eqMidHighFreqHz
          );
        }
        if (
          mappedInput !== cur.inputSelect &&
          isExternalChannelInput(mappedInput) &&
          this.canCreateAudioContextInEnv()
        ) {
          void this.ensureAudioContext().catch(() => {});
        }
      }
    }

    if (Math.abs(this.session.mixer.masterFader - ext.xa5500.masterLevel) > 1e-6) {
      this.session.mixer.masterFader = ext.xa5500.masterLevel;
      if (pushKernelAndWorklet) {
        this.kernel?.setMasterFader(ext.xa5500.masterLevel);
        this.postWorkletMessage({ type: 'masterFader', value: ext.xa5500.masterLevel });
        this.recordAutomationChangeIfArmed('master:fader', ext.xa5500.masterLevel);
      }
    }
  }

  private isClarionPlayPunchActive(state: TransportSnapshot['state']): boolean {
    if (this.hardwareConfig.identity.machineId !== 'clarion-5500' || state !== 'PLAY') {
      return false;
    }
    const ext = this.session.machineExtensions?.['clarion-5500'];
    return Boolean(
      ext?.xd5500?.punchInArmed && ext.xd5500.channels.some((c) => c.mode === 'rec')
    );
  }

  public getClarion5500Extension(): Clarion5500SystemSessionExtension {
    const existing = this.session.machineExtensions?.['clarion-5500'];
    if (existing) {
      return normalizeClarion5500SystemSessionExtension(existing);
    }
    const created = createDefaultClarion5500SystemSessionExtension();
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'clarion-5500': created,
    };
    return created;
  }

  public updateClarion5500Extension(
    updater:
      | Clarion5500SystemSessionExtension
      | ((prev: Clarion5500SystemSessionExtension) => Clarion5500SystemSessionExtension)
  ): Clarion5500SystemSessionExtension {
    const prev = this.getClarion5500Extension();
    const rawNext = typeof updater === 'function' ? updater(prev) : updater;
    let next = normalizeClarion5500SystemSessionExtension(rawNext);
    if (this.isPrimaryTapeWriteProtected()) {
      next = normalizeClarion5500SystemSessionExtension({
        ...next,
        xd5500: {
          ...next.xd5500,
          punchInArmed: false,
          channels: next.xd5500.channels.map((ch) =>
            ch.mode === 'rec' ? { ...ch, mode: 'play' as const } : ch
          ) as Clarion5500SystemSessionExtension['xd5500']['channels'],
        },
        interconnect: {
          ...next.interconnect,
          xaMasterOutToXdRecord: false,
        },
      });
    }
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'clarion-5500': next,
    };
    if (Math.abs(next.xd5500.pitchFraction - prev.xd5500.pitchFraction) > 1e-6) {
      this.transport.setPitch(next.xd5500.pitchFraction);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'pitch', value: next.xd5500.pitchFraction });
    }
    if (
      Math.abs(next.xd5500.phonesLevel - prev.xd5500.phonesLevel) > 1e-6 ||
      Math.abs(next.xa5500.phonesLevel - prev.xa5500.phonesLevel) > 1e-6
    ) {
      const nextPhones = Math.max(next.xd5500.phonesLevel, next.xa5500.phonesLevel);
      this.phonesLevelState = nextPhones;
      this.session.phonesLevel = nextPhones;
      this.kernel?.setPhonesLevel(nextPhones);
      this.postWorkletMessage({ type: 'phonesLevel', value: nextPhones });
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      this.syncSessionMixerFromClarion5500Extension(next, true);
      for (let i = 0; i < 4; i++) {
        const nc = next.xa5500.channels[i];
        const pc = prev.xa5500.channels[i];
        if (!nc || !pc) continue;
        if (Math.abs(nc.monitorLevel - pc.monitorLevel) > 1e-5) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(i + 1, 'monitorLevel'),
            nc.monitorLevel
          );
        }
        if (Boolean(nc.effectAssign) !== Boolean(pc.effectAssign)) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(i + 1, 'xaEffectAssign'),
            nc.effectAssign ? 1 : 0
          );
        }
      }
      if (Boolean(next.xa5500.graphicEqEnabled) !== Boolean(prev.xa5500.graphicEqEnabled)) {
        this.recordAutomationChangeIfArmed(
          'master:graphicEqEnabled',
          next.xa5500.graphicEqEnabled ? 1 : 0
        );
      }
      for (let b = 0; b < 7; b++) {
        const nb = next.xa5500.graphicEqBandsDb[b] ?? 0;
        const pb = prev.xa5500.graphicEqBandsDb[b] ?? 0;
        if (Math.abs(nb - pb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            `master:graphicEqBand:${b as 0 | 1 | 2 | 3 | 4 | 5 | 6}`,
            nb
          );
        }
      }
      if (next.xa5500.echo.mode !== prev.xa5500.echo.mode) {
        this.recordAutomationChangeIfArmed(
          'master:echoMode',
          next.xa5500.echo.mode === 'echo-2' ? 2 : next.xa5500.echo.mode === 'echo-1' ? 1 : 0
        );
      }
      if (Math.abs(next.xa5500.echo.delayMs - prev.xa5500.echo.delayMs) > 1e-3) {
        this.recordAutomationChangeIfArmed('master:echoDelayMs', next.xa5500.echo.delayMs);
      }
      if (Math.abs(next.xa5500.echo.repeat - prev.xa5500.echo.repeat) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoRepeat', next.xa5500.echo.repeat);
      }
      if (Math.abs(next.xa5500.echo.level - prev.xa5500.echo.level) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoLevel', next.xa5500.echo.level);
      }
      if (
        Math.abs(next.xd5500.phonesLevel - prev.xd5500.phonesLevel) > 1e-6 ||
        Math.abs(next.xa5500.phonesLevel - prev.xa5500.phonesLevel) > 1e-6
      ) {
        this.recordAutomationChangeIfArmed(
          'master:phonesLevel',
          Math.max(next.xd5500.phonesLevel, next.xa5500.phonesLevel)
        );
      }
      if (!this.isPrimaryTapeWriteProtected()) {
        const trSnap = this.transport.getSnapshot();
        const wasPlayPunch =
          trSnap.state === 'PLAY' &&
          Boolean(prev.xd5500.punchInArmed) &&
          prev.xd5500.channels.some((c) => c.mode === 'rec');
        const isNowPlayPunch =
          trSnap.state === 'PLAY' &&
          Boolean(next.xd5500.punchInArmed) &&
          next.xd5500.channels.some((c) => c.mode === 'rec');
        if (!wasPlayPunch && isNowPlayPunch && this.activeRecordStartMeters === null) {
          this.disarmLoopForRecordingIfActive();
          this.activeRecordStartMeters = trSnap.positionMeters;
          this.activeRecordTracks = next.xd5500.channels
            .map((c, idx) => (c.mode === 'rec' ? idx : -1))
            .filter((idx): idx is 0 | 1 | 2 | 3 => idx >= 0);
          this.activeRecordGen = 1;
        } else if (wasPlayPunch && !isNowPlayPunch && this.activeRecordStartMeters !== null) {
          this.finalizeActiveRecordingRegion(trSnap.positionMeters);
        }
      }
    }
    this.kernel?.applyClarion5500Extension(next);
    this.postWorkletMessage({ type: 'clarion5500Extension', extension: next });
    this.notifyAllListeners();
    return next;
  }

  public dispatchClarionStereoDeckCommand(
    command: ClarionStereoDeckCommand,
    value?: number
  ): void {
    if (this.hardwareConfig.identity.machineId !== 'clarion-5500') return;
    if (command === 'record' && this.isSecondaryTapeWriteProtected()) {
      this.notifyAllListeners();
      return;
    }
    if (command === 'apc' && typeof value === 'number') {
      this.updateClarion5500Extension((prev) => ({
        ...prev,
        xa5500: {
          ...prev.xa5500,
          stereoDeck: {
            ...prev.xa5500.stereoDeck,
            apcTargetIndex: Math.max(0, Math.min(12, Math.round(value))),
          },
        },
      }));
    }
    if (!this.kernel && this.canCreateAudioContextInEnv() && (command === 'play' || command === 'record')) {
      void this.ensureAudioContext()
        .then(() => {
          this.kernel?.dispatchClarionStereoDeckCommand(command, value);
          this.postWorkletMessage({ type: 'clarionStereoDeckCommand', command, value });
          this.notifyAllListeners();
        })
        .catch(() => {});
      return;
    }
    if (this.canCreateAudioContextInEnv() && (command === 'play' || command === 'record')) {
      void this.ensureAudioContext().catch(() => {});
    }
    this.kernel?.dispatchClarionStereoDeckCommand(command, value);
    this.postWorkletMessage({ type: 'clarionStereoDeckCommand', command, value });
    this.notifyAllListeners();
  }

  public getFostexX15Extension(): FostexX15SystemSessionExtension {
    const existing = this.session.machineExtensions?.['fostex-x15'];
    if (existing) {
      return normalizeFostexX15SystemSessionExtension(existing);
    }
    const base = createDefaultFostexX15SystemSessionExtension();
    const created: FostexX15SystemSessionExtension = {
      ...base,
      phonesLevel: this.phonesLevelState,
      pitchFraction: this.transport.getSnapshot().pitchFraction,
    };
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'fostex-x15': created,
    };
    return created;
  }

  private syncSessionMixerFromFostexX15Extension(
    ext: FostexX15SystemSessionExtension,
    pushKernelAndWorklet: boolean
  ): void {
    const chCount = Math.min(2, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      const cur = this.session.mixer.channels[i];
      const xCh = ext.channels[i];
      if (!cur || !xCh) continue;

      const mappedInput: ChannelMixerState['inputSelect'] =
        xCh.inputSelect === 'mic'
          ? 'mic-line'
          : xCh.inputSelect === 'line'
          ? 'line'
          : 'tape';
      const nextRecArmed = xCh.recAssign !== 'safe';
      const nextBusL =
        i === 0 && (xCh.recAssign === 1 || xCh.recAssign === 3) ? xCh.recAssign : 'off';
      const nextBusR =
        i === 1 && (xCh.recAssign === 2 || xCh.recAssign === 4) ? xCh.recAssign : 'off';
      const nextGroup: ChannelMixerState['busAssignGroup'] =
        xCh.recAssign === 1 || xCh.recAssign === 2
          ? '1-2'
          : xCh.recAssign === 3 || xCh.recAssign === 4
          ? '3-4'
          : 'off';
      const nextPreamp = xCh.preampModelId ?? 'fostex-x15';
      const nextEq = xCh.eqModelId ?? 'fostex-x15';
      const nextLowHz = xCh.eqLowMidFreqHz ?? 100;
      const nextHighHz = xCh.eqMidHighFreqHz ?? 10000;
      const nextDevId =
        xCh.audioInputDeviceId !== undefined
          ? xCh.audioInputDeviceId ?? undefined
          : cur.audioInputDeviceId;
      const nextDevCh = (xCh.audioInputChannel ??
        cur.audioInputChannel) as ChannelMixerState['audioInputChannel'];

      const changed =
        cur.recArmed !== nextRecArmed ||
        cur.inputSelect !== mappedInput ||
        cur.busLAssign !== nextBusL ||
        cur.busRAssign !== nextBusR ||
        cur.busAssignGroup !== nextGroup ||
        cur.preampModelId !== nextPreamp ||
        cur.eqModelId !== nextEq ||
        cur.trimDb !== xCh.trimDb ||
        cur.eqLowMidFreqHz !== nextLowHz ||
        cur.eqLowMidGainDb !== xCh.bassDb ||
        cur.eqMidHighFreqHz !== nextHighHz ||
        cur.eqMidHighGainDb !== xCh.trebleDb ||
        cur.fader !== xCh.fader ||
        cur.audioInputDeviceId !== nextDevId ||
        cur.audioInputChannel !== nextDevCh;

      if (!changed) continue;

      const nextCh: ChannelMixerState = {
        ...cur,
        recArmed: nextRecArmed,
        inputSelect: mappedInput,
        busLAssign: nextBusL,
        busRAssign: nextBusR,
        busAssignGroup: nextGroup,
        pan: i === 0 ? -1 : 1,
        preampModelId: nextPreamp,
        eqModelId: nextEq,
        trimDb: xCh.trimDb,
        eqLowMidFreqHz: nextLowHz,
        eqLowMidGainDb: xCh.bassDb,
        eqMidHighFreqHz: nextHighHz,
        eqMidHighGainDb: xCh.trebleDb,
        fader: xCh.fader,
        audioInputDeviceId: nextDevId,
        audioInputChannel: nextDevCh,
      };
      this.session.mixer.channels[i] = nextCh;

      if (pushKernelAndWorklet) {
        this.kernel?.setChannelState(i, nextCh);
        this.postWorkletMessage({ type: 'channel', index: i, params: { ...nextCh } });
        const chNum = i + 1;
        if (Math.abs(nextCh.fader - cur.fader) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), nextCh.fader);
        }
        if (Math.abs(nextCh.trimDb - cur.trimDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'trimDb'), nextCh.trimDb);
        }
        if (Math.abs(nextCh.eqLowMidGainDb - cur.eqLowMidGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'),
            nextCh.eqLowMidGainDb
          );
        }
        if (Math.abs(nextCh.eqMidHighGainDb - cur.eqMidHighGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'),
            nextCh.eqMidHighGainDb
          );
        }
        if (Math.abs(nextCh.eqLowMidFreqHz - cur.eqLowMidFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'),
            nextCh.eqLowMidFreqHz
          );
        }
        if (Math.abs(nextCh.eqMidHighFreqHz - cur.eqMidHighFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'),
            nextCh.eqMidHighFreqHz
          );
        }
        if (
          mappedInput !== cur.inputSelect &&
          isExternalChannelInput(mappedInput) &&
          this.canCreateAudioContextInEnv()
        ) {
          void this.ensureAudioContext().catch(() => {});
        }
      }
    }
  }

  public updateFostexX15Extension(
    updater:
      | FostexX15SystemSessionExtension
      | ((prev: FostexX15SystemSessionExtension) => FostexX15SystemSessionExtension)
  ): FostexX15SystemSessionExtension {
    const prev = this.getFostexX15Extension();
    const rawNext = typeof updater === 'function' ? updater(prev) : updater;
    let next = normalizeFostexX15SystemSessionExtension(rawNext);
    if (this.isPrimaryTapeWriteProtected()) {
      next = normalizeFostexX15SystemSessionExtension({
        ...next,
        channels: [
          { ...next.channels[0], recAssign: 'safe' },
          { ...next.channels[1], recAssign: 'safe' },
        ],
      });
    }
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'fostex-x15': next,
    };

    if (Math.abs(next.pitchFraction - prev.pitchFraction) > 1e-6) {
      this.transport.setPitch(next.pitchFraction);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'pitch', value: next.pitchFraction });
    }
    if (Math.abs(next.phonesLevel - prev.phonesLevel) > 1e-6) {
      this.phonesLevelState = next.phonesLevel;
      this.session.phonesLevel = next.phonesLevel;
      this.kernel?.setPhonesLevel(next.phonesLevel);
      this.postWorkletMessage({ type: 'phonesLevel', value: next.phonesLevel });
      this.recordAutomationChangeIfArmed('master:phonesLevel', next.phonesLevel);
    }
    if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      this.syncSessionMixerFromFostexX15Extension(next, true);
      for (let t = 0; t < 4; t++) {
        const nm = next.monmix[t];
        const pm = prev.monmix[t];
        if (!nm || !pm) continue;
        if (Math.abs(nm.gain - pm.gain) > 1e-5) {
          this.recordAutomationChangeIfArmed(
            `monmix:${(t + 1) as 1 | 2 | 3 | 4}:gain`,
            nm.gain
          );
        }
        if (Math.abs(nm.pan - pm.pan) > 1e-5) {
          this.recordAutomationChangeIfArmed(
            `monmix:${(t + 1) as 1 | 2 | 3 | 4}:pan`,
            nm.pan
          );
        }
      }
    }

    this.kernel?.applyFostexX15Extension(next);
    this.postWorkletMessage({ type: 'fostexX15Extension', extension: next });
    this.notifyAllListeners();
    return next;
  }

  public setMasterFader(value: number): void {
    this.session.mixer.masterFader = value;
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.getYamahaMt44Extension();
      const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      if (Math.abs((rawMm30.masterFader ?? 0.75) - value) > 1e-6) {
        const next: YamahaMt44SystemSessionExtension = {
          ...ext,
          mm30: { ...rawMm30, masterFader: value } as unknown as Record<string, unknown>,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': next,
        };
        this.kernel?.applyYamahaMt44Extension(next);
        this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
      }
    }
    this.kernel?.setMasterFader(value);
    this.postWorkletMessage({ type: 'masterFader', value });
    this.recordAutomationChangeIfArmed('master:fader', value);
    this.onUpdate?.();
  }

  public setAuxReturnGain(value: number): void {
    this.auxReturnGainState = value;
    this.session.auxReturnGain = value;
    this.kernel?.setAuxReturnGain(value);
    this.postWorkletMessage({ type: 'auxReturn', value });
    this.recordAutomationChangeIfArmed('auxReturn:gain', value);
    this.onUpdate?.();
  }

  public setAuxLoopback(enabled: boolean): void {
    this.auxLoopbackState = enabled;
    this.session.auxLoopback = enabled;
    this.kernel?.aux.setLoopbackEnabled(enabled);
    this.kernel?.aux2.setLoopbackEnabled(enabled);
    this.postWorkletMessage({ type: 'auxLoopback', value: enabled });
    this.onUpdate?.();
  }

  public setPhonesLevel(value: number): void {
    const prevPhones = this.phonesLevelState;
    this.phonesLevelState = value;
    this.session.phonesLevel = value;
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.getYamahaMt44Extension();
      const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      const next: YamahaMt44SystemSessionExtension = {
        ...ext,
        mt44: {
          ...ext.mt44,
          phonesLevel: value,
        },
        mm30: {
          ...rawMm30,
          phonesLevel: value,
        } as unknown as Record<string, unknown>,
      };
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': next,
      };
      this.kernel?.applyYamahaMt44Extension(next);
      this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const ext = this.getFostexX15Extension();
      if (Math.abs(ext.phonesLevel - value) > 1e-6) {
        const next: FostexX15SystemSessionExtension = {
          ...ext,
          phonesLevel: value,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'fostex-x15': next,
        };
        this.kernel?.applyFostexX15Extension(next);
        this.postWorkletMessage({ type: 'fostexX15Extension', extension: next });
      }
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const ext = this.getClarion5500Extension();
      if (
        Math.abs(ext.xd5500.phonesLevel - value) > 1e-6 ||
        Math.abs(ext.xa5500.phonesLevel - value) > 1e-6
      ) {
        const next: Clarion5500SystemSessionExtension = {
          ...ext,
          xd5500: {
            ...ext.xd5500,
            phonesLevel: value,
          },
          xa5500: {
            ...ext.xa5500,
            phonesLevel: value,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': next,
        };
        this.kernel?.applyClarion5500Extension(next);
        this.postWorkletMessage({ type: 'clarion5500Extension', extension: next });
      }
    }
    this.kernel?.setPhonesLevel(value);
    this.postWorkletMessage({ type: 'phonesLevel', value });
    if (Math.abs(value - prevPhones) > 1e-5) {
      this.recordAutomationChangeIfArmed('master:phonesLevel', value);
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    this.onUpdate?.();
  }

  public setPitch(pitchFraction: number): void {
    this.transport.setPitch(pitchFraction);
    this.session.transport = this.transport.getSnapshot();
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.getYamahaMt44Extension();
      if (Math.abs(ext.mt44.requestedPitchFraction - this.session.transport.pitchFraction) > 1e-6) {
        const next: YamahaMt44SystemSessionExtension = {
          ...ext,
          mt44: {
            ...ext.mt44,
            requestedPitchFraction: this.session.transport.pitchFraction,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': next,
        };
        this.kernel?.applyYamahaMt44Extension(next);
        this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
      }
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const ext = this.getClarion5500Extension();
      if (Math.abs(ext.xd5500.pitchFraction - this.session.transport.pitchFraction) > 1e-6) {
        const next: Clarion5500SystemSessionExtension = {
          ...ext,
          xd5500: {
            ...ext.xd5500,
            pitchFraction: this.session.transport.pitchFraction,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': next,
        };
        this.kernel?.applyClarion5500Extension(next);
        this.postWorkletMessage({ type: 'clarion5500Extension', extension: next });
      }
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const ext = this.getFostexX15Extension();
      if (Math.abs(ext.pitchFraction - this.session.transport.pitchFraction) > 1e-6) {
        const next: FostexX15SystemSessionExtension = {
          ...ext,
          pitchFraction: this.session.transport.pitchFraction,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'fostex-x15': next,
        };
        this.kernel?.applyFostexX15Extension(next);
        this.postWorkletMessage({ type: 'fostexX15Extension', extension: next });
      }
    }
    this.postWorkletMessage({ type: 'pitch', value: pitchFraction });
    this.notifyAllListeners();
  }

  public setPitchEnabled(enabled: boolean): void {
    if (!this.hardwareConfig.controls.hasPitchEnableSwitch) return;
    this.transport.setPitchEnabled(enabled);
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'pitchEnabled', value: enabled });
    this.notifyAllListeners();
  }

  public setTapeSpeedIps(ips: 1.875 | 3.75): void {
    if (!this.hardwareConfig.controls.hasDualTapeSpeed) return;
    this.transport.setTapeSpeedIps(ips);
    this.session.transport = this.transport.getSnapshot();
    this.syncCassetteDurationForActiveSpeed();
    this.postWorkletMessage({ type: 'tapeSpeed', value: ips });
    this.pushHeadCouplingToBackends();
    this.notifyAllListeners();
  }

  public setMemoryMeters(meters: number | null): void {
    if (!this.hardwareConfig.controls.hasMemorySearch) return;
    this.transport.setMemoryMeters(meters);
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'memoryMeters', value: this.session.transport.memoryMeters ?? null });
    this.notifyAllListeners();
  }

  public setMemoryAtCurrentPosition(): void {
    if (!this.hardwareConfig.controls.hasMemorySearch) return;
    this.transport.setMemoryAtCurrentPosition();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'memoryMeters', value: this.session.transport.memoryMeters ?? null });
    this.notifyAllListeners();
  }

  public clearMemory(): void {
    if (!this.hardwareConfig.controls.hasMemorySearch) return;
    this.transport.clearMemory();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'memoryMeters', value: null });
    this.notifyAllListeners();
  }

  public searchMemory(): void {
    if (!this.hardwareConfig.controls.hasMemorySearch) return;
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressSearchMemory();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'searchMemory' });
    this.notifyAllListeners();
  }

  public setZeroReturnMode(mode: 'stop' | 'play'): void {
    if (!this.hardwareConfig.controls.hasZeroReturnPlayMode) return;
    this.transport.setZeroReturnMode(mode);
    this.session.transport = this.transport.getSnapshot();
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.getYamahaMt44Extension();
      if (ext.mt44.zeroReturnMode !== mode) {
        const next: YamahaMt44SystemSessionExtension = {
          ...ext,
          mt44: {
            ...ext.mt44,
            zeroReturnMode: mode,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': next,
        };
        this.kernel?.applyYamahaMt44Extension(next);
        this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
      }
    }
    this.postWorkletMessage({ type: 'zeroReturnMode', value: mode });
    this.notifyAllListeners();
  }

  public setRehearsalEnabled(enabled: boolean): void {
    if (!this.hardwareConfig.controls.hasRehearsalRepeat) return;
    this.transport.setRehearsalEnabled(enabled);
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'rehearsal', value: enabled });
    this.notifyAllListeners();
  }

  public getAvailableMaterialMeters(): number {
    let maxEnd = 0;
    for (const segs of this.trackSignalActivity) {
      for (const seg of segs) {
        if (seg.endMeters > maxEnd) maxEnd = seg.endMeters;
      }
    }
    for (const tr of this.session.tracks) {
      for (const reg of tr.recordings) {
        if (reg.endPosition > maxEnd) maxEnd = reg.endPosition;
      }
    }
    return Math.min(this.cassette.totalLengthMeters, maxEnd);
  }

  private getNormalizedSessionLoop(): LoopRangeState {
    if (!this.session.loop) {
      this.session.loop = { enabled: false, inMeters: null, outMeters: null };
    }
    return this.session.loop;
  }

  private validateLoopBounds(
    inMeters: number | null,
    outMeters: number | null,
    forActivation: boolean
  ): { ok: boolean; error?: string; inMeters: number | null; outMeters: number | null } {
    const available = this.getAvailableMaterialMeters();
    if (available <= 0) {
      return {
        ok: false,
        error: 'No hay audio grabado disponible para definir o activar LOOP.',
        inMeters,
        outMeters,
      };
    }

    if (forActivation && (inMeters === null || outMeters === null)) {
      return {
        ok: false,
        error: 'Definí puntos IN y OUT válidos dentro del material grabado antes de activar LOOP.',
        inMeters,
        outMeters,
      };
    }

    let cleanIn: number | null = inMeters;
    if (cleanIn !== null) {
      if (!Number.isFinite(cleanIn) || cleanIn < -1e-4 || cleanIn > available + 1e-4) {
        return {
          ok: false,
          error: 'El punto IN debe ubicarse dentro de la duración del material grabado.',
          inMeters,
          outMeters,
        };
      }
      cleanIn = Math.max(0, Math.min(available, cleanIn));
    }

    let cleanOut: number | null = outMeters;
    if (cleanOut !== null) {
      if (!Number.isFinite(cleanOut) || cleanOut < -1e-4 || cleanOut > available + 1e-4) {
        return {
          ok: false,
          error: 'El punto OUT debe ubicarse dentro de la duración del material grabado.',
          inMeters,
          outMeters,
        };
      }
      cleanOut = Math.max(0, Math.min(available, cleanOut));
    }

    if (cleanIn !== null && cleanOut !== null) {
      if (cleanIn >= cleanOut - 1e-4) {
        return {
          ok: false,
          error: 'El punto IN debe ser anterior al punto OUT.',
          inMeters: cleanIn,
          outMeters: cleanOut,
        };
      }
      if (cleanOut - cleanIn < 0.002) {
        return {
          ok: false,
          error: 'El intervalo entre IN y OUT es demasiado corto para el bucle.',
          inMeters: cleanIn,
          outMeters: cleanOut,
        };
      }
    }

    return { ok: true, inMeters: cleanIn, outMeters: cleanOut };
  }

  private disarmLoopForRecordingIfActive(): void {
    const loop = this.getNormalizedSessionLoop();
    if (loop.enabled) {
      loop.enabled = false;
      this.transport.setLoopConfig(false, loop.inMeters, loop.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: loop.inMeters,
        outMeters: loop.outMeters,
      });
    }
  }

  public setLoopPoints(
    inMeters: number | null,
    outMeters: number | null
  ): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    if (inMeters === null && outMeters === null) {
      this.session.loop = { enabled: false, inMeters: null, outMeters: null };
      this.loopError = null;
      this.transport.setLoopConfig(false, null, null);
      this.postWorkletMessage({ type: 'loop', enabled: false, inMeters: null, outMeters: null });
      this.notifyAllListeners();
      return { ok: true };
    }

    const check = this.validateLoopBounds(inMeters, outMeters, cur.enabled);
    if (!check.ok) {
      this.loopError = check.error ?? 'Selección de LOOP inválida.';
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    const canStayEnabled =
      cur.enabled &&
      check.inMeters !== null &&
      check.outMeters !== null &&
      check.outMeters > check.inMeters;
    this.session.loop = {
      enabled: canStayEnabled,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    };
    this.loopError = null;
    this.transport.setLoopConfig(canStayEnabled, check.inMeters, check.outMeters);
    this.postWorkletMessage({
      type: 'loop',
      enabled: canStayEnabled,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    });
    this.notifyAllListeners();
    return { ok: true };
  }

  public setLoopInMeters(meters: number | null): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopPoints(meters, cur.outMeters);
  }

  public setLoopOutMeters(meters: number | null): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopPoints(cur.inMeters, meters);
  }

  public setLoopInAtCurrentPosition(): { ok: boolean; error?: string } {
    return this.setLoopInMeters(this.transport.getPositionMeters());
  }

  public setLoopOutAtCurrentPosition(): { ok: boolean; error?: string } {
    return this.setLoopOutMeters(this.transport.getPositionMeters());
  }

  public setLoopEnabled(enabled: boolean): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    if (!enabled) {
      this.session.loop = { ...cur, enabled: false };
      this.loopError = null;
      this.transport.setLoopConfig(false, cur.inMeters, cur.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: cur.inMeters,
        outMeters: cur.outMeters,
      });
      this.notifyAllListeners();
      return { ok: true };
    }

    const st = this.transport.getState();
    if (st === 'RECORD' || st === 'RECORD_READY' || st === 'RECORD_PAUSE') {
      this.loopError = 'LOOP es solo de reproducción y no puede activarse durante grabación.';
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    const check = this.validateLoopBounds(cur.inMeters, cur.outMeters, true);
    if (!check.ok) {
      this.session.loop = { ...cur, enabled: false };
      this.loopError = check.error ?? 'Selección de LOOP inválida.';
      this.transport.setLoopConfig(false, cur.inMeters, cur.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: cur.inMeters,
        outMeters: cur.outMeters,
      });
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    this.session.loop = {
      enabled: true,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    };
    this.loopError = null;
    this.transport.setLoopConfig(true, check.inMeters, check.outMeters);
    this.postWorkletMessage({
      type: 'loop',
      enabled: true,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    });
    this.notifyAllListeners();
    return { ok: true };
  }

  public toggleLoop(): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopEnabled(!cur.enabled);
  }

  public clearLoopError(): void {
    this.loopError = null;
    this.notifyAllListeners();
  }

  public setCassetteFormulation(formulationId: TapeFormulationId): void {
    const safeForm: TapeFormulationId = isValidTapeFormulationId(formulationId)
      ? formulationId
      : 'tdk-sa';
    this.cassette = {
      ...this.cassette,
      formulationId: safeForm,
    };
    const biasOffset = this.getEffectiveCassetteBiasOffset();
    const calDb = this.cassette.recordedCalibrationTrimDb ?? 0;
    const writeProt = this.isPrimaryTapeWriteProtected();
    const wowPct = computeCassetteAdditionalWowFlutterPercent(this.cassette);
    this.transport.setMediumWowFlutterPercent(wowPct);
    this.kernel?.setCassetteProfile(
      safeForm,
      biasOffset,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      calDb,
      writeProt
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: safeForm,
      biasOffset,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
      calibrationTrimDb: calDb,
      writeProtected: writeProt,
      mediumWowFlutterPercent: wowPct,
    });
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public async play(): Promise<void> {
    await this.ensureAudioContext();
    const curState = this.transport.getSnapshot().state;
    if (curState === 'RECORD') {
      // Punch-out seamlessly to playback!
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
      this.transport.punchOutToPlay();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
    } else if (curState === 'RECORD_READY' || curState === 'RECORD_PAUSE') {
      const check = this.recordingEngine.validateStartRecording(
        this.session,
        this.availablePhysicalInputs,
        true
      );
      if (check.allowed && check.routing) {
        if (
          curState === 'RECORD_READY' &&
          this.session.recordingMode === 'four-channel' &&
          this.hardwareConfig.recording.requireFourChannelPreErase
        ) {
          this.recordingEngine.executeFourChannelPreErase(this.session, this.cassette, this.tape);
          this.recomputeTrackSignalActivity();
          for (let tr = 0; tr < 4; tr++) {
            this.postWorkletMessage({
              type: 'eraseTrackRange',
              trackIndex: tr,
              startSample: 0,
              endSample: this.tape.totalSamplesPerTrack,
              residualAttenuation: 0,
            });
          }
        }
        this.activeRecordStartMeters = this.transport.getSnapshot().positionMeters;
        this.activeRecordTracks = [...check.routing.armedTrackIndices];
        this.activeRecordGen = 1;
      }
      this.transport.pressPlay();
      this.postWorkletMessage({ type: 'play' });
    } else {
      this.transport.pressPlay();
      this.postWorkletMessage({ type: 'play' });
    }
    this.session.transport = this.transport.getSnapshot();
    this.notifyAllListeners();
  }

  public pressRecordReady(destructiveEraseConfirmed = false): {
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  } {
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        errorMessage: this.getPrimaryTapeWriteBlockError(),
      };
    }
    const check = this.recordingEngine.validateStartRecording(
      this.session,
      this.availablePhysicalInputs,
      destructiveEraseConfirmed
    );
    if (!check.allowed) {
      return {
        ok: false,
        requiresDestructiveConfirmation: check.requiresDestructiveConfirmation,
        warningMessage: check.warningMessage,
        errorMessage: check.errorMessage,
      };
    }
    this.disarmLoopForRecordingIfActive();
    this.transport.pressRecordReady();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'recordReady' });
    this.notifyAllListeners();
    return { ok: true };
  }

  public async startOrPunchInRecord(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        errorMessage: this.getPrimaryTapeWriteBlockError(),
      };
    }
    try {
      await this.ensureAudioContext();
    } catch (err) {
      const msg =
        this.audioEngineError ??
        (err instanceof Error ? err.message : 'No se pudo inicializar el motor de audio.');
      return {
        ok: false,
        errorMessage: msg,
      };
    }

    if (this.externalSourceMode === 'microphone') {
      const md = this.getMediaDevicesApi();
      const neededDevices = new Set<string>();
      let anyExternalArmed = false;
      for (const ch of this.session.mixer.channels) {
        if (isExternalChannelInput(ch.inputSelect) && ch.recArmed !== false) {
          anyExternalArmed = true;
          const devId = ch.audioInputDeviceId ?? 'default';
          if (devId !== 'test-synth' && !this.deviceStreams.has(devId)) {
            neededDevices.add(devId);
          }
        }
      }
      if (neededDevices.size > 0 && md?.getUserMedia) {
        let lastConnectErr: string | undefined;
        for (const devId of neededDevices) {
          const res = await this.connectAudioInputDevice(devId);
          if (!res.ok && res.error) {
            lastConnectErr = res.error;
            if (!this.micStream && this.deviceStreams.size === 0) break;
          }
        }
        if (lastConnectErr && !this.micStream && this.deviceStreams.size === 0) {
          return {
            ok: false,
            errorMessage: lastConnectErr,
          };
        }
      } else if (
        !(this.hardwareConfig.identity.machineId === 'fostex-x15' && !anyExternalArmed) &&
        !this.micStream &&
        this.deviceStreams.size === 0 &&
        md?.getUserMedia
      ) {
        const res = await this.connectMicrophone();
        if (!res.ok && res.error) {
          return {
            ok: false,
            errorMessage: res.error,
          };
        }
      }
    }

    const check = this.recordingEngine.validateStartRecording(
      this.session,
      this.availablePhysicalInputs,
      destructiveEraseConfirmed
    );

    if (!check.allowed || !check.routing) {
      return {
        ok: false,
        requiresDestructiveConfirmation: check.requiresDestructiveConfirmation,
        warningMessage: check.warningMessage,
        errorMessage: check.errorMessage,
      };
    }

    if (
      this.session.recordingMode === 'four-channel' &&
      this.hardwareConfig.recording.requireFourChannelPreErase
    ) {
      this.recordingEngine.executeFourChannelPreErase(this.session, this.cassette, this.tape);
      this.recomputeTrackSignalActivity();
      for (let tr = 0; tr < 4; tr++) {
        this.postWorkletMessage({
          type: 'eraseTrackRange',
          trackIndex: tr,
          startSample: 0,
          endSample: this.tape.totalSamplesPerTrack,
          residualAttenuation: 0,
        });
      }
    }

    this.disarmLoopForRecordingIfActive();
    this.activeRecordStartMeters = this.transport.getSnapshot().positionMeters;
    this.activeRecordTracks = [...check.routing.armedTrackIndices];
    if (this.hardwareConfig.controls.hasTrackRecStateMachine) {
      const states: [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState] = [
        ...(this.session.trackRecStates ?? ['safe', 'safe', 'safe', 'safe']),
      ] as [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState];
      for (const idx of this.activeRecordTracks) {
        states[idx] = 'record';
      }
      this.session.trackRecStates = states;
      this.kernel?.setFostexTrackRecStates(states);
      this.postWorkletMessage({ type: 'fostexTrackRecStates', states: [...states] });
    }
    this.activeRecordGen = 1;
    this.transport.pressRecord();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'record' });
    this.notifyAllListeners();
    return { ok: true };
  }

  public togglePunchInOut(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    const snap = this.transport.getSnapshot();
    const anyFostexPlayRecord = Boolean(
      this.hardwareConfig.controls.hasTrackRecStateMachine &&
        snap.state === 'PLAY' &&
        this.session.trackRecStates?.some((s) => s === 'record')
    );
    const anyClarionPlayPunch = this.isClarionPlayPunchActive(snap.state);
    const anyYamahaPlayPunch =
      this.hardwareConfig.identity.machineId === 'yamaha-mt44' &&
      (snap.state === 'RECORD' || this.activeYamahaLiveTrackStartMeters.some((m) => m !== null));
    if (snap.state === 'RECORD' || anyFostexPlayRecord || anyClarionPlayPunch || anyYamahaPlayPunch) {
      this.finalizeActiveRecordingRegion(snap.positionMeters);
      if (snap.state === 'RECORD') {
        this.transport.punchOutToPlay();
        this.session.transport = this.transport.getSnapshot();
        this.postWorkletMessage({ type: 'punchOutToPlay' });
      }
      this.notifyAllListeners();
      return Promise.resolve({ ok: true });
    }
    return this.startOrPunchInRecord(destructiveEraseConfirmed);
  }

  private finalizeActiveRecordingRegion(endMeters: number): void {
    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const clarionDolbyMode: Mt44DolbyMode | undefined = isClarion
      ? this.getClarion5500Extension().xd5500.dolbyBEnabled
        ? 'dolby-b'
        : 'off'
      : undefined;
    const x15DolbyMode: Mt44DolbyMode | undefined = isFostexX15
      ? this.getFostexX15Extension().dolbyBEnabled
        ? 'dolby-b'
        : 'off'
      : undefined;
    if (this.activeRecordStartMeters !== null && this.activeRecordTracks.length > 0) {
      const start = this.activeRecordStartMeters;
      if (endMeters > start + 0.002) {
        for (const idx of this.activeRecordTracks) {
          this.recordingEngine.commitRecordedRegion({
            session: this.session,
            cassette: this.cassette,
            trackIndex: idx,
            startMeters: start,
            endMeters,
            generation: this.activeRecordGen,
            recordingLevel: 0,
            dbxEnabled:
              this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
              this.session.mixer.dbxGlobalEnabled,
            nrMode: isYamaha
              ? this.getYamahaTrackDolbyMode(idx)
              : clarionDolbyMode ?? x15DolbyMode,
            operationType:
              !isYamaha && this.session.recordingMode === 'four-channel' ? 'four-ch-rec' : 'punch-in',
          });
        }
      }
      this.activeRecordStartMeters = null;
      this.activeRecordTracks = [];
    }
    if (isYamaha) {
      for (let t = 0; t < 4; t++) {
        const liveStart = this.activeYamahaLiveTrackStartMeters[t];
        if (liveStart !== null) {
          this.activeYamahaLiveTrackStartMeters[t] = null;
          if (endMeters > liveStart + 0.002) {
            this.recordingEngine.commitRecordedRegion({
              session: this.session,
              cassette: this.cassette,
              trackIndex: t as 0 | 1 | 2 | 3,
              startMeters: liveStart,
              endMeters,
              generation: 1,
              recordingLevel: 0,
              dbxEnabled: false,
              nrMode: this.getYamahaTrackDolbyMode(t),
              operationType: 'punch-in',
            });
          }
        }
      }
      this.syncYamahaRecordedRegionsFromSession();
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const clarionExt = this.session.machineExtensions?.['clarion-5500'];
      if (clarionExt?.xd5500?.punchInArmed) {
        const cleared: Clarion5500SystemSessionExtension = {
          ...clarionExt,
          xd5500: {
            ...clarionExt.xd5500,
            punchInArmed: false,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': cleared,
        };
        this.kernel?.applyClarion5500Extension(cleared);
        this.postWorkletMessage({ type: 'clarion5500Extension', extension: cleared });
      }
    }
    if (this.hardwareConfig.controls.hasTrackRecStateMachine && this.session.trackRecStates) {
      let changed = false;
      const states: [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState] = [
        ...this.session.trackRecStates,
      ] as [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState];
      for (let t = 0; t < 4; t++) {
        const liveStart = this.activeFostexLiveTrackStartMeters[t];
        if (liveStart !== null) {
          this.activeFostexLiveTrackStartMeters[t] = null;
          if (endMeters > liveStart + 0.002) {
            this.recordingEngine.commitRecordedRegion({
              session: this.session,
              cassette: this.cassette,
              trackIndex: t as 0 | 1 | 2 | 3,
              startMeters: liveStart,
              endMeters,
              generation: 1,
              recordingLevel: 0,
              dbxEnabled: false,
              operationType: 'punch-in',
            });
          }
        }
        if (states[t] === 'record') {
          states[t] = 'record-ready';
          changed = true;
        }
      }
      if (changed) {
        this.session.trackRecStates = states;
        this.kernel?.setFostexTrackRecStates(states);
        this.postWorkletMessage({ type: 'fostexTrackRecStates', states: [...states] });
      }
    }
    this.recomputeTrackSignalActivity();
  }

  public stop(): void {
    const pos = this.getAudioClockPositionMeters();
    this.commitLatchedAutomationPoints(pos);
    const curAuto = this.getAutomationState();
    if (
      (curAuto.touchReleaseGlides && Object.keys(curAuto.touchReleaseGlides).length > 0) ||
      (curAuto.touchedTargets && Object.keys(curAuto.touchedTargets).length > 0)
    ) {
      this.session.automation = {
        ...curAuto,
        touchedTargets: {},
        touchReleaseGlides: {},
      };
      this.pushAutomationToBackends();
    }
    if (
      this.activeRecordStartMeters !== null ||
      this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
      this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)
    ) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressStop();
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'stop' });
    this.notifyAllListeners();
  }

  public pause(): void {
    const pos = this.getAudioClockPositionMeters();
    this.commitLatchedAutomationPoints(pos);
    const trState = this.transport.getSnapshot().state;
    if (
      (this.activeRecordStartMeters !== null && trState === 'RECORD') ||
      (this.activeFostexLiveTrackStartMeters.some((m) => m !== null) && trState === 'PLAY') ||
      (this.activeYamahaLiveTrackStartMeters.some((m) => m !== null) && trState === 'RECORD')
    ) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressPause();
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'pause' });
    this.notifyAllListeners();
  }

  public rewind(): void {
    if (
      this.activeRecordStartMeters !== null ||
      this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
      this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)
    ) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressRewind();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'rewind' });
    this.notifyAllListeners();
  }

  public fastForward(): void {
    if (
      this.activeRecordStartMeters !== null ||
      this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
      this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)
    ) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressFastForward();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'fastForward' });
    this.notifyAllListeners();
  }

  public zeroReturn(): void {
    if (!this.hardwareConfig.controls.hasZeroReturn) {
      return;
    }
    if (
      this.activeRecordStartMeters !== null ||
      this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
      this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)
    ) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressZeroReturn();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'zeroReturn' });
    this.notifyAllListeners();
  }

  public resetZeroCounter(): void {
    this.transport.resetZeroCounter();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'resetZeroCounter' });
    this.notifyAllListeners();
  }

  public seekToMeters(targetMeters: number): void {
    const curSnap = this.transport.getSnapshot();
    const hasFostexLive = this.activeFostexLiveTrackStartMeters.some((m) => m !== null);
    const hasYamahaLive = this.activeYamahaLiveTrackStartMeters.some((m) => m !== null);
    if (curSnap.state === 'RECORD' || (curSnap.state === 'PLAY' && hasFostexLive)) {
      if (this.activeRecordStartMeters !== null || hasFostexLive || hasYamahaLive) {
        this.finalizeActiveRecordingRegion(curSnap.positionMeters);
      }
      if (curSnap.state === 'RECORD') {
        this.transport.punchOutToPlay();
        this.postWorkletMessage({ type: 'punchOutToPlay' });
      }
    }
    this.transport.seekToMeters(targetMeters);
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.cassette.currentPositionMeters = nextSnap.positionMeters;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryAudioCtxTimeSec =
      (nextSnap.state === 'PLAY' || nextSnap.state === 'RECORD') &&
      this.ctx &&
      Number.isFinite(this.ctx.currentTime)
        ? this.ctx.currentTime
        : null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'restoreTransport', snapshot: nextSnap });
    this.notifyAllListeners();
  }

  /**
   * Executes authentic magnetic bounce (Spec 14.1–14.2) through the complete
   * Playback -> DBX Decoder -> Mixer -> DBX Encoder -> Record Amp/Tape chain.
   */
  public bounceTracks(
    sourceTrackIndices: number[],
    targetTrackIndex: 0 | 1 | 2 | 3
  ): { ok: boolean; error?: string } {
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        error: this.getPrimaryTapeWriteBlockError(),
      };
    }
    this.stop();
    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const activeSpeed = this.getActiveNominalSpeedMetersPerSec();
    const durationSec = Math.max(
      4,
      metersToNominalSeconds(maxEndMeters, activeSpeed)
    );

    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const res = this.recordingEngine.executeMagneticBounce({
      session: this.session,
      cassette: this.cassette,
      tape: this.tape,
      sourceTrackIndices,
      targetTrackIndex,
      durationSeconds: durationSec,
      processBounceAudio: (durationSamples, plan) => {
        // Use isolated offline Transport + Kernel starting at 0 in PLAY mode over source tracks
        const bounceTransport = new TransportEngine(
          this.cassette.totalLengthMeters,
          this.hardwareConfig.transport,
          this.hardwareConfig.cassette.defaultFormatSpec,
          extractTransportControls(this.hardwareConfig.controls)
        );
        if (this.hardwareConfig.controls.hasDualTapeSpeed) {
          bounceTransport.setTapeSpeedIps(this.transport.getTapeSpeedIps());
        }
        const bounceKernel = new Tascam244DspKernel(
          this.session.sampleRate,
          this.tape,
          bounceTransport,
          this.hardwareConfig,
          this.secondaryTape
        );
        bounceKernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
        bounceKernel.setDbxTrackSwitches(
          this.session.mixer.dbxTracks12Enabled ?? true,
          this.session.mixer.dbxTracks34Enabled ?? true,
          Boolean(this.session.mixer.dbxTrack4SyncBypass)
        );
        bounceKernel.setDolbyCServiceBypass(Boolean(this.session.mixer.dolbyCServiceBypass));
        bounceKernel.setMasterFader(this.session.mixer.masterFader, true);
        bounceKernel.setUniversalRoutingConfig(this.ensureUniversalRouting(), true);
        bounceKernel.setAutomationState(this.getAutomationState());

        let targetRecLevelGain = 1.0;
        if (isYamaha) {
          const baseExt = normalizeYamahaMt44SystemSessionExtension(this.getYamahaMt44Extension());
          const rawMm30 =
            (baseExt.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
          const rawPb44 =
            (baseExt.pb44 as Pb44SessionState | undefined) ?? createDefaultPb44SessionState();
          targetRecLevelGain = computeMt44RecLevelGain(
            baseExt.mt44.tracks[targetTrackIndex]?.recLevel ?? 0.75
          );
          const bounceMm30: Mm30SessionState = {
            ...rawMm30,
            // En MM30+PB44, LINE OUT L/R (pre-GEQ y pre-MasterFader) alimenta PB44 BUS L/R -> MT44
            masterFader: 0.75,
            graphicEqEnabled: false,
            channels: rawMm30.channels.map((ch, idx) => ({
              ...ch,
              inputSource: sourceTrackIndices.includes(idx) ? 'tape' : 'off',
            })) as Mm30SessionState['channels'],
          };
          const nextSelectors = [...rawPb44.mixerOutSelectors] as Pb44SessionState['mixerOutSelectors'];
          nextSelectors[targetTrackIndex] = plan.busUsed;
          const bounceExt: YamahaMt44SystemSessionExtension = {
            schemaVersion: 1,
            mt44: {
              ...baseExt.mt44,
              recMuteActive: false,
              tracks: baseExt.mt44.tracks.map((tr) => ({
                ...tr,
                mode: 'play',
              })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
            },
            mm30: bounceMm30 as unknown as Record<string, unknown>,
            pb44: {
              ...rawPb44,
              mixerOutSelectors: nextSelectors,
            } as unknown as Record<string, unknown>,
          };
          bounceKernel.applyYamahaMt44Extension(bounceExt);
        } else if (isClarion) {
          const baseClarion = normalizeClarion5500SystemSessionExtension(
            this.getClarion5500Extension()
          );
          const targetSlider =
            baseClarion.xd5500.channels[targetTrackIndex]?.inputOutputLevel ?? 0.75;
          targetRecLevelGain =
            targetSlider <= 0.002 ? 0 : Math.pow(targetSlider / 0.75, 1.65);
          const bounceClarion: Clarion5500SystemSessionExtension = {
            ...baseClarion,
            xd5500: {
              ...baseClarion.xd5500,
              punchInArmed: false,
              channels: baseClarion.xd5500.channels.map((ch) => ({
                ...ch,
                mode: 'play',
              })) as Clarion5500SystemSessionExtension['xd5500']['channels'],
            },
            xa5500: {
              ...baseClarion.xa5500,
              rhythm: {
                ...baseClarion.xa5500.rhythm,
                running: false,
              },
              channels: baseClarion.xa5500.channels.map((ch, idx) => ({
                ...ch,
                inputSource: sourceTrackIndices.includes(idx) ? 'xd-tape' : 'off',
              })) as Clarion5500SystemSessionExtension['xa5500']['channels'],
            },
            interconnect: {
              ...baseClarion.interconnect,
              xdTracksToXaChannels: true,
              xaMasterOutToXdRecord: false,
            },
          };
          bounceKernel.applyClarion5500Extension(bounceClarion);
        } else if (isFostexX15) {
          const baseX15 = normalizeFostexX15SystemSessionExtension(
            this.getFostexX15Extension()
          );
          const targetIsA = plan.busUsed === 'bus-l';
          const targetChIdx = targetIsA ? 0 : 1;
          const curFaderA = baseX15.channels[0].fader;
          const curFaderB = baseX15.channels[1].fader;
          const bounceX15: FostexX15SystemSessionExtension = {
            ...baseX15,
            channels: [
              {
                ...baseX15.channels[0],
                inputSelect: 'remix',
                recAssign: 'safe',
                fader: targetChIdx === 0 ? (curFaderA > 0.05 ? curFaderA : 0.7) : 0,
              },
              {
                ...baseX15.channels[1],
                inputSelect: 'remix',
                recAssign: 'safe',
                fader: targetChIdx === 1 ? (curFaderB > 0.05 ? curFaderB : 0.7) : 0,
              },
            ],
            monmix: baseX15.monmix.map((m, idx) => {
              if (idx === targetTrackIndex || !sourceTrackIndices.includes(idx)) {
                return { ...m, gain: 0 };
              }
              return {
                ...m,
                gain: m.gain > 0.05 ? m.gain : 0.7,
                pan: targetIsA ? -1 : 1,
              };
            }) as FostexX15SystemSessionExtension['monmix'],
          };
          bounceKernel.applyFostexX15Extension(bounceX15);
        }

        bounceKernel.setCassetteProfile(
          this.cassette.formulationId,
          this.getEffectiveCassetteBiasOffset(),
          this.cassette.magneticState.coercivityRetention,
          this.cassette.defects,
          this.cassette.recordedCalibrationTrimDb ?? 0,
          this.isPrimaryTapeWriteProtected()
        );
        if (!isYamaha && !isClarion && !isFostexX15) {
          for (let i = 0; i < this.session.mixer.channels.length; i++) {
            const isSource = i < 4 && sourceTrackIndices.includes(i);
            bounceKernel.setChannelState(
              i,
              {
                ...this.session.mixer.channels[i],
                inputSelect: isSource ? 'tape' : 'off',
                monitorEnabled: false,
                monitorLevel: 0,
                busLAssign: 'off',
                busRAssign: 'off',
                busAssignGroup: isSource ? '1-2' : 'off',
                directOutToRecordIn: false,
                pgmAssign: [false, false, false, false],
              },
              true
            );
          }
        }

        bounceTransport.pressPlay();

        const rendered = renderKernelOffline({
          kernel: bounceKernel,
          totalSamples: durationSamples,
          blockSize: 256,
          useLineOut: true,
        });

        // Pass target bus through active NR Encoder (DBX / Dolby B / Dolby C) + Magnetic stage
        const encoder = this.createActiveRecordNrEncoder(targetTrackIndex);
        const mtTape = isYamaha
          ? new Mt44MagneticTapeChannel(this.session.sampleRate, targetTrackIndex)
          : null;
        if (mtTape) {
          mtTape.configureCassetteProfile(
            this.cassette.formulationId,
            0.5,
            this.cassette.magneticState.coercivityRetention
          );
        }
        const tapeStage = isYamaha
          ? null
          : new MagneticTapeStage(
              this.session.sampleRate,
              this.hardwareConfig.tapeStage,
              targetTrackIndex
            );
        tapeStage?.configure(
          this.cassette.formulationId,
          0.5,
          this.cassette.magneticState.coercivityRetention,
          isClarion || isFostexX15 ? 70 : undefined
        );
        if (isFostexX15) {
          tapeStage?.setTapeSpeedRatio(0.5);
        }
        const mono = new Float32Array(durationSamples);
        for (let i = 0; i < durationSamples; i++) {
          const sumInternal =
            isYamaha || isClarion || isFostexX15
              ? ((plan.busUsed === 'bus-r' ? rendered.right[i] : rendered.left[i]) / 2.5) *
                targetRecLevelGain
              : ((rendered.left[i] + rendered.right[i]) * 0.5) / 2.5;
          const enc = encoder ? encoder.processSample(sumInternal) : sumInternal;
          mono[i] = mtTape
            ? mtTape.processRecordSample(enc, false)
            : tapeStage!.processRecordSample(enc);
        }
        return mono;
      },
    });

    if (res.ok) {
      if (isYamaha) {
        this.syncYamahaRecordedRegionsFromSession();
      }
      this.syncSessionToKernel(true, 'tracks', [targetTrackIndex]);
      this.recomputeTrackSignalActivity();
      this.onUpdate?.();
    }
    return { ok: res.ok, error: res.error };
  }

  /**
   * Renders stereo master mixdown offline via the exact same DSP kernel
   * and returns both downloadable 24-bit PCM 48kHz WAV Blob and ExternalStereoSupport metadata (Spec 14.3).
   */
  private estimateActiveEffectTailSeconds(): number {
    let maxTailSec = 0;
    const routing = this.ensureUniversalRouting();
    const timeFxTypes = new Set([
      'bbd-delay',
      'digital-pingpong-delay',
      'reverse-delay',
      'spring-reverb',
      'studio-plate-reverb',
      'reverse-reverb',
      'boss-rv3',
      'ehx-holy-grail',
      'alesis-midiverb-ii',
      'digitech-whammy-ips',
    ]);
    for (const slot of routing.processorSlots) {
      if (slot.bypassed || !timeFxTypes.has(slot.processorType)) continue;
      if (
        slot.processorType === 'spring-reverb' ||
        slot.processorType === 'studio-plate-reverb' ||
        slot.processorType === 'reverse-reverb' ||
        slot.processorType === 'ehx-holy-grail' ||
        slot.processorType === 'alesis-midiverb-ii' ||
        slot.processorType === 'boss-rv3'
      ) {
        const decay = Number(slot.params?.decay ?? slot.params?.reverb ?? slot.params?.decaySeconds ?? 0.55);
        maxTailSec = Math.max(maxTailSec, Math.min(5.0, 1.2 + decay * 2.8));
      } else {
        const delayMs = Number(
          slot.params?.delayMs ?? slot.params?.timeMs ?? Number(slot.params?.delayTime ?? 0.45) * 1200
        );
        const fb = Number(slot.params?.feedback ?? 0.4);
        const repeatsTail = (Math.max(80, delayMs) / 1000) * (1 + Math.min(0.9, Math.max(0, fb)) * 5.0);
        maxTailSec = Math.max(maxTailSec, Math.min(5.0, repeatsTail));
      }
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const clarion = this.getClarion5500Extension();
      if (clarion.xa5500.echo.mode !== 'off' && clarion.xa5500.echo.level > 0.01) {
        const delaySec = Math.max(0.05, clarion.xa5500.echo.delayMs / 1000);
        const rep = Math.max(0, Math.min(0.95, clarion.xa5500.echo.repeat));
        maxTailSec = Math.max(maxTailSec, Math.min(4.5, delaySec * (2 + rep * 6)));
      }
    } else if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const yamaha = this.getYamahaMt44Extension();
      const mm30 = yamaha.mm30 as unknown as Mm30SessionState | undefined;
      if (mm30?.echo?.enabled && mm30.echo.level > 0.01) {
        maxTailSec = Math.max(maxTailSec, 2.5);
      }
    }
    if (this.auxReturnGainState > 0.02 && this.auxLoopbackState) {
      maxTailSec = Math.max(maxTailSec, 1.5);
    }
    return maxTailSec;
  }

  public analyzeOfflineMixdownReadiness(): OfflineMixdownReadiness {
    const compat = this.getCassetteCompatibilityAnalysis();
    const blockedReason =
      !compat.canMountNormally && !this.experimentalLabConfig.enabled
        ? compat.blockedReason ??
          'No es posible realizar mixdown offline de un soporte físicamente incompatible.'
        : undefined;

    const externalLiveWarnings: string[] = [];
    const machineId = this.hardwareConfig.identity.machineId;
    if (machineId === 'fostex-x15') {
      const x15 = this.getFostexX15Extension();
      x15.channels.forEach((ch, idx) => {
        if (ch.inputSelect !== 'remix' && ch.fader > 0.005) {
          externalLiveWarnings.push(
            `Canal ${idx === 0 ? 'A' : 'B'} (Fostex X-15) está en entrada externa "${ch.inputSelect.toUpperCase()}": el render offline no procesa entradas en vivo no grabadas en cinta.`
          );
        }
      });
    } else if (machineId === 'yamaha-mt44') {
      const ym = this.getYamahaMt44Extension();
      const mm30 = ym.mm30 as unknown as Mm30SessionState | undefined;
      mm30?.channels.forEach((ch, idx) => {
        if (ch.inputSource === 'mic-line' && !ch.mute && ch.fader > 0.005) {
          externalLiveWarnings.push(
            `MM30 Canal ${idx + 1} tiene entrada externa (${ch.inputSource.toUpperCase()}) activa sin grabar en cinta.`
          );
        }
      });
      if ((mm30?.auxInLevel ?? 0) > 0.01) {
        externalLiveWarnings.push(
          'MM30 AUX IN tiene nivel activo: las señales externas en vivo requieren grabarse en cinta o usar Mixdown en Tiempo Real.'
        );
      }
    } else if (machineId === 'clarion-5500') {
      const cl = this.getClarion5500Extension();
      cl.xa5500.channels.forEach((ch, idx) => {
        if (
          (ch.inputSource === 'mic-line' || ch.inputSource === 'guitar-hi-z' || ch.inputSource === 'aux') &&
          !ch.mute &&
          ch.fader > 0.005
        ) {
          externalLiveWarnings.push(
            `XA-5500 Canal ${idx + 1} tiene entrada externa (${ch.inputSource.toUpperCase()}) activa sin grabar en cinta.`
          );
        }
      });
    } else {
      this.session.mixer.channels.forEach((ch, idx) => {
        const activeRouting =
          ch.fader > 0.005 ||
          ch.auxGain > 0.005 ||
          (ch.aux2Gain ?? 0) > 0.005 ||
          Boolean(ch.monitorEnabled);
        if (!ch.mute && isExternalChannelInput(ch.inputSelect) && activeRouting) {
          externalLiveWarnings.push(
            `Canal ${idx + 1} está en entrada externa (${ch.inputSelect.toUpperCase()}): grabá su señal en una pista o usá Mixdown en Tiempo Real para incluirla.`
          );
        }
      });
      if (
        this.hardwareConfig.controls.hasDualAuxIn &&
        ((this.session.mixer.auxIn1Level ?? 0) > 0.01 || (this.session.mixer.auxIn2Level ?? 0) > 0.01) &&
        !this.auxLoopbackState
      ) {
        externalLiveWarnings.push(
          'Entradas AUX IN 1/2 activas sin retorno interno: si usás procesadores externos en vivo, capturá en tiempo real o grabá el retorno en cinta.'
        );
      }
    }

    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const hasRecordedTracks = maxEndMeters > 0;
    if (!hasRecordedTracks) {
      externalLiveWarnings.push('No hay pasajes grabados en las pistas del casete actual.');
    }

    return {
      ready: !blockedReason,
      blockedReason,
      externalLiveWarnings,
      activeTailSecondsEstimate: this.estimateActiveEffectTailSeconds(),
      hasRecordedTracks,
    };
  }

  public applyMixdownVersionSnapshot(version: MixdownVersionRecord): { ok: boolean; error?: string } {
    this.stop();
    if (version.machineId && version.machineId !== this.hardwareConfig.identity.machineId) {
      const switched = this.selectMachine(version.machineId);
      if (!switched.ok) {
        return {
          ok: false,
          error: switched.reason ?? `No se pudo cambiar al modelo ${version.machineId}.`,
        };
      }
    }
    this.session.mixer = JSON.parse(JSON.stringify(version.mixerSnapshot));
    if (version.routingSnapshot) {
      this.session.universalRouting = cloneUniversalRoutingConfig(version.routingSnapshot);
    }
    if (version.automationSnapshot) {
      this.session.automation = sanitizeCaseAutomationState(
        version.automationSnapshot,
        this.getAutomationContext()
      );
    }
    if (version.machineExtensionsSnapshot) {
      this.session.machineExtensions = JSON.parse(
        JSON.stringify(version.machineExtensionsSnapshot)
      );
    }
    this.auxReturnGainState = Math.max(0, Math.min(1, version.auxReturnGain));
    this.auxLoopbackState = Boolean(version.auxLoopback);
    this.session.auxReturnGain = this.auxReturnGainState;
    this.session.auxLoopback = this.auxLoopbackState;

    this.ensureUniversalRouting();
    this.syncSessionToKernel(true, 'none');
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  /**
   * Renders stereo master mixdown offline via the exact same DSP kernel
   * and returns both downloadable 24-bit PCM 48kHz WAV Blob, ExternalStereoSupport metadata,
   * full MixdownVersionRecord, audio metrics, and preserved reverb/delay tails (Spec 14.3 & Parte IV).
   */
  public renderStereoMixdown(
    deviceUsed = 'Grabador Estéreo Externo (CrO₂)',
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      includeEffectTails?: boolean;
      exportConfig?: MixdownExportConfig;
    }
  ): {
    wavBlob: Blob;
    externalSupport: ExternalStereoSupport;
    versionRecord: MixdownVersionRecord;
    metrics: MixdownAudioMetrics;
    warnings: string[];
    tailSecondsAdded: number;
  } {
    const startedAtIso = new Date().toISOString();
    const readiness = this.analyzeOfflineMixdownReadiness();
    if (!readiness.ready) {
      throw new Error(
        readiness.blockedReason ??
          'No es posible realizar mixdown offline de un soporte físicamente incompatible.'
      );
    }
    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const snap = this.transport.getSnapshot();
    const effectivePitch =
      !this.hardwareConfig.controls.hasPitchEnableSwitch || snap.pitchEnabled !== false
        ? snap.pitchFraction
        : 0;
    const rate = Math.max(0.25, 1 + effectivePitch);
    const activeSpeed = this.getActiveNominalSpeedMetersPerSec();
    const durationSec = Math.max(
      2,
      metersToNominalSeconds(maxEndMeters, activeSpeed) / rate
    );
    const programSamples = Math.ceil(durationSec * this.session.sampleRate);

    const offTransport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    offTransport.setPitch(snap.pitchFraction);
    if (this.hardwareConfig.controls.hasPitchEnableSwitch && snap.pitchEnabled !== undefined) {
      offTransport.setPitchEnabled(snap.pitchEnabled);
    }
    if (this.hardwareConfig.controls.hasDualTapeSpeed) {
      offTransport.setTapeSpeedIps(this.transport.getTapeSpeedIps());
    }
    const offKernel = new Tascam244DspKernel(
      this.session.sampleRate,
      this.tape,
      offTransport,
      this.hardwareConfig,
      this.secondaryTape
    );
    offKernel.setMonitoringMode('remix');
    offKernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
    offKernel.setDbxTrackSwitches(
      this.session.mixer.dbxTracks12Enabled ?? true,
      this.session.mixer.dbxTracks34Enabled ?? true,
      Boolean(this.session.mixer.dbxTrack4SyncBypass)
    );
    offKernel.setDolbyCServiceBypass(Boolean(this.session.mixer.dolbyCServiceBypass));
    offKernel.setFostexAuxInLevels(
      this.session.mixer.auxIn1Level ?? 1,
      this.session.mixer.auxIn2Level ?? 1,
      true
    );
    offKernel.setMasterFader(this.session.mixer.masterFader, true);
    offKernel.setAuxReturnGain(this.auxReturnGainState, true);
    offKernel.aux.setLoopbackEnabled(this.auxLoopbackState);
    offKernel.aux2.setLoopbackEnabled(this.auxLoopbackState);
    offKernel.setUniversalRoutingConfig(this.ensureUniversalRouting(), true);
    offKernel.configureHeadCoupling(this.getHeadCouplingPayload());
    offKernel.setAutomationState(this.getAutomationState());
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const mixExt = normalizeYamahaMt44SystemSessionExtension(this.getYamahaMt44Extension());
      // En mixdown offline desde cinta, todas las pistas del MT44 deben reproducirse en modo PLAY
      const offExt: YamahaMt44SystemSessionExtension = {
        ...mixExt,
        mt44: {
          ...mixExt.mt44,
          recMuteActive: false,
          tracks: mixExt.mt44.tracks.map((tr) => ({
            ...tr,
            mode: 'play',
          })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
      };
      offKernel.applyYamahaMt44Extension(offExt);
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const mixClarion = normalizeClarion5500SystemSessionExtension(
        this.getClarion5500Extension()
      );
      // En mixdown offline desde cinta, todas las pistas del XD-5500 deben reproducirse sin punch-in ni monitorización de entrada
      const offClarion: Clarion5500SystemSessionExtension = {
        ...mixClarion,
        xd5500: {
          ...mixClarion.xd5500,
          punchInArmed: false,
          channels: mixClarion.xd5500.channels.map((ch) => ({
            ...ch,
            mode: ch.mode === 'rec' ? 'play' : ch.mode,
          })) as Clarion5500SystemSessionExtension['xd5500']['channels'],
        },
        interconnect: {
          ...mixClarion.interconnect,
          xaMasterOutToXdRecord: false,
        },
      };
      offKernel.applyClarion5500Extension(offClarion);
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const mixX15 = normalizeFostexX15SystemSessionExtension(this.getFostexX15Extension());
      // En mixdown offline desde cinta, ninguna pista del X-15 debe quedar armada en grabación (evitar silenciamiento 2-head)
      const offX15: FostexX15SystemSessionExtension = {
        ...mixX15,
        channels: [
          { ...mixX15.channels[0], recAssign: 'safe' },
          { ...mixX15.channels[1], recAssign: 'safe' },
        ],
      };
      offKernel.applyFostexX15Extension(offX15, true);
    }
    offKernel.setCassetteProfile(
      this.cassette.formulationId,
      this.getEffectiveCassetteBiasOffset(),
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      this.cassette.recordedCalibrationTrimDb ?? 0,
      this.isPrimaryTapeWriteProtected()
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck && this.secondaryCassette) {
      offKernel.setSecondaryCassetteProfile(
        this.secondaryCassette.magneticState.coercivityRetention,
        this.secondaryCassette.defects,
        this.isSecondaryTapeWriteProtected(),
        this.secondaryCassette.recordedCalibrationTrimDb ?? 0
      );
    }
    for (let i = 0; i < this.session.mixer.channels.length; i++) {
      offKernel.setChannelState(
        i,
        {
          ...this.session.mixer.channels[i],
          monitorEnabled: false,
          monitorLevel: 0,
        },
        true
      );
    }

    offTransport.pressPlay();

    // Render with exact 128-sample AudioWorklet quantum for block-level parity
    const renderedProgram = renderKernelOffline({
      kernel: offKernel,
      totalSamples: programSamples,
      blockSize: 128,
      useLineOut: true,
    });

    let finalLeft = renderedProgram.left;
    let finalRight = renderedProgram.right;
    let tailSamplesAdded = 0;

    const estimatedTailSec =
      options?.includeEffectTails === false ? 0 : readiness.activeTailSecondsEstimate;
    if (estimatedTailSec > 0) {
      // Mute tape read cleanly so reverb/delay/echo tails ring out without tape hiss
      offKernel.setOfflineTapeReadMuted(true);
      if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
        const mixExt = normalizeYamahaMt44SystemSessionExtension(this.getYamahaMt44Extension());
        const mm30State = mixExt.mm30 as unknown as Mm30SessionState | undefined;
        offKernel.applyYamahaMt44Extension({
          ...mixExt,
          mt44: {
            ...mixExt.mt44,
            recMuteActive: false,
            tracks: mixExt.mt44.tracks.map((tr) => ({
              ...tr,
              mode: 'play',
            })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
          },
          mm30: mm30State
            ? ({
                ...mm30State,
                channels: mm30State.channels.map((ch) => ({
                  ...ch,
                  inputSource: 'off' as const,
                })),
              } as unknown as Record<string, unknown>)
            : mixExt.mm30,
        });
      } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
        const mixClarion = normalizeClarion5500SystemSessionExtension(
          this.getClarion5500Extension()
        );
        offKernel.applyClarion5500Extension({
          ...mixClarion,
          xd5500: {
            ...mixClarion.xd5500,
            punchInArmed: false,
            channels: mixClarion.xd5500.channels.map((ch) => ({
              ...ch,
              mode: ch.mode === 'rec' ? 'play' : ch.mode,
            })) as Clarion5500SystemSessionExtension['xd5500']['channels'],
          },
          xa5500: {
            ...mixClarion.xa5500,
            channels: mixClarion.xa5500.channels.map((ch) => ({
              ...ch,
              inputSource: 'off' as const,
            })) as unknown as Clarion5500SystemSessionExtension['xa5500']['channels'],
          },
          interconnect: {
            ...mixClarion.interconnect,
            xaMasterOutToXdRecord: false,
          },
        });
      }

      const maxTailSamples = Math.ceil(estimatedTailSec * this.session.sampleRate);
      const tailRes = renderKernelOffline({
        kernel: offKernel,
        totalSamples: maxTailSamples,
        blockSize: 128,
        useLineOut: true,
      });

      // Find last sample above -78 dBFS (~0.000125 linear) so we preserve full decay without dead silence
      const silenceThresh = 0.000125;
      let lastAudibleIdx = -1;
      for (let i = maxTailSamples - 1; i >= 0; i--) {
        if (Math.abs(tailRes.left[i]) > silenceThresh || Math.abs(tailRes.right[i]) > silenceThresh) {
          lastAudibleIdx = i;
          break;
        }
      }
      if (lastAudibleIdx >= 0) {
        tailSamplesAdded = Math.min(maxTailSamples, lastAudibleIdx + 1);
        const mergedL = new Float32Array(programSamples + tailSamplesAdded);
        const mergedR = new Float32Array(programSamples + tailSamplesAdded);
        mergedL.set(renderedProgram.left, 0);
        mergedR.set(renderedProgram.right, 0);
        mergedL.set(tailRes.left.subarray(0, tailSamplesAdded), programSamples);
        mergedR.set(tailRes.right.subarray(0, tailSamplesAdded), programSamples);
        finalLeft = mergedL;
        finalRight = mergedR;
      }
    }

    const totalSamples = finalLeft.length;
    const offlineOutCfg = offKernel.routingEngine.getOutputGain('output-offline-render');
    const offlineGain = offlineOutCfg.enabled ? offlineOutCfg.gain : 0;
    if (Math.abs(offlineGain - 1) > 1e-4) {
      for (let i = 0; i < totalSamples; i++) {
        finalLeft[i] *= offlineGain;
        finalRight[i] *= offlineGain;
      }
    }

    const sampleRate = this.session.sampleRate || PROJECT_SAMPLE_RATE;
    const wavArrayBuffer = encodePcmWav(
      [finalLeft, finalRight],
      sampleRate,
      PROJECT_PCM_BIT_DEPTH
    );
    const wavBlob = new Blob([wavArrayBuffer], { type: 'audio/wav' });
    const metrics = measureStereoAudioMetrics(finalLeft, finalRight, sampleRate);
    const endedAtIso = new Date().toISOString();
    const tailSecondsAdded = tailSamplesAdded / sampleRate;
    const warnings = [...readiness.externalLiveWarnings];
    if (metrics.hasClipping) {
      warnings.push(`Se detectaron ${metrics.clippedSamples} muestras con clipping en la mezcla offline.`);
    }

    const versionNumber = options?.versionNumber ?? 1;
    const mixName =
      options?.mixName?.trim() || `${this.cassette.shellState.label} — Mix Estéreo v${versionNumber}`;

    const externalSupport = createExternalStereoSupport({
      id: `ext-${Date.now()}`,
      title: mixName,
      deviceUsed,
      sourceMachineId: this.session.machineId,
      sourceCassetteId: this.cassette.id,
      sampleRate,
      left: finalLeft,
      right: finalRight,
    });

    const versionRecord: MixdownVersionRecord = {
      id: `mix-off-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      versionNumber,
      name: mixName,
      notes: options?.notes?.trim() ?? '',
      createdAtIso: endedAtIso,
      startedAtIso,
      endedAtIso,
      startMeters: 0,
      endMeters: maxEndMeters,
      captureMode: 'offline',
      machineId: this.session.machineId,
      sessionId: this.session.id,
      cassetteId: this.cassette.id,
      cassetteLabel: this.cassette.shellState.label,
      deviceUsed,
      sampleRate,
      bitDepth: 24,
      durationSeconds: totalSamples / sampleRate,
      leftChannel: finalLeft,
      rightChannel: finalRight,
      metrics,
      warnings,
      mixerSnapshot: JSON.parse(JSON.stringify(this.session.mixer)),
      routingSnapshot: cloneUniversalRoutingConfig(this.ensureUniversalRouting()),
      automationSnapshot: sanitizeCaseAutomationState(
        this.getAutomationState(),
        this.getAutomationContext()
      ),
      machineExtensionsSnapshot: this.session.machineExtensions
        ? JSON.parse(JSON.stringify(this.session.machineExtensions))
        : undefined,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      tailSecondsAdded,
      externalLiveInputWarnings: readiness.externalLiveWarnings,
      ...(options?.exportConfig ? { exportConfig: JSON.parse(JSON.stringify(options.exportConfig)) } : {}),
      exports: [],
    };

    this.session.history.push({
      id: `op-mix-${Date.now()}`,
      timestampIso: endedAtIso,
      type: 'export-mixdown',
      detail: `Mixdown estéreo offline renderizado (${deviceUsed}, ${(totalSamples / sampleRate).toFixed(2)}s, pico ${metrics.peakDbfs.toFixed(1)} dBFS, 48kHz 24-bit PCM).`,
    });
    this.onUpdate?.();

    return {
      wavBlob,
      externalSupport,
      versionRecord,
      metrics,
      warnings,
      tailSecondsAdded,
    };
  }

  public importExternalMixdownToTrackPair(
    support: ExternalStereoSupport,
    targetPair: StereoTrackPair
  ): { tracksWritten: [number, number] } {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    this.stop();
    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const res = this.recordingEngine.rerecordExternalMixdownToTrackPair({
      session: this.session,
      cassette: this.cassette,
      tape: this.tape,
      external: support,
      targetPair,
      processChannelThroughRecordChain: (monoAudio, trackIdx) => {
        const resampled =
          support.sampleRate !== this.session.sampleRate
            ? resampleFloat32Sinc(monoAudio, support.sampleRate, this.session.sampleRate)
            : monoAudio;
        const encoder = this.createActiveRecordNrEncoder(trackIdx);
        const effBias = this.getEffectiveCassetteBiasOffset();
        const calTrimDb = this.cassette.recordedCalibrationTrimDb ?? 0;
        const mtTape = isYamaha
          ? new Mt44MagneticTapeChannel(this.session.sampleRate, trackIdx)
          : null;
        if (mtTape) {
          mtTape.configureCassetteProfile(
            this.cassette.formulationId,
            effBias,
            this.cassette.magneticState.coercivityRetention,
            calTrimDb
          );
        }
        const tapeStage = isYamaha
          ? null
          : new MagneticTapeStage(
              this.session.sampleRate,
              this.hardwareConfig.tapeStage,
              trackIdx
            );
        tapeStage?.configure(
          this.cassette.formulationId,
          effBias,
          this.cassette.magneticState.coercivityRetention,
          isClarion || isFostexX15 ? 70 : undefined,
          calTrimDb
        );
        if (isFostexX15) {
          tapeStage?.setTapeSpeedRatio(0.5);
        }
        const out = new Float32Array(resampled.length);
        for (let i = 0; i < resampled.length; i++) {
          const internal = resampled[i] / 2.5;
          const enc = encoder ? encoder.processSample(internal) : internal;
          out[i] = mtTape
            ? mtTape.processRecordSample(enc, false)
            : tapeStage!.processRecordSample(enc);
        }
        return out;
      },
    });
    if (isYamaha) {
      this.syncYamahaRecordedRegionsFromSession();
    }
    this.syncSessionToKernel(true, 'tracks', res.tracksWritten);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return res;
  }

  public hasChannelRecordedAudio(trackIndex: 0 | 1 | 2 | 3): boolean {
    const recordings = this.session.tracks[trackIndex]?.recordings;
    return (recordings ? recordings.length > 0 : false) || this.tape.getAllocatedChunkCount(trackIndex) > 0;
  }

  /**
   * Decodes a user-selected WAV, MP3, or FLAC file into independent Float32Array channels
   * WITHOUT modifying any tape track, channel, or session state.
   */
  public async decodeAudioFileForChannelImport(file: File): Promise<DecodedAudioFile> {
    const arr = await file.arrayBuffer();
    let nativeDecoder: AudioBufferDecodeCapable | null = this.ctx;
    if (!nativeDecoder && typeof window !== 'undefined') {
      const hasAudioCtx =
        typeof window.AudioContext === 'function' ||
        typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext === 'function';
      if (hasAudioCtx) {
        try {
          nativeDecoder = await this.ensureAudioContext();
        } catch {
          nativeDecoder = null;
        }
      }
    }
    return decodeAudioFileBuffer({
      arrayBuffer: arr,
      fileName: file.name,
      mimeType: file.type,
      nativeDecoder,
    });
  }

  /**
   * Imports raw float32 audio onto a track while:
   * 1) converting sample rate without altering pitch/speed (sinc SRC to 48,000 Hz),
   * 2) storing an untouched immutable canonical 48 kHz float32 source asset (24-bit PCM standard),
   * 3) printing destructively onto tape through active NR + MagneticTapeStage.
   */
  public importFloat32ToTrack(
    trackIndex: 0 | 1 | 2 | 3,
    monoInput: Float32Array,
    sourceSampleRate: number,
    label = `Pista ${trackIndex + 1} Importada`,
    options?: {
      replaceFullTrack?: boolean;
      setInputSelectTape?: boolean;
      deferSync?: boolean;
    }
  ): ImmutableSourceAsset {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    this.stop();
    const canonicalMono = resampleFloat32Sinc(monoInput, sourceSampleRate, this.session.sampleRate);
    const maxSamples = Math.min(this.tape.totalSamplesPerTrack, canonicalMono.length);
    const clippedMono = canonicalMono.subarray(0, maxSamples);

    const assetId = `src-${Date.now()}-${trackIndex + 1}-${Math.random().toString(36).slice(2, 6)}`;
    const asset: ImmutableSourceAsset = {
      id: assetId,
      label,
      originalSampleRate: sourceSampleRate,
      projectSampleRate: this.session.sampleRate,
      bitDepth: PROJECT_PCM_BIT_DEPTH,
      channels: 1,
      lengthSamples: clippedMono.length,
      createdAtIso: new Date().toISOString(),
      channelData: [new Float32Array(clippedMono)],
    };
    this.immutableSources.set(assetId, asset);
    if (!this.session.sourceAssets) {
      this.session.sourceAssets = {};
    }
    this.session.sourceAssets[assetId] = {
      id: asset.id,
      label: asset.label,
      originalSampleRate: asset.originalSampleRate,
      projectSampleRate: asset.projectSampleRate,
      bitDepth: asset.bitDepth,
      channels: asset.channels,
      lengthSamples: asset.lengthSamples,
      createdAtIso: asset.createdAtIso,
    };

    if (options?.replaceFullTrack) {
      this.tape.eraseRange(trackIndex, 0, this.tape.totalSamplesPerTrack, 0);
      this.session.tracks[trackIndex].recordings = [];
    } else {
      this.tape.eraseRange(trackIndex, 0, clippedMono.length, 0);
    }

    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const clarionDolbyMode: Mt44DolbyMode | undefined = isClarion
      ? this.getClarion5500Extension().xd5500.dolbyBEnabled
        ? 'dolby-b'
        : 'off'
      : undefined;
    const x15DolbyMode: Mt44DolbyMode | undefined = isFostexX15
      ? this.getFostexX15Extension().dolbyBEnabled
        ? 'dolby-b'
        : 'off'
      : undefined;
    const useDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled;
    const encoder = this.createActiveRecordNrEncoder(trackIndex);
    const effBias = this.getEffectiveCassetteBiasOffset();
    const calTrimDb = this.cassette.recordedCalibrationTrimDb ?? 0;
    const mtTape = isYamaha
      ? new Mt44MagneticTapeChannel(this.session.sampleRate, trackIndex)
      : null;
    if (mtTape) {
      mtTape.configureCassetteProfile(
        this.cassette.formulationId,
        effBias,
        this.cassette.magneticState.coercivityRetention,
        calTrimDb
      );
    }
    const tapeStage = isYamaha
      ? null
      : new MagneticTapeStage(
          this.session.sampleRate,
          this.hardwareConfig.tapeStage,
          trackIndex
        );
    tapeStage?.configure(
      this.cassette.formulationId,
      effBias,
      this.cassette.magneticState.coercivityRetention,
      isClarion || isFostexX15 ? 70 : undefined,
      calTrimDb
    );
    if (isFostexX15) {
      tapeStage?.setTapeSpeedRatio(0.5);
    }

    const printBuf = new Float32Array(clippedMono.length);
    for (let i = 0; i < clippedMono.length; i++) {
      const internal = clippedMono[i] * NOMINAL_0VU_INTERNAL;
      const enc = encoder ? encoder.processSample(internal) : internal;
      printBuf[i] = mtTape
        ? mtTape.processRecordSample(enc, false)
        : tapeStage!.processRecordSample(enc);
    }
    this.tape.writeBlock(trackIndex, 0, printBuf, clippedMono.length);

    this.recordingEngine.commitRecordedRegion({
      session: this.session,
      cassette: this.cassette,
      trackIndex,
      startMeters: 0,
      endMeters: nominalSecondsToMeters(
        clippedMono.length / this.session.sampleRate,
        this.getActiveNominalSpeedMetersPerSec()
      ),
      generation: 1,
      recordingLevel: 0,
      dbxEnabled: useDbx,
      nrMode: isYamaha
        ? this.getYamahaTrackDolbyMode(trackIndex)
        : clarionDolbyMode ?? x15DolbyMode,
      operationType: 'record',
    });

    if (options?.setInputSelectTape) {
      if (this.session.mixer.channels[trackIndex]) {
        this.session.mixer.channels[trackIndex].inputSelect = 'tape';
      }
      if (isYamaha) {
        const ext = this.getYamahaMt44Extension();
        const rawMm30 =
          (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
        rawMm30.channels[trackIndex] = {
          ...rawMm30.channels[trackIndex],
          inputSource: 'tape',
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': {
            ...ext,
            mm30: rawMm30 as unknown as Record<string, unknown>,
          },
        };
      } else if (isClarion) {
        const ext = this.getClarion5500Extension();
        const nextXdChannels = ext.xd5500.channels.map((ch, idx) =>
          idx === trackIndex ? { ...ch, mode: 'play' as const } : ch
        ) as Clarion5500SystemSessionExtension['xd5500']['channels'];
        const nextXaChannels = ext.xa5500.channels.map((ch, idx) =>
          idx === trackIndex ? { ...ch, inputSource: 'xd-tape' as const } : ch
        ) as Clarion5500SystemSessionExtension['xa5500']['channels'];
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': {
            ...ext,
            xd5500: { ...ext.xd5500, channels: nextXdChannels },
            xa5500: { ...ext.xa5500, channels: nextXaChannels },
          },
        };
      }
    }
    if (isYamaha) {
      this.syncYamahaRecordedRegionsFromSession();
    }

    if (!options?.deferSync) {
      this.syncSessionToKernel(true, 'tracks', [trackIndex]);
      this.recomputeTrackSignalActivity();
      this.onUpdate?.();
    }
    return asset;
  }

  public importDecodedMonoToChannel(
    channelIndex: 0 | 1 | 2 | 3,
    decoded: DecodedAudioFile
  ): ImmutableSourceAsset {
    if (decoded.channelData.length < 1) {
      throw new Error('El archivo de audio no contiene canales válidos.');
    }
    return this.importFloat32ToTrack(
      channelIndex,
      decoded.channelData[0],
      decoded.sampleRate,
      decoded.fileName,
      { replaceFullTrack: true, setInputSelectTape: true }
    );
  }

  public importDecodedStereoToChannels(
    leftChannelIndex: 0 | 1 | 2 | 3,
    rightChannelIndex: 0 | 1 | 2 | 3,
    decoded: DecodedAudioFile
  ): {
    ok: boolean;
    error?: string;
    leftAsset?: ImmutableSourceAsset;
    rightAsset?: ImmutableSourceAsset;
  } {
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        error: this.getPrimaryTapeWriteBlockError(),
      };
    }
    if (leftChannelIndex === rightChannelIndex) {
      return {
        ok: false,
        error: 'No está permitido asignar los canales L y R al mismo canal de C.A.S.E.',
      };
    }
    if (decoded.channelData.length < 2) {
      return {
        ok: false,
        error: 'El archivo seleccionado es mono y no contiene un canal R independiente.',
      };
    }

    const leftAsset = this.importFloat32ToTrack(
      leftChannelIndex,
      decoded.channelData[0],
      decoded.sampleRate,
      `${decoded.fileName} (L)`,
      { replaceFullTrack: true, setInputSelectTape: true, deferSync: true }
    );
    const rightAsset = this.importFloat32ToTrack(
      rightChannelIndex,
      decoded.channelData[1],
      decoded.sampleRate,
      `${decoded.fileName} (R)`,
      { replaceFullTrack: true, setInputSelectTape: true, deferSync: true }
    );

    this.syncSessionToKernel(true, 'tracks', [leftChannelIndex, rightChannelIndex]);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return { ok: true, leftAsset, rightAsset };
  }

  public async importAudioFileToTrack(trackIndex: 0 | 1 | 2 | 3, file: File): Promise<void> {
    const decoded = await this.decodeAudioFileForChannelImport(file);
    this.importDecodedMonoToChannel(trackIndex, decoded);
  }

  public simulateStorageAging(yearsElapsed: number, tempC = 26, humidityPct = 62): { printThroughEvents: number } {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    this.stop();
    const res = applyStorageAging({
      cassette: this.cassette,
      tape: this.tape,
      yearsElapsed,
      ambientTempC: tempC,
      relativeHumidityPct: humidityPct,
      sampleRate: this.session.sampleRate,
      cassetteFormat: this.hardwareConfig.cassette.defaultFormatSpec,
    });
    if (
      this.hardwareConfig.controls.hasSecondaryStereoDeck &&
      this.secondaryCassette &&
      this.secondaryTape
    ) {
      const secRes = applyStorageAging({
        cassette: this.secondaryCassette,
        tape: this.secondaryTape,
        yearsElapsed,
        ambientTempC: tempC,
        relativeHumidityPct: humidityPct,
        sampleRate: this.session.sampleRate,
        cassetteFormat: CLARION_XA5500_STEREO_CASSETTE_FORMAT,
      });
      res.printThroughEvents += secRes.printThroughEvents;
      this.postWorkletMessage({
        type: 'secondaryCassetteProfile',
        coercivityRetention: this.secondaryCassette.magneticState.coercivityRetention,
        defects: [...this.secondaryCassette.defects],
        writeProtected: this.isSecondaryTapeWriteProtected(),
        calibrationTrimDb: this.secondaryCassette.recordedCalibrationTrimDb ?? 0,
      });
    }
    this.syncSessionToKernel(true);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return res;
  }

  public addPhysicalDefectAtCurrentPosition(params: {
    type: TapeDefect['type'];
    severity: number;
    lengthMeters: number;
    affectedTracks: Array<1 | 2 | 3 | 4>;
  }): void {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    const pos = this.transport.getSnapshot().positionMeters;
    addPhysicalTapeDefect(this.cassette, {
      type: params.type,
      position: pos,
      length: Math.max(0.01, Math.min(this.cassette.totalLengthMeters - pos, params.lengthMeters)),
      severity: params.severity,
      affectedTracks: params.affectedTracks,
    });
    const effBias = this.getEffectiveCassetteBiasOffset();
    const calDb = this.cassette.recordedCalibrationTrimDb ?? 0;
    const writeProt = this.isPrimaryTapeWriteProtected();
    const wowPct = computeCassetteAdditionalWowFlutterPercent(this.cassette);
    this.transport.setMediumWowFlutterPercent(wowPct);
    this.kernel?.setCassetteProfile(
      this.cassette.formulationId,
      effBias,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      calDb,
      writeProt
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: effBias,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
      calibrationTrimDb: calDb,
      writeProtected: writeProt,
      mediumWowFlutterPercent: wowPct,
    });
    this.onUpdate?.();
  }

  public removePhysicalDefect(defectId: string): void {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    this.cassette.defects = this.cassette.defects.filter((d) => d.id !== defectId);
    const effBias = this.getEffectiveCassetteBiasOffset();
    const calDb = this.cassette.recordedCalibrationTrimDb ?? 0;
    const writeProt = this.isPrimaryTapeWriteProtected();
    const wowPct = computeCassetteAdditionalWowFlutterPercent(this.cassette);
    this.transport.setMediumWowFlutterPercent(wowPct);
    this.kernel?.setCassetteProfile(
      this.cassette.formulationId,
      effBias,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      calDb,
      writeProt
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: effBias,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
      calibrationTrimDb: calDb,
      writeProtected: writeProt,
      mediumWowFlutterPercent: wowPct,
    });
    this.onUpdate?.();
  }

  public dispose(): void {
    this.stop();
    this.postWorkletMessage({ type: 'dispose' });

    for (const resolve of this.pendingTapeSyncResolvers.values()) {
      resolve();
    }
    this.pendingTapeSyncResolvers.clear();

    const safeDisconnect = (node: AudioNode | null) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // ignore already-disconnected errors
      }
    };

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.onprocessorerror = null;
      safeDisconnect(this.workletNode);
      this.workletNode = null;
    }
    if (this.fallbackProcessorNode) {
      this.fallbackProcessorNode.onaudioprocess = null;
      safeDisconnect(this.fallbackProcessorNode);
      this.fallbackProcessorNode = null;
    }
    const md = this.getMediaDevicesApi();
    if (md?.removeEventListener && this.deviceChangeHandler) {
      md.removeEventListener('devicechange', this.deviceChangeHandler);
      this.deviceChangeHandler = null;
    }

    safeDisconnect(this.inputMerger);
    safeDisconnect(this.micInputGain);
    safeDisconnect(this.testSynthGain);
    safeDisconnect(this.micSplitter);
    safeDisconnect(this.micSource);
    if (this.slotInputGains) {
      this.slotInputGains.forEach((g) => safeDisconnect(g));
      this.slotInputGains = null;
    }
    if (this.slotAnalysers) {
      this.slotAnalysers.forEach((a) => safeDisconnect(a));
      this.slotAnalysers = null;
    }
    this.analyserScratch = null;
    for (const cleanup of this.deviceStreamTrackCleanups.values()) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
    this.deviceStreamTrackCleanups.clear();
    for (const entry of this.deviceStreams.values()) {
      safeDisconnect(entry.splitter);
      safeDisconnect(entry.source);
      entry.stream.getTracks?.().forEach((t) => t.stop());
    }
    this.deviceStreams.clear();
    this.inputMerger = null;
    this.micInputGain = null;
    this.testSynthGain = null;
    this.micSplitter = null;
    this.micSource = null;

    if (this.micStream) {
      this.micStream.getTracks?.().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.kernel = null;
    if (this.fallbackSpectrumTimer !== null) {
      clearTimeout(this.fallbackSpectrumTimer);
      this.fallbackSpectrumTimer = null;
    }
    this.fallbackPendingSpectrumState = null;
    this.fallbackSpectrumDecayTicks = 0;
    this.fallbackSpectrumWindowScratch = null;
    this.mainSpectrumAnalyzer.reset();
    this.computedSpectrumScratch.fill(0);
    this.fallbackTelemetryScratch = null;
    this.fallbackIdentityInputs = null;
    this.fallbackSilentInput = null;
    this.fallbackInResamplers = null;
    this.fallbackOutResamplerL = null;
    this.fallbackOutResamplerR = null;
    this.fallbackInQueue = null;
    this.fallbackInRingReadIdx = null;
    this.fallbackInRingCount = null;
    this.fallbackResampIn = null;
    this.fallbackOutL = null;
    this.fallbackOutR = null;
    this.fallbackLineOutL = null;
    this.fallbackLineOutR = null;
    this.audioBackend = 'uninitialized';
    this.onUpdate = undefined;
    this.liveTelemetryListeners.clear();
  }
}
