import { PROJECT_SAMPLE_RATE, StreamingCubicResampler } from '../audio/AudioStandard';
import {
  CassetteState,
  DirtyTapeChunkRange,
  SparseTapeMedium,
  TAPE_CHUNK_SAMPLES,
  TapeDefect,
} from '../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../cassette/CassetteFormat';
import type { ExperimentalLabConfig } from '../cassette/TapeCompatibility';
import {
  decodeSerializedSparseChunk,
  SerializedSparseChunk,
} from '../cassette/CassetteLibrary';
import { UniversalProcessorType } from '../dsp/effects/UniversalProcessorCatalog';
import { SPECTRUM_FFT_SIZE } from '../dsp/metering/SpectrumAnalyzer';
import { TapeFormulationId } from '../dsp/tape/TapeProfiles';
import {
  createIdleTelemetrySnapshot,
  DspBlockContext,
  KernelTelemetrySnapshot,
  Tascam244DspKernel,
} from '../dsp/tape/TapeCoreKernel';
import {
  FostexMeterMode,
  FostexPhonesSource,
  MachineId,
  MonitoringMode,
  RecordingMode,
  TrackRecordState,
} from '../machines/Machine';
import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import { resolveMachineHardwareConfig } from '../machines/MachineRegistry';
import type { YamahaMt44SystemSessionExtension } from '../machines/yamahaMt44/YamahaMt44Types';
import { AccessInsertType } from '../mixer/Channel';
import { UniversalRoutingGraphConfig, SendInsertTap } from '../routing/UniversalRoutingTypes';
import type { CaseAutomationState } from '../session/CaseAutomation';
import { ChannelMixerState, TransportSnapshot } from '../session/Session';
import {
  copyTransportSnapshot,
  extractTransportControls,
  TransportEngine,
  transportSnapshotsEqual,
} from './TransportEngine';

import type { Clarion5500SystemSessionExtension } from '../machines/clarion5500/Clarion5500Types';
import type { ClarionStereoDeckCommand } from '../machines/clarion5500/Clarion5500System';
import type { FostexX15SystemSessionExtension } from '../machines/fostexX15/FostexX15Types';
import {
  createInitialPerformanceStats,
  DspPerformanceStats,
  PerformanceInstrumentationTracker,
} from './PerformanceInstrumentation';
import {
  DEFAULT_PERFORMANCE_PROFILE,
  PerformanceProfileId,
  resolvePerformanceProfile,
} from './PerformanceProfile';

export interface WorkletTapeChunk {
  trackIndex: number;
  chunkId: number;
  data: Float32Array;
  deck?: 'primary' | 'secondary';
  offset?: number;
  cleared?: boolean;
}

export interface WorkletProcessorCoreOptions {
  offThreadSpectrumFft?: boolean;
  performanceProfile?: PerformanceProfileId;
  performanceInstrumentationEnabled?: boolean;
}

export type WorkletInboundMessage =
  | {
      type: 'initState';
      machineId?: MachineId;
      totalLengthMeters: number;
      channels: ChannelMixerState[];
      recordingMode: RecordingMode;
      monitoringMode: MonitoringMode;
      dbxEnabled: boolean;
      dbxTracks12Enabled?: boolean;
      dbxTracks34Enabled?: boolean;
      dbxTrack4SyncBypass?: boolean;
      dolbyCServiceBypass?: boolean;
      fostexTrackRecStates?: TrackRecordState[];
      fostexPhonesSource?: FostexPhonesSource;
      fostexMeterMode?: FostexMeterMode;
      fostexAuxInLevels?: [number, number];
      masterFader: number;
      auxReturnGain: number;
      auxLoopback: boolean;
      phonesLevel: number;
      availablePhysicalInputs: number;
      cassetteProfile: {
        formulationId: TapeFormulationId;
        biasOffset: number;
        coercivityRetention: number;
        defects: TapeDefect[];
        calibrationTrimDb?: number;
        writeProtected?: boolean;
        mediumWowFlutterPercent?: number;
      };
      transportSnapshot: TransportSnapshot;
      loop?: { enabled: boolean; inMeters: number | null; outMeters: number | null };
      universalRouting: UniversalRoutingGraphConfig;
      yamahaMt44Extension?: YamahaMt44SystemSessionExtension;
      clarion5500Extension?: Clarion5500SystemSessionExtension;
      fostexX15Extension?: FostexX15SystemSessionExtension;
      secondaryCassette?: {
        totalLengthMeters: number;
        nominalSpeedMetersPerSec: number;
        coercivityRetention?: number;
        defects?: TapeDefect[];
        writeProtected?: boolean;
        calibrationTrimDb?: number;
        chunks?: SerializedSparseChunk[];
        binaryChunks?: WorkletTapeChunk[];
      };
      secondaryCassetteProfile?: {
        coercivityRetention: number;
        defects: TapeDefect[];
        writeProtected?: boolean;
        calibrationTrimDb?: number;
      };
      preserveTape?: boolean;
      tapeEpoch?: number;
      secondaryTapeEpoch?: number;
      transportSeq?: number;
      performanceProfile?: PerformanceProfileId;
      performanceInstrumentationEnabled?: boolean;
      recordedTrackCount?: number;
      recordedSpeedMetersPerSec?: number;
      headCoupling?: {
        cassette: CassetteState;
        activeMachineSpeedMps?: number;
        experimentalLab?: Partial<ExperimentalLabConfig> | null;
      };
      automation?: CaseAutomationState | null;
      chunks?: SerializedSparseChunk[];
      binaryChunks?: WorkletTapeChunk[];
    }
  | { type: 'play'; transportSeq?: number }
  | { type: 'stop'; transportSeq?: number }
  | { type: 'pause'; transportSeq?: number }
  | { type: 'record'; transportSeq?: number }
  | { type: 'recordReady'; transportSeq?: number }
  | { type: 'rewind'; transportSeq?: number }
  | { type: 'fastForward'; transportSeq?: number }
  | { type: 'zeroReturn'; transportSeq?: number }
  | { type: 'zeroReturnMode'; value: 'stop' | 'play' }
  | { type: 'searchMemory'; transportSeq?: number }
  | { type: 'memoryMeters'; value: number | null }
  | { type: 'rehearsal'; value: boolean }
  | { type: 'tapeSpeed'; value: 1.875 | 3.75 }
  | { type: 'pitchEnabled'; value: boolean }
  | { type: 'resetZeroCounter' }
  | { type: 'punchOutToPlay'; transportSeq?: number }
  | { type: 'restoreTransport'; snapshot: TransportSnapshot; transportSeq?: number }
  | { type: 'loop'; enabled: boolean; inMeters: number | null; outMeters: number | null }
  | { type: 'pitch'; value: number }
  | { type: 'channel'; index: number; params: ChannelMixerState; immediate?: boolean }
  | { type: 'masterFader'; value: number; immediate?: boolean }
  | { type: 'dbx'; value: boolean }
  | { type: 'dbxSwitches'; tracks12: boolean; tracks34: boolean; track4SyncBypass: boolean }
  | { type: 'dolbyCServiceBypass'; value: boolean }
  | { type: 'fostexTrackRecStates'; states: TrackRecordState[] }
  | { type: 'fostexPhonesSource'; value: FostexPhonesSource }
  | { type: 'fostexMeterMode'; value: FostexMeterMode }
  | { type: 'fostexAuxInLevels'; auxIn1: number; auxIn2: number; immediate?: boolean }
  | { type: 'yamahaMt44Extension'; extension: YamahaMt44SystemSessionExtension }
  | { type: 'clarion5500Extension'; extension: Clarion5500SystemSessionExtension }
  | { type: 'fostexX15Extension'; extension: FostexX15SystemSessionExtension; immediate?: boolean }
  | {
      type: 'clarionStereoDeckCommand';
      command: ClarionStereoDeckCommand;
      value?: number;
    }
  | { type: 'monitoring'; value: MonitoringMode }
  | { type: 'recordingMode'; value: RecordingMode }
  | { type: 'auxReturn'; value: number; immediate?: boolean }
  | { type: 'auxLoopback'; value: boolean }
  | { type: 'phonesLevel'; value: number; immediate?: boolean }
  | { type: 'availablePhysicalInputs'; value: number }
  | {
      type: 'cassetteProfile';
      formulationId: TapeFormulationId;
      biasOffset: number;
      coercivityRetention: number;
      defects: TapeDefect[];
      calibrationTrimDb?: number;
      writeProtected?: boolean;
      mediumWowFlutterPercent?: number;
    }
  | {
      type: 'secondaryCassetteProfile';
      coercivityRetention: number;
      defects: TapeDefect[];
      writeProtected?: boolean;
      calibrationTrimDb?: number;
    }
  | { type: 'accessInsert'; index: number; insert: AccessInsertType | UniversalProcessorType }
  | { type: 'universalRouting'; config: UniversalRoutingGraphConfig; immediate?: boolean }
  | {
      type: 'routingSlotParams';
      slotId: string;
      params: Record<string, number>;
      bypassed?: boolean;
      immediate?: boolean;
    }
  | {
      type: 'setInspectedReelTapeSlot';
      slotId: string | null;
    }
  | {
      type: 'routingConnParams';
      connId: string;
      patch: {
        enabled?: boolean;
        gain?: number;
        pan?: number;
        preFader?: boolean;
        insertTap?: SendInsertTap;
        chainBypassed?: boolean;
      };
    }
  | {
      type: 'routingReturnState';
      retId: string;
      patch: {
        volume?: number;
        pan?: number;
        mute?: boolean;
        solo?: boolean;
        chainBypassed?: boolean;
      };
    }
  | {
      type: 'routingBusState';
      busId: string;
      patch: {
        gain?: number;
        pan?: number;
        muted?: boolean;
        chainBypassed?: boolean;
      };
    }
  | {
      type: 'loadTapeChunks';
      totalLengthMeters: number;
      chunks?: SerializedSparseChunk[];
      binaryChunks?: WorkletTapeChunk[];
      replaceExisting?: boolean;
      deck?: 'primary' | 'secondary';
      nominalSpeedMetersPerSec?: number;
      recordedTrackCount?: number;
      tapeEpoch?: number;
    }
  | {
      type: 'eraseTrackRange';
      trackIndex: number;
      startSample: number;
      endSample: number;
      residualAttenuation?: number;
      deck?: 'primary' | 'secondary';
    }
  | {
      type: 'requestTapeSync';
      requestId?: string;
      full?: boolean;
      deck?: 'primary' | 'secondary';
      retryUnacked?: boolean;
    }
  | {
      type: 'tapeSyncAck';
      syncSeq: number;
      contiguousSeq?: number;
      deck?: 'primary' | 'secondary';
      tapeEpoch?: number;
    }
  | {
      type: 'setMachine';
      machineId: MachineId;
      tapeEpoch?: number;
      secondaryTapeEpoch?: number;
      transportSeq?: number;
    }
  | {
      type: 'headCoupling';
      cassette: CassetteState;
      activeMachineSpeedMps?: number;
      experimentalLab?: Partial<ExperimentalLabConfig> | null;
    }
  | {
      type: 'automationState';
      automation: CaseAutomationState | null;
    }
  | {
      type: 'setRealtimeMixdownRecording';
      enabled: boolean;
    }
  | { type: 'setPerformanceProfile'; profile: PerformanceProfileId }
  | { type: 'setPerformanceInstrumentation'; enabled: boolean }
  | { type: 'resetPerformanceStats' }
  | { type: 'injectTestError'; message?: string }
  | { type: 'dispose' };

export type WorkletOutboundMessage =
  | {
      type: 'ready';
      deviceSampleRate: number;
      projectSampleRate: number;
      machineId: MachineId;
      performanceProfile?: PerformanceProfileId;
    }
  | {
      type: 'telemetry';
      telemetry: KernelTelemetrySnapshot;
      transport: TransportSnapshot;
      transportSeq?: number;
      errorCount: number;
      processedSamples: number;
      spectrumWindow?: Float32Array;
      spectrumState?: 'active' | 'decay' | 'silent';
      performanceProfile?: PerformanceProfileId;
      perfStats?: DspPerformanceStats;
    }
  | {
      type: 'tapeSync';
      requestId?: string;
      chunks?: SerializedSparseChunk[];
      binaryChunks?: WorkletTapeChunk[];
      transport: TransportSnapshot;
      transportSeq?: number;
      deck?: 'primary' | 'secondary';
      syncSeq?: number;
      tapeEpoch?: number;
      retriedUnacked?: boolean;
    }
  | {
      type: 'realtimeMixdownChunk';
      left: Float32Array;
      right: Float32Array;
    }
  | {
      type: 'error';
      message: string;
      errorCount: number;
      recovered: boolean;
    };

interface UnackedSyncEntry {
  trackIndex: number;
  chunkId: number;
  minOffset: number;
  maxOffset: number;
  syncSeq: number;
  cleared: boolean;
}

const MAX_WORKLET_INPUT_CHANNELS = 6;
const INITIAL_SCRATCH_CAP = 8192;
const INPUT_QUEUE_CAP = 16384;
const INPUT_QUEUE_MASK = INPUT_QUEUE_CAP - 1;

/**
 * Pure, DOM-free AudioWorklet DSP host running Tascam244DspKernel at 48,000 Hz canonical
 * project sample rate with zero-allocation per-block execution, automatic conversion from/to
 * arbitrary physical device sample rates, error isolation/recovery, and throttled telemetry.
 */
export class WorkletProcessorCore {
  public readonly deviceSampleRate: number;
  public readonly projectSampleRate: number = PROJECT_SAMPLE_RATE;

  private hardwareConfig: PortastudioHardwareConfig;
  private tape: SparseTapeMedium;
  private secondaryTape: SparseTapeMedium | null = null;
  private transport: TransportEngine;
  private kernel: Tascam244DspKernel;
  private readonly postOutbound: (msg: WorkletOutboundMessage) => void;

  private disposed = false;
  private errorCount = 0;
  private totalDeviceSamplesProcessed = 0;
  private samplesSinceLastTelemetry = 0;
  private telemetryIntervalSamples: number;
  private performanceProfile: PerformanceProfileId = DEFAULT_PERFORMANCE_PROFILE;
  private readonly perfTracker: PerformanceInstrumentationTracker;
  private readonly perfStatsScratch: DspPerformanceStats;
  private simulatedErrorMessage: string | null = null;

  // Resamplers (identity zero-copy when deviceSampleRate === 48000)
  private readonly isIdentityRate: boolean;
  private readonly inResamplers: StreamingCubicResampler[];
  private readonly outResamplerL: StreamingCubicResampler;
  private readonly outResamplerR: StreamingCubicResampler;

  // Pre-allocated audio scratch buffers (0 heap allocations in steady-state process loop)
  private scratchCap = INITIAL_SCRATCH_CAP;
  private resampIn: Float32Array[];
  private identityInScratch: Float32Array[];
  private kernelOutL: Float32Array;
  private kernelOutR: Float32Array;
  private kernelLineOutL: Float32Array;
  private kernelLineOutR: Float32Array;
  private emptyIn: Float32Array;
  private readonly identityOutputsTuple: [Float32Array, Float32Array];
  private readonly identityLineOutTuple: [Float32Array, Float32Array];
  private readonly identityBlockCtx: DspBlockContext;
  private readonly resampOutputsTuple: [Float32Array, Float32Array];
  private readonly resampLineOutTuple: [Float32Array, Float32Array];
  private readonly resampBlockCtx: DspBlockContext;
  private readonly inQueue: Float32Array[];
  private readonly inRingReadIdx: number[] = [0, 0, 0, 0, 0, 0];
  private readonly inRingCount: number[] = [2, 2, 2, 2, 2, 2];

  // Track recording states & lossless delta/ACK chunk sync without approximate position estimates
  private wasRecording = false;
  private wasSecondaryRecording = false;
  private fostexAnyTrackRec = false;
  private fostexRecTrackMask = 0;
  private clarionPunchInRec = false;
  private yamahaHotPunchRec = false;
  private yamahaRecTrackMask = 0;
  private primaryTapeEpoch = 0;
  private secondaryTapeEpoch = 0;
  private primaryNextSyncSeq = 1;
  private secondaryNextSyncSeq = 1;
  private latestTransportSeq = 0;
  private readonly primaryUnacked: [
    Map<number, UnackedSyncEntry>,
    Map<number, UnackedSyncEntry>,
    Map<number, UnackedSyncEntry>,
    Map<number, UnackedSyncEntry>
  ] = [new Map(), new Map(), new Map(), new Map()];
  private readonly secondaryUnacked: [
    Map<number, UnackedSyncEntry>,
    Map<number, UnackedSyncEntry>
  ] = [new Map(), new Map()];
  private readonly drainedDirtyScratch: DirtyTapeChunkRange[] = [];

  // Reusable telemetry payload shell
  private readonly offThreadSpectrumFft: boolean;
  private readonly spectrumWindowScratch: Float32Array | null;
  private spectrumDecayTicksRemaining = 0;
  private readonly telemetryMsg: Extract<WorkletOutboundMessage, { type: 'telemetry' }>;
  private sentIdleZeroTelemetry = false;
  private lastSentErrorCount = -1;
  private lastHeadCoupling: {
    cassette: CassetteState;
    activeMachineSpeedMps?: number;
    experimentalLab?: Partial<ExperimentalLabConfig> | null;
  } | null = null;
  private lastAutomationState: CaseAutomationState | null = null;
  private realtimeMixdownRecording = false;
  private readonly lastSentIdleTransport: TransportSnapshot = {
    state: 'STOP',
    positionMeters: -1,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };

  constructor(
    deviceSampleRate: number,
    postOutbound: (msg: WorkletOutboundMessage) => void,
    initialLengthMeters?: number,
    machineId?: MachineId,
    options?: WorkletProcessorCoreOptions
  ) {
    this.deviceSampleRate = Math.max(8000, deviceSampleRate || PROJECT_SAMPLE_RATE);
    this.postOutbound = postOutbound;
    this.offThreadSpectrumFft = Boolean(options?.offThreadSpectrumFft);
    this.spectrumWindowScratch = this.offThreadSpectrumFft
      ? new Float32Array(SPECTRUM_FFT_SIZE)
      : null;
    this.isIdentityRate = Math.abs(this.deviceSampleRate - this.projectSampleRate) < 0.5;
    const initProfileSpec = resolvePerformanceProfile(options?.performanceProfile);
    this.performanceProfile = initProfileSpec.id;
    this.telemetryIntervalSamples = Math.max(
      512,
      Math.floor(this.deviceSampleRate / initProfileSpec.telemetryRateHz)
    );
    const perfInitEnabled = Boolean(options?.performanceInstrumentationEnabled);
    this.perfTracker = new PerformanceInstrumentationTracker(
      this.deviceSampleRate,
      this.performanceProfile,
      perfInitEnabled
    );
    this.perfStatsScratch = createInitialPerformanceStats(
      this.deviceSampleRate,
      this.performanceProfile,
      perfInitEnabled
    );
    this.hardwareConfig = resolveMachineHardwareConfig(machineId).hardwareConfig;

    const resolvedLengthMeters =
      initialLengthMeters ??
      getCassettePhysicalLengthMetersForFormat(
        this.hardwareConfig.cassette.defaultLengthCode,
        this.hardwareConfig.cassette.defaultFormatSpec
      );

    this.tape = new SparseTapeMedium(
      resolvedLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      this.projectSampleRate,
      this.hardwareConfig.controls.trackCount
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      this.secondaryTape = new SparseTapeMedium(85.725, 0.047625, this.projectSampleRate, 2);
    }
    this.transport = new TransportEngine(
      resolvedLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.kernel = new Tascam244DspKernel(
      this.projectSampleRate,
      this.tape,
      this.transport,
      this.hardwareConfig,
      this.secondaryTape
    );
    this.kernel.setPerformanceProfile(this.performanceProfile);

    this.inResamplers = [];
    this.resampIn = [];
    this.inQueue = [];
    for (let i = 0; i < MAX_WORKLET_INPUT_CHANNELS; i++) {
      this.inResamplers.push(new StreamingCubicResampler(this.deviceSampleRate, this.projectSampleRate));
      this.resampIn.push(new Float32Array(this.scratchCap));
      this.inQueue.push(new Float32Array(INPUT_QUEUE_CAP));
    }
    this.outResamplerL = new StreamingCubicResampler(this.projectSampleRate, this.deviceSampleRate);
    this.outResamplerR = new StreamingCubicResampler(this.projectSampleRate, this.deviceSampleRate);

    this.kernelOutL = new Float32Array(this.scratchCap);
    this.kernelOutR = new Float32Array(this.scratchCap);
    this.kernelLineOutL = new Float32Array(this.scratchCap);
    this.kernelLineOutR = new Float32Array(this.scratchCap);
    this.emptyIn = new Float32Array(this.scratchCap);
    this.identityInScratch = [
      this.emptyIn,
      this.emptyIn,
      this.emptyIn,
      this.emptyIn,
      this.emptyIn,
      this.emptyIn,
    ];
    this.identityOutputsTuple = [this.kernelOutL, this.kernelOutR];
    this.identityLineOutTuple = [this.kernelLineOutL, this.kernelLineOutR];
    this.identityBlockCtx = {
      inputs: this.identityInScratch,
      outputs: this.identityOutputsTuple,
      lineOut: this.identityLineOutTuple,
      blockSize: 0,
    };
    this.resampOutputsTuple = [this.kernelOutL, this.kernelOutR];
    this.resampLineOutTuple = [this.kernelLineOutL, this.kernelLineOutR];
    this.resampBlockCtx = {
      inputs: this.resampIn,
      outputs: this.resampOutputsTuple,
      lineOut: this.resampLineOutTuple,
      blockSize: 0,
    };

    this.telemetryMsg = {
      type: 'telemetry',
      telemetry: this.offThreadSpectrumFft
        ? this.kernel.fillTelemetrySnapshot(
            createIdleTelemetrySnapshot(this.hardwareConfig.controls.channelCount),
            true
          )
        : this.kernel.getTelemetrySnapshot(),
      transport: this.transport.getSnapshot(),
      transportSeq: 0,
      errorCount: 0,
      processedSamples: 0,
      performanceProfile: this.performanceProfile,
    };

    this.postOutbound({
      type: 'ready',
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: this.projectSampleRate,
      machineId: this.hardwareConfig.identity.machineId,
      performanceProfile: this.performanceProfile,
    });
  }

  private applyPerformanceProfile(profileId: PerformanceProfileId): void {
    const spec = resolvePerformanceProfile(profileId);
    this.performanceProfile = spec.id;
    this.telemetryIntervalSamples = Math.max(
      512,
      Math.floor(this.deviceSampleRate / spec.telemetryRateHz)
    );
    this.perfTracker.setProfile(spec.id);
    this.kernel.setPerformanceProfile(spec.id);
    this.sentIdleZeroTelemetry = false;
  }

  public getPerformanceProfile(): PerformanceProfileId {
    return this.performanceProfile;
  }

  public isPerformanceInstrumentationEnabled(): boolean {
    return this.perfTracker.isEnabled();
  }

  public getPerformanceStatsSnapshot(
    target: DspPerformanceStats = createInitialPerformanceStats(
      this.deviceSampleRate,
      this.performanceProfile,
      this.perfTracker.isEnabled()
    )
  ): DspPerformanceStats {
    return this.perfTracker.fillSnapshot(target);
  }

  public getHardwareConfig(): PortastudioHardwareConfig {
    return this.hardwareConfig;
  }

  public getKernel(): Tascam244DspKernel {
    return this.kernel;
  }

  public getTransport(): TransportEngine {
    return this.transport;
  }

  public getTape(): SparseTapeMedium {
    return this.tape;
  }

  public getErrorCount(): number {
    return this.errorCount;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  private ensureScratchCapacity(needed: number): void {
    if (needed <= this.scratchCap) return;
    this.scratchCap = Math.max(needed * 2, this.scratchCap * 2);
    for (let i = 0; i < MAX_WORKLET_INPUT_CHANNELS; i++) {
      this.resampIn[i] = new Float32Array(this.scratchCap);
    }
    this.kernelOutL = new Float32Array(this.scratchCap);
    this.kernelOutR = new Float32Array(this.scratchCap);
    this.kernelLineOutL = new Float32Array(this.scratchCap);
    this.kernelLineOutR = new Float32Array(this.scratchCap);
    this.emptyIn = new Float32Array(this.scratchCap);
    this.identityLineOutTuple[0] = this.kernelLineOutL;
    this.identityLineOutTuple[1] = this.kernelLineOutR;
    this.resampOutputsTuple[0] = this.kernelOutL;
    this.resampOutputsTuple[1] = this.kernelOutR;
    this.resampLineOutTuple[0] = this.kernelLineOutL;
    this.resampLineOutTuple[1] = this.kernelLineOutR;
  }

  public getSecondaryTape(): SparseTapeMedium | null {
    return this.secondaryTape;
  }

  private resetDeckSyncTracker(deck: 'primary' | 'secondary', epoch?: number): void {
    if (deck === 'secondary') {
      this.secondaryUnacked[0].clear();
      this.secondaryUnacked[1].clear();
      this.secondaryNextSyncSeq = 1;
      if (epoch !== undefined) this.secondaryTapeEpoch = epoch;
    } else {
      for (let t = 0; t < 4; t++) {
        this.primaryUnacked[t].clear();
      }
      this.primaryNextSyncSeq = 1;
      if (epoch !== undefined) this.primaryTapeEpoch = epoch;
    }
  }

  private writeIncomingChunksTo(
    targetTape: SparseTapeMedium,
    chunks: readonly SerializedSparseChunk[] | undefined,
    binaryChunks: readonly WorkletTapeChunk[] | undefined
  ): void {
    targetTape.setDirtyTrackingPaused(true);
    try {
      if (binaryChunks && binaryChunks.length > 0) {
        for (let i = 0; i < binaryChunks.length; i++) {
          const c = binaryChunks[i];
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

  private syncKernelExtensions(): void {
    if (this.lastHeadCoupling) {
      this.kernel.configureHeadCoupling(this.lastHeadCoupling);
    }
    if (this.lastAutomationState) {
      this.kernel.setAutomationState(this.lastAutomationState);
    }
  }

  private applyChunksToTape(
    totalLengthMeters: number,
    chunks: readonly SerializedSparseChunk[] | undefined,
    binaryChunks: readonly WorkletTapeChunk[] | undefined,
    replaceExisting: boolean,
    deck: 'primary' | 'secondary' = 'primary',
    nominalSpeedMetersPerSec?: number,
    tapeEpoch?: number,
    recordedTrackCount?: number
  ): void {
    if (deck === 'secondary') {
      if (replaceExisting || !this.secondaryTape) {
        this.secondaryTape = new SparseTapeMedium(
          totalLengthMeters,
          nominalSpeedMetersPerSec ?? 0.047625,
          this.projectSampleRate,
          2
        );
        this.resetDeckSyncTracker('secondary', tapeEpoch);
        const prevConfig = this.kernel.getUniversalRoutingConfig();
        this.kernel = new Tascam244DspKernel(
          this.projectSampleRate,
          this.tape,
          this.transport,
          this.hardwareConfig,
          this.secondaryTape
        );
        this.kernel.setUniversalRoutingConfig(prevConfig, true);
        this.syncKernelExtensions();
      }
      this.writeIncomingChunksTo(this.secondaryTape, chunks, binaryChunks);
      return;
    }

    if (replaceExisting) {
      this.tape = new SparseTapeMedium(
        totalLengthMeters,
        nominalSpeedMetersPerSec ?? this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
        this.projectSampleRate,
        recordedTrackCount ?? this.hardwareConfig.controls.trackCount
      );
      this.resetDeckSyncTracker('primary', tapeEpoch);
      this.transport = new TransportEngine(
        totalLengthMeters,
        this.hardwareConfig.transport,
        this.hardwareConfig.cassette.defaultFormatSpec,
        extractTransportControls(this.hardwareConfig.controls)
      );
      const prevConfig = this.kernel.getUniversalRoutingConfig();
      this.kernel = new Tascam244DspKernel(
        this.projectSampleRate,
        this.tape,
        this.transport,
        this.hardwareConfig,
        this.secondaryTape
      );
      this.kernel.setUniversalRoutingConfig(prevConfig, true);
      this.syncKernelExtensions();
    }
    this.writeIncomingChunksTo(this.tape, chunks, binaryChunks);
  }

  private extractFullBinaryChunksFrom(
    sourceTape: SparseTapeMedium,
    maxTracks: number,
    deck: 'primary' | 'secondary',
    unackedMaps: ReadonlyArray<Map<number, UnackedSyncEntry>>,
    syncSeq: number
  ): WorkletTapeChunk[] {
    const out: WorkletTapeChunk[] = [];
    for (let t = 0; t < maxTracks; t++) {
      for (const chunkId of sourceTape.getAllocatedChunkIds(t)) {
        const start = chunkId * TAPE_CHUNK_SAMPLES;
        if (start >= sourceTape.totalSamplesPerTrack) continue;
        const len = Math.min(TAPE_CHUNK_SAMPLES, sourceTape.totalSamplesPerTrack - start);
        const data = new Float32Array(len);
        sourceTape.readBlock(t, start, data, len);
        out.push({ trackIndex: t, chunkId, offset: 0, data, deck });
        unackedMaps[t].set(chunkId, {
          trackIndex: t,
          chunkId,
          minOffset: 0,
          maxOffset: len,
          syncSeq,
          cleared: false,
        });
      }
    }
    return out;
  }

  private extractDirtyBinaryChunksFrom(
    sourceTape: SparseTapeMedium,
    ranges: ReadonlyArray<{
      trackIndex: number;
      chunkId: number;
      minOffset: number;
      maxOffset: number;
      cleared: boolean;
    }>,
    deck: 'primary' | 'secondary'
  ): WorkletTapeChunk[] {
    const out: WorkletTapeChunk[] = [];
    for (let i = 0; i < ranges.length; i++) {
      const r = ranges[i];
      const base = r.chunkId * TAPE_CHUNK_SAMPLES;
      if (base >= sourceTape.totalSamplesPerTrack) continue;
      const chunkMax = Math.min(TAPE_CHUNK_SAMPLES, sourceTape.totalSamplesPerTrack - base);
      if (r.cleared) {
        out.push({
          trackIndex: r.trackIndex,
          chunkId: r.chunkId,
          offset: 0,
          cleared: true,
          data: new Float32Array(0),
          deck,
        });
        continue;
      }
      const startOff = Math.max(0, Math.min(chunkMax, r.minOffset));
      const endOff = Math.max(startOff, Math.min(chunkMax, r.maxOffset));
      const len = endOff - startOff;
      if (len <= 0) continue;
      const data = new Float32Array(len);
      sourceTape.readBlock(r.trackIndex, base + startOff, data, len);
      out.push({
        trackIndex: r.trackIndex,
        chunkId: r.chunkId,
        offset: startOff,
        data,
        deck,
      });
    }
    return out;
  }

  private handleTapeSyncAck(
    syncSeq: number,
    deck: 'primary' | 'secondary',
    tapeEpoch?: number,
    contiguousSeq?: number
  ): void {
    const activeEpoch = deck === 'secondary' ? this.secondaryTapeEpoch : this.primaryTapeEpoch;
    if (tapeEpoch !== undefined && tapeEpoch !== activeEpoch) {
      return;
    }
    const maps = deck === 'secondary' ? this.secondaryUnacked : this.primaryUnacked;
    for (let t = 0; t < maps.length; t++) {
      const map = maps[t];
      if (map.size === 0) continue;
      for (const [chunkId, entry] of map.entries()) {
        if (
          entry.syncSeq === syncSeq ||
          (contiguousSeq !== undefined && entry.syncSeq <= contiguousSeq)
        ) {
          map.delete(chunkId);
        }
      }
    }
  }

  private flushDirtyChunks(
    requestId?: string,
    forceFull = false,
    deck: 'primary' | 'secondary' = 'primary',
    retryUnacked = false
  ): void {
    const isSecondary = deck === 'secondary';
    const sourceTape = isSecondary ? this.secondaryTape : this.tape;
    const epoch = isSecondary ? this.secondaryTapeEpoch : this.primaryTapeEpoch;
    const maxTracks = isSecondary ? 2 : 4;
    const unackedMaps = isSecondary ? this.secondaryUnacked : this.primaryUnacked;

    if (!sourceTape) {
      if (requestId || retryUnacked) {
        const syncSeq = isSecondary ? this.secondaryNextSyncSeq++ : this.primaryNextSyncSeq++;
        this.postOutbound({
          type: 'tapeSync',
          requestId,
          binaryChunks: [],
          transport: this.transport.getSnapshot(),
          transportSeq: this.latestTransportSeq,
          deck,
          syncSeq,
          tapeEpoch: epoch,
        });
      }
      return;
    }

    if (forceFull) {
      this.drainedDirtyScratch.length = 0;
      sourceTape.drainDirtyRanges(this.drainedDirtyScratch, maxTracks);
      for (let t = 0; t < maxTracks; t++) {
        unackedMaps[t].clear();
      }
      const syncSeq = isSecondary ? this.secondaryNextSyncSeq++ : this.primaryNextSyncSeq++;
      const binaryChunks = this.extractFullBinaryChunksFrom(
        sourceTape,
        maxTracks,
        deck,
        unackedMaps,
        syncSeq
      );
      for (let i = 0; i < this.drainedDirtyScratch.length; i++) {
        const d = this.drainedDirtyScratch[i];
        if (d.cleared && !unackedMaps[d.trackIndex].has(d.chunkId)) {
          binaryChunks.push({
            trackIndex: d.trackIndex,
            chunkId: d.chunkId,
            offset: 0,
            cleared: true,
            data: new Float32Array(0),
            deck,
          });
          unackedMaps[d.trackIndex].set(d.chunkId, {
            trackIndex: d.trackIndex,
            chunkId: d.chunkId,
            minOffset: 0,
            maxOffset: TAPE_CHUNK_SAMPLES,
            syncSeq,
            cleared: true,
          });
        }
      }
      this.postOutbound({
        type: 'tapeSync',
        requestId,
        binaryChunks,
        transport: this.transport.getSnapshot(),
        transportSeq: this.latestTransportSeq,
        deck,
        syncSeq,
        tapeEpoch: epoch,
        retriedUnacked: true,
      });
      return;
    }

    this.drainedDirtyScratch.length = 0;
    sourceTape.drainDirtyRanges(this.drainedDirtyScratch, maxTracks);

    const includeAllUnacked = Boolean(retryUnacked || requestId);
    let hasUnacked = false;
    if (includeAllUnacked) {
      for (let t = 0; t < maxTracks; t++) {
        if (unackedMaps[t].size > 0) {
          hasUnacked = true;
          break;
        }
      }
    }

    if (this.drainedDirtyScratch.length === 0 && !hasUnacked && !requestId) {
      return;
    }

    const syncSeq = isSecondary ? this.secondaryNextSyncSeq++ : this.primaryNextSyncSeq++;
    const rangesToSend: Array<{
      trackIndex: number;
      chunkId: number;
      minOffset: number;
      maxOffset: number;
      cleared: boolean;
    }> = [];

    for (let i = 0; i < this.drainedDirtyScratch.length; i++) {
      const d = this.drainedDirtyScratch[i];
      const map = unackedMaps[d.trackIndex];
      const existing = map.get(d.chunkId);
      let nextEntry: UnackedSyncEntry;
      if (!existing) {
        nextEntry = {
          trackIndex: d.trackIndex,
          chunkId: d.chunkId,
          minOffset: d.minOffset,
          maxOffset: d.maxOffset,
          syncSeq,
          cleared: d.cleared,
        };
        map.set(d.chunkId, nextEntry);
      } else {
        if (d.cleared) {
          existing.minOffset = 0;
          existing.maxOffset = TAPE_CHUNK_SAMPLES;
          existing.cleared = true;
        } else if (existing.cleared) {
          // Was deleted in an unacked batch and now rewritten: overwrite entire chunk
          existing.minOffset = 0;
          existing.maxOffset = TAPE_CHUNK_SAMPLES;
          existing.cleared = false;
        } else {
          if (d.minOffset < existing.minOffset) existing.minOffset = d.minOffset;
          if (d.maxOffset > existing.maxOffset) existing.maxOffset = d.maxOffset;
        }
        existing.syncSeq = syncSeq;
        nextEntry = existing;
      }
      if (!includeAllUnacked) {
        rangesToSend.push({
          trackIndex: d.trackIndex,
          chunkId: d.chunkId,
          minOffset: nextEntry.minOffset,
          maxOffset: nextEntry.maxOffset,
          cleared: nextEntry.cleared,
        });
      }
    }

    if (includeAllUnacked) {
      for (let t = 0; t < maxTracks; t++) {
        for (const entry of unackedMaps[t].values()) {
          entry.syncSeq = syncSeq;
          rangesToSend.push({
            trackIndex: entry.trackIndex,
            chunkId: entry.chunkId,
            minOffset: entry.minOffset,
            maxOffset: entry.maxOffset,
            cleared: entry.cleared,
          });
        }
      }
    }

    const binaryChunks = this.extractDirtyBinaryChunksFrom(sourceTape, rangesToSend, deck);
    this.postOutbound({
      type: 'tapeSync',
      requestId,
      binaryChunks,
      transport: this.transport.getSnapshot(),
      transportSeq: this.latestTransportSeq,
      deck,
      syncSeq,
      tapeEpoch: epoch,
      retriedUnacked: hasUnacked ? true : undefined,
    });
  }

  public handleMessage(msg: WorkletInboundMessage | unknown): void {
    if (!msg || typeof msg !== 'object') return;
    const m = msg as WorkletInboundMessage;
    const maybeSeq = (m as { transportSeq?: unknown }).transportSeq;
    if (typeof maybeSeq === 'number' && maybeSeq > this.latestTransportSeq) {
      this.latestTransportSeq = maybeSeq;
    }

    try {
      switch (m.type) {
        case 'dispose':
          if (this.wasRecording || this.tape.hasDirtyChunks()) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          if (
            this.secondaryTape &&
            (this.wasSecondaryRecording || this.secondaryTape.hasDirtyChunks())
          ) {
            this.wasSecondaryRecording = false;
            this.flushDirtyChunks(undefined, false, 'secondary');
          }
          this.disposed = true;
          this.kernel.resetAllDspStates();
          return;

        case 'injectTestError':
          this.simulatedErrorMessage = m.message ?? 'Simulated AudioWorklet DSP fault';
          return;

        case 'setMachine': {
          if (this.wasRecording || this.tape.hasDirtyChunks()) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          if (
            this.secondaryTape &&
            (this.wasSecondaryRecording || this.secondaryTape.hasDirtyChunks())
          ) {
            this.wasSecondaryRecording = false;
            this.flushDirtyChunks(undefined, false, 'secondary');
          }
          this.hardwareConfig = resolveMachineHardwareConfig(m.machineId).hardwareConfig;
          const totalLen = getCassettePhysicalLengthMetersForFormat(
            this.hardwareConfig.cassette.defaultLengthCode,
            this.hardwareConfig.cassette.defaultFormatSpec
          );
          this.tape = new SparseTapeMedium(
            totalLen,
            this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
            this.projectSampleRate,
            this.hardwareConfig.controls.trackCount
          );
          this.secondaryTape = this.hardwareConfig.controls.hasSecondaryStereoDeck
            ? new SparseTapeMedium(85.725, 0.047625, this.projectSampleRate, 2)
            : null;
          this.resetDeckSyncTracker('primary', m.tapeEpoch);
          this.resetDeckSyncTracker('secondary', m.secondaryTapeEpoch);
          this.transport = new TransportEngine(
            totalLen,
            this.hardwareConfig.transport,
            this.hardwareConfig.cassette.defaultFormatSpec,
            extractTransportControls(this.hardwareConfig.controls)
          );
          this.kernel = new Tascam244DspKernel(
            this.projectSampleRate,
            this.tape,
            this.transport,
            this.hardwareConfig,
            this.secondaryTape
          );
          this.kernel.setPerformanceProfile(this.performanceProfile);
          this.syncKernelExtensions();
          this.telemetryMsg.telemetry = createIdleTelemetrySnapshot(this.kernel.channelCount);
          this.sentIdleZeroTelemetry = false;
          this.spectrumDecayTicksRemaining = 0;
          return;
        }

        case 'setPerformanceProfile':
          this.applyPerformanceProfile(m.profile);
          return;

        case 'setPerformanceInstrumentation':
          this.perfTracker.setEnabled(Boolean(m.enabled));
          this.sentIdleZeroTelemetry = false;
          return;

        case 'resetPerformanceStats':
          this.perfTracker.resetCounters();
          this.sentIdleZeroTelemetry = false;
          return;

        case 'initState': {
          const sameMachine =
            m.machineId === undefined || m.machineId === this.hardwareConfig.identity.machineId;
          if (m.machineId !== undefined) {
            this.hardwareConfig = resolveMachineHardwareConfig(m.machineId).hardwareConfig;
          }
          if (!(m.preserveTape && sameMachine)) {
            if (this.wasRecording || this.tape.hasDirtyChunks()) {
              this.wasRecording = false;
              this.flushDirtyChunks();
            }
            if (
              this.secondaryTape &&
              (this.wasSecondaryRecording || this.secondaryTape.hasDirtyChunks())
            ) {
              this.wasSecondaryRecording = false;
              this.flushDirtyChunks(undefined, false, 'secondary');
            }
            this.tape = new SparseTapeMedium(
              m.totalLengthMeters,
              m.recordedSpeedMetersPerSec ??
                this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
              this.projectSampleRate,
              m.recordedTrackCount ?? this.hardwareConfig.controls.trackCount
            );
            if (m.binaryChunks && m.binaryChunks.length > 0) {
              this.writeIncomingChunksTo(this.tape, undefined, m.binaryChunks);
            } else if (m.chunks && m.chunks.length > 0) {
              this.writeIncomingChunksTo(this.tape, m.chunks, undefined);
            }
            if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
              const secLen = m.secondaryCassette?.totalLengthMeters ?? 85.725;
              const secSpeed = m.secondaryCassette?.nominalSpeedMetersPerSec ?? 0.047625;
              this.secondaryTape = new SparseTapeMedium(secLen, secSpeed, this.projectSampleRate, 2);
              if (m.secondaryCassette) {
                this.writeIncomingChunksTo(
                  this.secondaryTape,
                  m.secondaryCassette.chunks,
                  m.secondaryCassette.binaryChunks
                );
              }
            } else {
              this.secondaryTape = null;
            }
            this.resetDeckSyncTracker('primary', m.tapeEpoch);
            this.resetDeckSyncTracker('secondary', m.secondaryTapeEpoch);
            this.transport = new TransportEngine(
              m.totalLengthMeters,
              this.hardwareConfig.transport,
              this.hardwareConfig.cassette.defaultFormatSpec,
              extractTransportControls(this.hardwareConfig.controls)
            );
            this.kernel = new Tascam244DspKernel(
              this.projectSampleRate,
              this.tape,
              this.transport,
              this.hardwareConfig,
              this.secondaryTape
            );
            this.kernel.setPerformanceProfile(this.performanceProfile);
            this.telemetryMsg.telemetry = createIdleTelemetrySnapshot(this.kernel.channelCount);
            for (let i = 0; i < MAX_WORKLET_INPUT_CHANNELS; i++) {
              this.inResamplers[i].reset();
            }
            this.outResamplerL.reset();
            this.outResamplerR.reset();
            this.spectrumDecayTicksRemaining = 0;
          }
          if (m.performanceProfile) {
            this.applyPerformanceProfile(m.performanceProfile);
          } else {
            this.kernel.setPerformanceProfile(this.performanceProfile);
          }
          if (m.performanceInstrumentationEnabled !== undefined) {
            this.perfTracker.setEnabled(Boolean(m.performanceInstrumentationEnabled));
          }
          this.transport.restoreSnapshot(m.transportSnapshot);
          if (m.loop) {
            this.transport.setLoopConfig(m.loop.enabled, m.loop.inMeters, m.loop.outMeters);
          }
          this.kernel.setRecordingMode(m.recordingMode);
          this.kernel.setMonitoringMode(m.monitoringMode);
          this.kernel.setDbxEnabled(m.dbxEnabled);
          this.kernel.setDbxTrackSwitches(
            m.dbxTracks12Enabled ?? true,
            m.dbxTracks34Enabled ?? true,
            m.dbxTrack4SyncBypass ?? false
          );
          this.kernel.setDolbyCServiceBypass(Boolean(m.dolbyCServiceBypass));
          if (m.fostexTrackRecStates) {
            this.kernel.setFostexTrackRecStates(m.fostexTrackRecStates);
            let fMask = 0;
            for (let t = 0; t < 4; t++) {
              if (m.fostexTrackRecStates[t] === 'record') fMask |= 1 << t;
            }
            this.fostexRecTrackMask = fMask;
            this.fostexAnyTrackRec = fMask !== 0;
          } else {
            this.fostexRecTrackMask = 0;
            this.fostexAnyTrackRec = false;
          }
          if (m.fostexPhonesSource) {
            this.kernel.setFostexPhonesSource(m.fostexPhonesSource);
          }
          if (m.fostexMeterMode) {
            this.kernel.setFostexMeterMode(m.fostexMeterMode);
          }
          if (m.fostexAuxInLevels) {
            this.kernel.setFostexAuxInLevels(
              m.fostexAuxInLevels[0],
              m.fostexAuxInLevels[1],
              true
            );
          }
          this.kernel.setMasterFader(
            Number.isFinite(m.masterFader) ? m.masterFader : 0.7,
            true
          );
          this.kernel.setAuxReturnGain(
            Number.isFinite(m.auxReturnGain) ? m.auxReturnGain : 0,
            true
          );
          this.kernel.aux.setLoopbackEnabled(Boolean(m.auxLoopback));
          this.kernel.aux2.setLoopbackEnabled(Boolean(m.auxLoopback));
          this.kernel.setPhonesLevel(
            Number.isFinite(m.phonesLevel) ? m.phonesLevel : 0,
            true
          );
          this.kernel.setAvailablePhysicalInputs(m.availablePhysicalInputs);
          this.kernel.setCassetteProfile(
            m.cassetteProfile.formulationId,
            m.cassetteProfile.biasOffset,
            m.cassetteProfile.coercivityRetention,
            m.cassetteProfile.defects,
            m.cassetteProfile.calibrationTrimDb ?? 0,
            m.cassetteProfile.writeProtected
          );
          if (m.cassetteProfile.mediumWowFlutterPercent !== undefined) {
            this.transport.setMediumWowFlutterPercent(m.cassetteProfile.mediumWowFlutterPercent);
          }
          const secProfile = m.secondaryCassetteProfile ?? m.secondaryCassette;
          if (
            secProfile &&
            (secProfile.coercivityRetention !== undefined ||
              secProfile.defects !== undefined ||
              secProfile.writeProtected !== undefined ||
              secProfile.calibrationTrimDb !== undefined)
          ) {
            this.kernel.setSecondaryCassetteProfile(
              secProfile.coercivityRetention ?? 1.0,
              secProfile.defects ?? [],
              secProfile.writeProtected,
              secProfile.calibrationTrimDb ?? 0
            );
          }
          this.kernel.setUniversalRoutingConfig(m.universalRouting, true);
          if (m.yamahaMt44Extension) {
            this.kernel.applyYamahaMt44Extension(m.yamahaMt44Extension);
            let yMask = 0;
            const tracks = m.yamahaMt44Extension.mt44?.tracks;
            if (tracks) {
              const foil = m.yamahaMt44Extension.mt44.hasReflectiveFoil !== false;
              for (let idx = 0; idx < tracks.length; idx++) {
                if (tracks[idx].mode === 'rec' && (foil || idx < 2)) yMask |= 1 << idx;
              }
            }
            this.yamahaRecTrackMask = yMask;
            this.yamahaHotPunchRec = yMask !== 0;
          } else {
            this.yamahaRecTrackMask = 0;
            this.yamahaHotPunchRec = false;
          }
          if (m.clarion5500Extension) {
            this.kernel.applyClarion5500Extension(m.clarion5500Extension, true);
            this.clarionPunchInRec =
              Boolean(m.clarion5500Extension.xd5500?.punchInArmed) &&
              Boolean(m.clarion5500Extension.xd5500?.channels?.some((c) => c.mode === 'rec'));
            this.wasSecondaryRecording =
              m.clarion5500Extension.xa5500?.stereoDeck?.transportSnapshot?.state === 'RECORD';
          } else {
            this.clarionPunchInRec = false;
            this.wasSecondaryRecording = false;
          }
          if (m.fostexX15Extension) {
            this.kernel.applyFostexX15Extension(m.fostexX15Extension, true);
          }
          for (let i = 0; i < this.kernel.channelCount && i < m.channels.length; i++) {
            this.kernel.setChannelState(i, m.channels[i], true);
          }
          if (m.headCoupling !== undefined) {
            this.lastHeadCoupling = m.headCoupling;
            this.kernel.configureHeadCoupling(m.headCoupling);
          } else {
            this.syncKernelExtensions();
          }
          if (m.automation !== undefined) {
            this.lastAutomationState = m.automation;
            this.kernel.setAutomationState(m.automation);
          }
          const initTrState = this.transport.getSnapshot().state;
          this.wasRecording =
            initTrState === 'RECORD' || (initTrState === 'PLAY' && (this.fostexAnyTrackRec || this.yamahaHotPunchRec));
          this.sentIdleZeroTelemetry = false;
          return;
        }

        case 'play':
          this.transport.pressPlay();
          return;
        case 'stop':
          this.transport.pressStop();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'pause':
          this.transport.pressPause();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'record':
          if (this.kernel.isPrimaryWriteProtected()) return;
          this.transport.pressRecord();
          return;
        case 'recordReady':
          if (this.kernel.isPrimaryWriteProtected()) return;
          this.transport.pressRecordReady();
          return;
        case 'rewind':
          this.transport.pressRewind();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'fastForward':
          this.transport.pressFastForward();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'zeroReturn':
          this.transport.pressZeroReturn();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'zeroReturnMode':
          this.transport.setZeroReturnMode(m.value);
          return;
        case 'searchMemory':
          this.transport.pressSearchMemory();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'memoryMeters':
          this.transport.setMemoryMeters(m.value);
          return;
        case 'rehearsal':
          this.transport.setRehearsalEnabled(m.value);
          return;
        case 'tapeSpeed':
          this.transport.setTapeSpeedIps(m.value);
          return;
        case 'pitchEnabled':
          this.transport.setPitchEnabled(m.value);
          return;
        case 'resetZeroCounter':
          this.transport.resetZeroCounter();
          return;
        case 'punchOutToPlay':
          this.transport.punchOutToPlay();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'restoreTransport':
          if (this.wasRecording || this.tape.hasDirtyChunks()) {
            this.flushDirtyChunks();
          }
          this.transport.restoreSnapshot(m.snapshot);
          this.wasRecording =
            m.snapshot.state === 'RECORD' ||
            (m.snapshot.state === 'PLAY' &&
              (this.fostexAnyTrackRec || this.clarionPunchInRec || this.yamahaHotPunchRec));
          this.sentIdleZeroTelemetry = false;
          return;
        case 'loop':
          this.transport.setLoopConfig(m.enabled, m.inMeters, m.outMeters);
          return;
        case 'pitch':
          this.transport.setPitch(m.value);
          return;

        case 'channel':
          this.kernel.setChannelState(m.index, m.params, Boolean(m.immediate));
          return;
        case 'masterFader':
          this.kernel.setMasterFader(m.value, Boolean(m.immediate));
          return;
        case 'dbx':
          this.kernel.setDbxEnabled(Boolean(m.value));
          return;
        case 'dbxSwitches':
          this.kernel.setDbxTrackSwitches(m.tracks12, m.tracks34, m.track4SyncBypass);
          return;
        case 'dolbyCServiceBypass':
          this.kernel.setDolbyCServiceBypass(Boolean(m.value));
          return;
        case 'fostexTrackRecStates': {
          const prevMask = this.fostexRecTrackMask;
          this.kernel.setFostexTrackRecStates(m.states);
          let nextMask = 0;
          for (let t = 0; t < m.states.length && t < 4; t++) {
            if (m.states[t] === 'record') nextMask |= 1 << t;
          }
          this.fostexRecTrackMask = nextMask;
          this.fostexAnyTrackRec = nextMask !== 0;
          if ((prevMask & ~nextMask) !== 0 && (this.wasRecording || this.tape.hasDirtyChunks())) {
            this.wasRecording = this.transport.getState() === 'RECORD' || this.fostexAnyTrackRec;
            this.flushDirtyChunks();
          }
          return;
        }
        case 'fostexPhonesSource':
          this.kernel.setFostexPhonesSource(m.value);
          return;
        case 'fostexMeterMode':
          this.kernel.setFostexMeterMode(m.value);
          return;
        case 'fostexAuxInLevels':
          this.kernel.setFostexAuxInLevels(m.auxIn1, m.auxIn2, Boolean(m.immediate));
          return;
        case 'yamahaMt44Extension': {
          const prevMask = this.yamahaRecTrackMask;
          this.kernel.applyYamahaMt44Extension(m.extension);
          let nextMask = 0;
          const tracks = m.extension.mt44?.tracks;
          if (tracks) {
            const foil = m.extension.mt44.hasReflectiveFoil !== false;
            for (let idx = 0; idx < tracks.length; idx++) {
              if (tracks[idx].mode === 'rec' && (foil || idx < 2)) nextMask |= 1 << idx;
            }
          }
          this.yamahaRecTrackMask = nextMask;
          this.yamahaHotPunchRec = nextMask !== 0;
          if ((prevMask & ~nextMask) !== 0 && (this.wasRecording || this.tape.hasDirtyChunks())) {
            this.wasRecording = this.yamahaHotPunchRec || this.transport.getState() === 'RECORD';
            this.flushDirtyChunks();
          }
          return;
        }
        case 'clarion5500Extension': {
          const prevClarionPunch = this.clarionPunchInRec;
          this.kernel.applyClarion5500Extension(m.extension);
          this.clarionPunchInRec =
            Boolean(m.extension.xd5500?.punchInArmed) &&
            Boolean(m.extension.xd5500?.channels?.some((c) => c.mode === 'rec'));
          if (prevClarionPunch && !this.clarionPunchInRec && (this.wasRecording || this.tape.hasDirtyChunks())) {
            this.wasRecording = this.transport.getState() === 'RECORD';
            this.flushDirtyChunks();
          }
          return;
        }
        case 'fostexX15Extension':
          this.kernel.applyFostexX15Extension(m.extension, Boolean(m.immediate));
          return;
        case 'clarionStereoDeckCommand':
          this.kernel.dispatchClarionStereoDeckCommand(m.command, m.value);
          if (
            (this.wasSecondaryRecording || this.secondaryTape?.hasDirtyChunks()) &&
            (m.command === 'stop' || m.command === 'pause' || m.command === 'rewind' || m.command === 'fastForward' || m.command === 'zeroReturn')
          ) {
            this.wasSecondaryRecording = false;
            this.flushDirtyChunks(undefined, false, 'secondary');
          }
          return;
        case 'monitoring':
          this.kernel.setMonitoringMode(m.value);
          return;
        case 'recordingMode':
          this.kernel.setRecordingMode(m.value);
          return;
        case 'auxReturn':
          this.kernel.setAuxReturnGain(m.value, Boolean(m.immediate));
          return;
        case 'auxLoopback':
          this.kernel.aux.setLoopbackEnabled(Boolean(m.value));
          return;
        case 'phonesLevel':
          this.kernel.setPhonesLevel(m.value, Boolean(m.immediate));
          return;
        case 'availablePhysicalInputs':
          this.kernel.setAvailablePhysicalInputs(m.value);
          return;
        case 'cassetteProfile':
          this.kernel.setCassetteProfile(
            m.formulationId,
            m.biasOffset,
            m.coercivityRetention,
            m.defects,
            m.calibrationTrimDb ?? 0,
            m.writeProtected
          );
          if (m.mediumWowFlutterPercent !== undefined) {
            this.transport.setMediumWowFlutterPercent(m.mediumWowFlutterPercent);
          }
          return;
        case 'secondaryCassetteProfile':
          this.kernel.setSecondaryCassetteProfile(
            m.coercivityRetention,
            m.defects,
            m.writeProtected,
            m.calibrationTrimDb ?? 0
          );
          return;

        case 'accessInsert':
          this.kernel.setChannelAccessInsert(m.index, m.insert);
          return;
        case 'universalRouting':
          this.kernel.setUniversalRoutingConfig(m.config, Boolean(m.immediate));
          return;
        case 'routingSlotParams':
          this.kernel.routingEngine.updateSlotParameters(
            m.slotId,
            m.params ?? {},
            m.bypassed,
            Boolean(m.immediate)
          );
          return;
        case 'setInspectedReelTapeSlot':
          this.kernel.setInspectedReelTapeSlot(m.slotId ?? null);
          return;
        case 'routingConnParams':
          this.kernel.routingEngine.updateConnectionParams(m.connId, m.patch ?? {});
          return;
        case 'routingReturnState':
          this.kernel.routingEngine.updateReturnState(m.retId, m.patch ?? {});
          return;
        case 'routingBusState':
          this.kernel.routingEngine.updateBusState(m.busId, m.patch ?? {});
          return;

        case 'headCoupling':
          this.lastHeadCoupling = {
            cassette: m.cassette,
            activeMachineSpeedMps: m.activeMachineSpeedMps,
            experimentalLab: m.experimentalLab,
          };
          this.kernel.configureHeadCoupling(this.lastHeadCoupling);
          return;
        case 'automationState':
          this.lastAutomationState = m.automation;
          this.kernel.setAutomationState(m.automation);
          return;
        case 'setRealtimeMixdownRecording':
          this.realtimeMixdownRecording = Boolean(m.enabled);
          return;

        case 'loadTapeChunks':
          this.applyChunksToTape(
            m.totalLengthMeters,
            m.chunks,
            m.binaryChunks,
            Boolean(m.replaceExisting),
            m.deck ?? 'primary',
            m.nominalSpeedMetersPerSec,
            m.tapeEpoch,
            m.recordedTrackCount
          );
          return;
        case 'eraseTrackRange':
          if (m.deck === 'secondary' && this.secondaryTape) {
            this.secondaryTape.setDirtyTrackingPaused(true);
            try {
              this.secondaryTape.eraseRange(
                m.trackIndex,
                m.startSample,
                m.endSample,
                m.residualAttenuation ?? 0
              );
            } finally {
              this.secondaryTape.setDirtyTrackingPaused(false);
            }
          } else if (m.deck !== 'secondary') {
            this.tape.setDirtyTrackingPaused(true);
            try {
              this.tape.eraseRange(
                m.trackIndex,
                m.startSample,
                m.endSample,
                m.residualAttenuation ?? 0
              );
            } finally {
              this.tape.setDirtyTrackingPaused(false);
            }
          }
          return;
        case 'requestTapeSync':
          this.flushDirtyChunks(
            m.requestId,
            Boolean(m.full),
            m.deck ?? 'primary',
            Boolean(m.retryUnacked)
          );
          return;
        case 'tapeSyncAck':
          this.handleTapeSyncAck(
            m.syncSeq,
            m.deck ?? 'primary',
            m.tapeEpoch,
            m.contiguousSeq
          );
          return;
      }
    } catch (err) {
      this.errorCount += 1;
      this.postOutbound({
        type: 'error',
        message: err instanceof Error ? err.message : 'Error procesando mensaje en AudioWorklet.',
        errorCount: this.errorCount,
        recovered: true,
      });
    }
  }

  /**
   * Executes one real-time audio block of arbitrary size `blockSize` at `deviceSampleRate`.
   * Returns false only after explicit `dispose` to signal AudioWorklet termination.
   */
  public process(
    inBus: readonly (Float32Array | undefined)[],
    outL: Float32Array,
    outR: Float32Array,
    blockSize: number
  ): boolean {
    if (this.disposed) {
      outL.fill(0, 0, blockSize);
      outR.fill(0, 0, blockSize);
      return false;
    }

    if (blockSize <= 0) return true;

    const perfEnabled = this.perfTracker.isEnabled();
    const perfStartMs = perfEnabled ? this.perfTracker.now() : 0;

    try {
      if (this.simulatedErrorMessage) {
        const msg = this.simulatedErrorMessage;
        this.simulatedErrorMessage = null;
        throw new Error(msg);
      }

      const startMeters = this.transport.getPositionMeters();
      const startState = this.transport.getState();
      const secStartSnap = this.kernel.getClarionStereoDeckTransportSnapshot();
      const secStartState = secStartSnap ? secStartSnap.state : 'STOP';
      const secStartMeters = secStartSnap ? secStartSnap.positionMeters : 0;

      let capturedKernelFrames = 0;
      const chCount = this.kernel.channelCount;
      if (this.isIdentityRate) {
        this.ensureScratchCapacity(blockSize);
        for (let ch = 0; ch < chCount; ch++) {
          const src = inBus[ch];
          this.identityInScratch[ch] = src && src.length >= blockSize ? src : this.emptyIn;
        }

        this.identityOutputsTuple[0] = outL;
        this.identityOutputsTuple[1] = outR;
        this.identityBlockCtx.blockSize = blockSize;
        this.kernel.processBlock(this.identityBlockCtx);
        capturedKernelFrames = blockSize;

        if (
          !this.kernel.isFostexPhonesOff() &&
          !this.kernel.isClarionSpeakerMonitorActive() &&
          !this.kernel.getFostexX15System() &&
          this.kernel.monitoring.getMode() === 'remix' &&
          this.kernel.monitoring.getTargetPhonesLevel() <= 0.005 &&
          this.kernel.monitoring.getLastPhonesGain() <= 1e-4
        ) {
          for (let i = 0; i < blockSize; i++) {
            outL[i] += this.kernelLineOutL[i];
            outR[i] += this.kernelLineOutR[i];
          }
        }
      } else {
        // Compute exact number of 48 kHz internal samples needed for this blockSize output
        const neededInternal = this.outResamplerL.computeRequiredInputAdvance(blockSize);
        // Keep output L and R phases locked by checking R matches L (same sampleRate -> identical)
        void this.outResamplerR.computeRequiredInputAdvance(blockSize);

        this.ensureScratchCapacity(Math.max(blockSize, neededInternal + 4));

        for (let ch = 0; ch < chCount; ch++) {
          const src = inBus[ch];
          const q = this.inQueue[ch];
          let readIdx = this.inRingReadIdx[ch];
          let qCount = this.inRingCount[ch];
          // Append incoming device samples directly into circular ring without linear shifting
          if (qCount + blockSize <= INPUT_QUEUE_CAP) {
            const writeIdx = (readIdx + qCount) & INPUT_QUEUE_MASK;
            const firstLen = Math.min(blockSize, INPUT_QUEUE_CAP - writeIdx);
            if (src && src.length >= blockSize) {
              q.set(src.subarray(0, firstLen), writeIdx);
              if (firstLen < blockSize) {
                q.set(src.subarray(firstLen, blockSize), 0);
              }
            } else {
              q.fill(0, writeIdx, writeIdx + firstLen);
              if (firstLen < blockSize) {
                q.fill(0, 0, blockSize - firstLen);
              }
            }
            qCount += blockSize;
          }

          const reqIn = this.inResamplers[ch].computeRequiredInputAdvance(neededInternal);
          const pullCount = Math.min(reqIn, qCount);
          this.inResamplers[ch].processBlock(
            q,
            pullCount,
            this.resampIn[ch],
            neededInternal,
            readIdx,
            INPUT_QUEUE_MASK
          );
          readIdx = (readIdx + pullCount) & INPUT_QUEUE_MASK;
          this.inRingReadIdx[ch] = readIdx;
          this.inRingCount[ch] = qCount - pullCount;
        }

        if (neededInternal > 0) {
          this.resampBlockCtx.blockSize = neededInternal;
          this.kernel.processBlock(this.resampBlockCtx);
          capturedKernelFrames = neededInternal;
          if (
            !this.kernel.isFostexPhonesOff() &&
            !this.kernel.isClarionSpeakerMonitorActive() &&
            !this.kernel.getFostexX15System() &&
            this.kernel.monitoring.getMode() === 'remix' &&
            this.kernel.monitoring.getTargetPhonesLevel() <= 0.005 &&
            this.kernel.monitoring.getLastPhonesGain() <= 1e-4
          ) {
            for (let i = 0; i < neededInternal; i++) {
              this.kernelOutL[i] += this.kernelLineOutL[i];
              this.kernelOutR[i] += this.kernelLineOutR[i];
            }
          }
        }

        this.outResamplerL.processBlock(this.kernelOutL, neededInternal, outL, blockSize);
        this.outResamplerR.processBlock(this.kernelOutR, neededInternal, outR, blockSize);
      }

      if (this.realtimeMixdownRecording && capturedKernelFrames > 0) {
        const capL = new Float32Array(capturedKernelFrames);
        const capR = new Float32Array(capturedKernelFrames);
        capL.set(this.kernelLineOutL.subarray(0, capturedKernelFrames));
        capR.set(this.kernelLineOutR.subarray(0, capturedKernelFrames));
        this.postOutbound({
          type: 'realtimeMixdownChunk',
          left: capL,
          right: capR,
        });
      }

      // Hard NaN / runaway safety clamp at DAC boundary
      for (let i = 0; i < blockSize; i++) {
        if (!Number.isFinite(outL[i])) outL[i] = 0;
        if (!Number.isFinite(outR[i])) outR[i] = 0;
      }

      const endState = this.transport.getState();
      const recordingActiveNow =
        startState === 'RECORD' ||
        endState === 'RECORD' ||
        ((startState === 'PLAY' || endState === 'PLAY') &&
          (this.fostexAnyTrackRec || this.clarionPunchInRec || this.yamahaHotPunchRec));
      if (recordingActiveNow) {
        this.wasRecording = true;
      } else if (this.wasRecording || this.tape.hasDirtyChunks()) {
        this.wasRecording = false;
        this.flushDirtyChunks();
      }

      const secEndSnap = this.kernel.getClarionStereoDeckTransportSnapshot();
      const secEndState = secEndSnap ? secEndSnap.state : 'STOP';
      const secondaryRecNow = secStartState === 'RECORD' || secEndState === 'RECORD';
      if (secondaryRecNow) {
        this.wasSecondaryRecording = true;
      } else if (
        this.wasSecondaryRecording ||
        this.secondaryTape?.hasDirtyChunks()
      ) {
        this.wasSecondaryRecording = false;
        this.flushDirtyChunks(undefined, false, 'secondary');
      }

      this.totalDeviceSamplesProcessed += blockSize;
      if (perfEnabled) {
        const perfElapsedMs = this.perfTracker.now() - perfStartMs;
        const re = this.kernel.routingEngine;
        this.perfTracker.recordBlock(
          perfElapsedMs,
          blockSize,
          re.getVectorizedLinearChainCount(),
          re.getIdleGatedChainCount(),
          re.getActiveChainCount()
        );
      }
      this.samplesSinceLastTelemetry += blockSize;
      if (this.samplesSinceLastTelemetry >= this.telemetryIntervalSamples) {
        this.samplesSinceLastTelemetry = 0;
        const tel = this.kernel.fillTelemetrySnapshot(
          this.telemetryMsg.telemetry,
          this.offThreadSpectrumFft
        );
        const tSnap = this.transport.fillSnapshot(this.telemetryMsg.transport);
        let hasSpectrumActivity = false;
        if (this.offThreadSpectrumFft && this.spectrumWindowScratch) {
          const capState = this.kernel.captureMasterSpectrumWindow(this.spectrumWindowScratch);
          if (capState === 'active') {
            this.spectrumDecayTicksRemaining = 14;
            this.telemetryMsg.spectrumState = 'active';
            this.telemetryMsg.spectrumWindow = this.spectrumWindowScratch;
            hasSpectrumActivity = true;
          } else if (this.spectrumDecayTicksRemaining > 0) {
            this.spectrumDecayTicksRemaining -= 1;
            this.telemetryMsg.spectrumState = 'decay';
            this.telemetryMsg.spectrumWindow = undefined;
            hasSpectrumActivity = true;
          } else {
            this.telemetryMsg.spectrumState = 'silent';
            this.telemetryMsg.spectrumWindow = undefined;
          }
        } else {
          this.telemetryMsg.spectrumState = undefined;
          this.telemetryMsg.spectrumWindow = undefined;
          for (let b = 0; b < tel.masterSpectrum.length; b++) {
            if (tel.masterSpectrum[b] >= 1e-4) {
              hasSpectrumActivity = true;
              break;
            }
          }
        }
        const isStationaryState =
          tSnap.linearVelocityMetersPerSec === 0 &&
          (tSnap.state === 'STOP' ||
            tSnap.state === 'PAUSE' ||
            tSnap.state === 'RECORD_READY' ||
            tSnap.state === 'RECORD_PAUSE');
        let hasChannelMeterActivity = false;
        for (let ch = 0; ch < tel.channelMeters.length; ch++) {
          const cm = tel.channelMeters[ch];
          if (
            tel.channelOverloadLeds[ch] ||
            cm.input.vu >= 1e-6 ||
            cm.input.instant >= 1e-6 ||
            cm.input.peak >= 1e-6 ||
            cm.input.clip ||
            cm.record.vu >= 1e-6 ||
            cm.record.instant >= 1e-6 ||
            cm.record.peak >= 1e-6 ||
            cm.record.clip ||
            cm.tapePlayback.vu >= 1e-6 ||
            cm.tapePlayback.instant >= 1e-6 ||
            cm.tapePlayback.peak >= 1e-6 ||
            cm.tapePlayback.clip
          ) {
            hasChannelMeterActivity = true;
            break;
          }
        }
        const ct = tel.clarionTelemetry;
        const hasClarionActivity = Boolean(
          ct &&
            (ct.xaApcActive ||
              ct.xdRecordWaitingFlash ||
              ct.rhythmDownbeatBarLed ||
              ct.xaStereoDeckTransport?.state !== 'STOP' ||
              ct.xaStereoDeckMeters[0] >= 1e-6 ||
              ct.xaStereoDeckMeters[1] >= 1e-6 ||
              ct.xd12SegLevels[0] >= 1e-6 ||
              ct.xd12SegLevels[1] >= 1e-6 ||
              ct.xd12SegLevels[2] >= 1e-6 ||
              ct.xd12SegLevels[3] >= 1e-6)
        );
        const xt = tel.fostexX15Telemetry;
        const hasX15Activity = Boolean(
          xt &&
            (xt.feedbackLoopActive ||
              xt.channelLedLevels[0] >= 1e-6 ||
              xt.channelLedLevels[1] >= 1e-6)
        );
        const isZeroMeters =
          !hasChannelMeterActivity &&
          !hasSpectrumActivity &&
          !hasClarionActivity &&
          !hasX15Activity &&
          tel.masterLevelL < 1e-6 &&
          tel.masterLevelR < 1e-6 &&
          tel.masterMeters[0].peak < 1e-6 &&
          tel.masterMeters[1].peak < 1e-6 &&
          !tel.masterMeters[0].clip &&
          !tel.masterMeters[1].clip &&
          tel.masterPreFaderMeters[0].peak < 1e-6 &&
          tel.masterPreFaderMeters[1].peak < 1e-6 &&
          !tel.masterPreFaderMeters[0].clip &&
          !tel.masterPreFaderMeters[1].clip &&
          tel.masterInputLevelL < 1e-6 &&
          tel.masterInputLevelR < 1e-6 &&
          tel.trackLevels[0] < 1e-6 &&
          tel.trackLevels[1] < 1e-6 &&
          tel.trackLevels[2] < 1e-6 &&
          tel.trackLevels[3] < 1e-6 &&
          !tel.busOverloadL &&
          !tel.busOverloadR &&
          tel.reelTapeMeter.vu < 1e-6 &&
          tel.reelTapeMeter.instant < 1e-6 &&
          tel.reelTapeMeter.peak < 1e-6 &&
          !tel.reelTapeMeter.clip;
        const isUnchangedStationaryZero =
          !perfEnabled &&
          isStationaryState &&
          isZeroMeters &&
          this.sentIdleZeroTelemetry &&
          this.lastSentErrorCount === this.errorCount &&
          transportSnapshotsEqual(tSnap, this.lastSentIdleTransport);
        if (!isUnchangedStationaryZero) {
          if (isStationaryState && isZeroMeters && !perfEnabled) {
            this.sentIdleZeroTelemetry = true;
            copyTransportSnapshot(this.lastSentIdleTransport, tSnap);
            this.lastSentErrorCount = this.errorCount;
          } else {
            this.sentIdleZeroTelemetry = false;
          }
          this.telemetryMsg.transportSeq = this.latestTransportSeq;
          this.telemetryMsg.errorCount = this.errorCount;
          this.telemetryMsg.processedSamples = this.totalDeviceSamplesProcessed;
          this.telemetryMsg.performanceProfile = this.performanceProfile;
          this.telemetryMsg.perfStats = perfEnabled
            ? this.perfTracker.fillSnapshot(this.perfStatsScratch)
            : undefined;
          this.postOutbound(this.telemetryMsg);
        }
      }
    } catch (err) {
      this.errorCount += 1;
      outL.fill(0, 0, blockSize);
      outR.fill(0, 0, blockSize);
      this.kernel.resetAllDspStates();
      for (let i = 0; i < MAX_WORKLET_INPUT_CHANNELS; i++) this.inResamplers[i].reset();
      this.outResamplerL.reset();
      this.outResamplerR.reset();
      this.postOutbound({
        type: 'error',
        message: err instanceof Error ? err.message : 'Fallo interno en AudioWorklet DSP.',
        errorCount: this.errorCount,
        recovered: true,
      });
    }

    return true;
  }
}
