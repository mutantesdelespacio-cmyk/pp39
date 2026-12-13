import { TAPE_PROFILES, TapeFormulationId } from '../dsp/tape/TapeProfiles';
import type { NoiseReductionSystemType, PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import {
  CassetteFormatId,
  CassetteLengthCode,
  getCassetteDurationMinutesAt244Speed,
  getCassetteDurationMinutesForFormat,
  getCassetteFormatSpec,
  getCassettePhysicalLengthMeters,
  getCassettePhysicalLengthMetersForFormat,
  getPhysicalTapeGeometry,
  PhysicalTapeGeometrySpec,
  PhysicalTrackGeometry,
} from './CassetteFormat';

export interface MagneticState {
  coercivityRetention: number; // 1.0 = fresh
  cumulativeWritePasses: number;
  cumulativeErasePasses: number;
}

export interface MechanicalState {
  frictionCoefficient: number;
  cumulativeShuttleMeters: number;
  tensionAnomalies: number;
}

export interface ChemicalState {
  storageYears: number;
  ambientTempC: number;
  relativeHumidityPct: number;
  binderIntegrity: number; // 1.0 = pristine
}

export interface ShellState {
  housingIntact: boolean;
  guideRollersSmooth: boolean;
  label: string;
  /** Lengüeta física de protección contra borrado/grabación (tab roto = solo lectura). */
  writeProtected?: boolean;
}

export interface TapeDefect {
  id: string;
  position: number; // physical tape position in meters
  length: number; // physical defect length in meters
  type:
    | 'dropout-brief'
    | 'hf-partial-loss'
    | 'severe-loss'
    | 'crease'
    | 'edge-damage'
    | 'contact-issue'
    | 'localized-wear';
  severity: number; // 0..1
  affectedTracks: number[]; // 1..N
}

export interface Generation {
  id: string;
  sourceCassetteId: string;
  targetCassetteId: string;
  sourceMachineId: string;
  targetMachineId: string;
  speedIps: number;
  formulationId: string;
  levelDb: number;
  dbxEnabled: boolean;
  calibrationNote: string;
  dateIso: string;
  generationNumber: number;
}

export interface TransferProvenanceRecord {
  readonly id: string;
  readonly timestampIso: string;
  readonly procedure:
    | 'line-outs-direct'
    | 'stereo-master-out'
    | 'compatible-tape-dub'
    | 'individual-track-transfer'
    | 'permanent-reference-copy';
  readonly sourceCassetteId: string;
  readonly sourceMachineId: string;
  readonly targetMachineId: string;
  readonly trackMapping: ReadonlyArray<{ sourceTrack: number; targetTrack: number }>;
  readonly speedRatioApplied: number;
  readonly notes: string;
}

export interface CassetteHistoryEntry {
  id: string;
  timestampIso: string;
  kind:
    | 'created'
    | 'recorded'
    | 'erased'
    | 'bounced'
    | 'transport-anomaly'
    | 'aged'
    | 'transferred'
    | 'edited';
  description: string;
  tracks?: number[];
  startMeters?: number;
  endMeters?: number;
}

export interface CassetteHistory {
  entries: CassetteHistoryEntry[];
}

export interface RecordedPhysicalTrackInfo {
  readonly trackNumber: number;
  readonly instrumentLabel: string;
  readonly centerMm: number;
  readonly widthMm: number;
  readonly direction: 'forward' | 'reverse';
}

export interface CassetteState {
  id: string;
  format: CassetteFormatId;
  formulationId: TapeFormulationId;
  lengthCode: CassetteLengthCode;
  durationMinutes: number;
  totalLengthMeters: number;
  originMachineId: string;
  currentPositionMeters: number;
  /** Physical footprint recorded onto this tape medium (preserved across machines). */
  referenceMaterialId?: string;
  recordedSpeedIps?: number;
  recordedSpeedMetersPerSec?: number;
  recordedOrientation?: 'unidirectional-forward' | 'bidirectional';
  recordedPhysicalDistribution?: readonly RecordedPhysicalTrackInfo[];
  recordedNrSystem?: NoiseReductionSystemType;
  recordedEqMicroseconds?: number;
  recordedAzimuthDeg?: number;
  recordedTrackCount?: number;
  recordedFormulationId?: TapeFormulationId;
  recordedBiasTrim?: number;
  recordedCalibrationTrimDb?: number;
  sourceMachineLabel?: string;
  isPermanentReference?: boolean;
  transferHistory?: TransferProvenanceRecord[];
  magneticState: MagneticState;
  mechanicalState: MechanicalState;
  chemicalState: ChemicalState;
  shellState: ShellState;
  defects: TapeDefect[];
  generations: Generation[];
  history: CassetteHistory;
  legacyMetadata?: {
    originalDurationMinutes?: number;
    originalTotalLengthMeters?: number;
    originalSampleRate?: number;
    migratedAtIso?: string;
    note?: string;
  };
}

export const TAPE_CHUNK_SAMPLES = 48000 * 4; // 4-second sparse blocks at 48 kHz
export const MAX_SPARSE_TAPE_TRACKS = 16;

export interface DirtyTapeChunkRange {
  trackIndex: number;
  chunkId: number;
  minOffset: number;
  maxOffset: number;
  cleared: boolean;
}

/**
 * Sparse N-track physical tape buffer supporting 2-track stereo cassettes,
 * 4-track Portastudio cassettes, and 12-track Akai MK20 cartridges without
 * pre-allocating unused memory or allocating during DSP audio loops.
 */
export class SparseTapeMedium {
  public readonly trackCount: number;
  public readonly sampleRate: number;
  private readonly chunks: Array<Map<number, Float32Array>>;
  private readonly dirtyMaps: Array<Map<number, DirtyTapeChunkRange>>;
  private readonly lastDirtyChunkId: Int32Array;
  private readonly lastDirtyEntry: Array<DirtyTapeChunkRange | null>;
  private dirtyTrackingPaused = false;

  public readonly totalSamplesPerTrack: number;

  constructor(
    totalLengthMeters: number,
    nominalSpeedMetersPerSec: number,
    sampleRate: number,
    trackCount = 4
  ) {
    this.trackCount = Math.max(1, Math.min(MAX_SPARSE_TAPE_TRACKS, Math.floor(trackCount || 4)));
    this.sampleRate = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
    this.chunks = Array.from({ length: this.trackCount }, () => new Map<number, Float32Array>());
    this.dirtyMaps = Array.from(
      { length: this.trackCount },
      () => new Map<number, DirtyTapeChunkRange>()
    );
    this.lastDirtyChunkId = new Int32Array(this.trackCount);
    this.lastDirtyChunkId.fill(-1);
    this.lastDirtyEntry = new Array<DirtyTapeChunkRange | null>(this.trackCount).fill(null);

    const totalSeconds = totalLengthMeters / Math.max(1e-6, nominalSpeedMetersPerSec);
    this.totalSamplesPerTrack = Math.floor(totalSeconds * this.sampleRate);
  }

  public setDirtyTrackingPaused(paused: boolean): void {
    this.dirtyTrackingPaused = paused;
  }

  public clearDirtyTracking(): void {
    for (let t = 0; t < this.trackCount; t++) {
      this.dirtyMaps[t].clear();
      this.lastDirtyChunkId[t] = -1;
      this.lastDirtyEntry[t] = null;
    }
  }

  public hasDirtyChunks(): boolean {
    for (let t = 0; t < this.trackCount; t++) {
      if (this.dirtyMaps[t].size > 0) return true;
    }
    return false;
  }

  public drainDirtyRanges(
    out: DirtyTapeChunkRange[] = [],
    maxTrackCount = this.trackCount
  ): DirtyTapeChunkRange[] {
    const limit = Math.min(this.trackCount, Math.max(0, maxTrackCount));
    for (let t = 0; t < limit; t++) {
      const map = this.dirtyMaps[t];
      if (map.size === 0) continue;
      for (const entry of map.values()) {
        out.push(entry);
      }
      map.clear();
      this.lastDirtyChunkId[t] = -1;
      this.lastDirtyEntry[t] = null;
    }
    return out;
  }

  private recordDirtyRange(
    trackIndex: number,
    chunkId: number,
    offset: number,
    length: number,
    cleared: boolean
  ): void {
    if (this.dirtyTrackingPaused || length <= 0 || trackIndex < 0 || trackIndex >= this.trackCount) {
      return;
    }
    const cached =
      this.lastDirtyChunkId[trackIndex] === chunkId ? this.lastDirtyEntry[trackIndex] : null;
    if (cached) {
      if (cleared) {
        cached.minOffset = 0;
        cached.maxOffset = TAPE_CHUNK_SAMPLES;
        cached.cleared = true;
      } else if (cached.cleared) {
        cached.minOffset = 0;
        cached.maxOffset = TAPE_CHUNK_SAMPLES;
        cached.cleared = false;
      } else {
        if (offset < cached.minOffset) cached.minOffset = offset;
        const endOff = offset + length;
        if (endOff > cached.maxOffset) cached.maxOffset = endOff;
      }
      return;
    }
    const map = this.dirtyMaps[trackIndex];
    let entry = map.get(chunkId);
    if (!entry) {
      entry = {
        trackIndex,
        chunkId,
        minOffset: cleared ? 0 : offset,
        maxOffset: cleared ? TAPE_CHUNK_SAMPLES : offset + length,
        cleared,
      };
      map.set(chunkId, entry);
    } else if (cleared) {
      entry.minOffset = 0;
      entry.maxOffset = TAPE_CHUNK_SAMPLES;
      entry.cleared = true;
    } else if (entry.cleared) {
      entry.minOffset = 0;
      entry.maxOffset = TAPE_CHUNK_SAMPLES;
      entry.cleared = false;
    } else {
      if (offset < entry.minOffset) entry.minOffset = offset;
      const endOff = offset + length;
      if (endOff > entry.maxOffset) entry.maxOffset = endOff;
    }
    this.lastDirtyChunkId[trackIndex] = chunkId;
    this.lastDirtyEntry[trackIndex] = entry;
  }

  public readSample(trackIndex: number, sampleIndex: number): number {
    if (
      trackIndex < 0 ||
      trackIndex >= this.trackCount ||
      sampleIndex < 0 ||
      sampleIndex >= this.totalSamplesPerTrack
    ) {
      return 0;
    }
    const chunkId = Math.floor(sampleIndex / TAPE_CHUNK_SAMPLES);
    const chunk = this.chunks[trackIndex].get(chunkId);
    if (!chunk) return 0;
    return chunk[sampleIndex - chunkId * TAPE_CHUNK_SAMPLES];
  }

  public readBlock(
    trackIndex: number,
    startSample: number,
    target: Float32Array,
    count: number = target.length
  ): void {
    if (!Number.isFinite(count) || count <= 0) return;
    const maxCount = Math.min(Math.floor(count), target.length);
    if (maxCount <= 0) return;

    const map = trackIndex >= 0 && trackIndex < this.trackCount ? this.chunks[trackIndex] : undefined;
    if (!map || !Number.isFinite(startSample)) {
      target.fill(0, 0, maxCount);
      return;
    }

    let pos = 0;
    let cur = Math.floor(startSample);

    if (cur < 0) {
      const leadZero = Math.min(maxCount, -cur);
      target.fill(0, 0, leadZero);
      pos += leadZero;
      cur += leadZero;
    }

    const total = this.totalSamplesPerTrack;
    while (pos < maxCount && cur < total) {
      const chunkId = Math.floor(cur / TAPE_CHUNK_SAMPLES);
      const offsetInChunk = cur - chunkId * TAPE_CHUNK_SAMPLES;
      const sliceLen = Math.min(
        maxCount - pos,
        TAPE_CHUNK_SAMPLES - offsetInChunk,
        total - cur
      );
      const chunk = map.get(chunkId);
      if (chunk) {
        target.set(chunk.subarray(offsetInChunk, offsetInChunk + sliceLen), pos);
      } else {
        target.fill(0, pos, pos + sliceLen);
      }
      pos += sliceLen;
      cur += sliceLen;
    }

    if (pos < maxCount) {
      target.fill(0, pos, maxCount);
    }
  }

  public writeSample(trackIndex: number, sampleIndex: number, value: number): void {
    if (
      trackIndex < 0 ||
      trackIndex >= this.trackCount ||
      sampleIndex < 0 ||
      sampleIndex >= this.totalSamplesPerTrack
    ) {
      return;
    }
    const chunkId = Math.floor(sampleIndex / TAPE_CHUNK_SAMPLES);
    let chunk = this.chunks[trackIndex].get(chunkId);
    if (!chunk) {
      if (value === 0) return;
      chunk = new Float32Array(TAPE_CHUNK_SAMPLES);
      this.chunks[trackIndex].set(chunkId, chunk);
    }
    const offsetInChunk = sampleIndex - chunkId * TAPE_CHUNK_SAMPLES;
    chunk[offsetInChunk] = value;
    this.recordDirtyRange(trackIndex, chunkId, offsetInChunk, 1, false);
  }

  public writeBlock(
    trackIndex: number,
    startSample: number,
    source: Float32Array,
    count: number = source.length
  ): void {
    if (
      !Number.isFinite(startSample) ||
      !Number.isFinite(count) ||
      count <= 0 ||
      trackIndex < 0 ||
      trackIndex >= this.trackCount
    ) {
      return;
    }
    const map = this.chunks[trackIndex];
    const maxCount = Math.min(Math.floor(count), source.length);
    if (maxCount <= 0) return;

    let srcPos = 0;
    let cur = Math.floor(startSample);

    if (cur < 0) {
      const skip = Math.min(maxCount, -cur);
      srcPos += skip;
      cur += skip;
    }

    const total = this.totalSamplesPerTrack;
    while (srcPos < maxCount && cur < total) {
      const chunkId = Math.floor(cur / TAPE_CHUNK_SAMPLES);
      const offsetInChunk = cur - chunkId * TAPE_CHUNK_SAMPLES;
      const sliceLen = Math.min(
        maxCount - srcPos,
        TAPE_CHUNK_SAMPLES - offsetInChunk,
        total - cur
      );
      let chunk = map.get(chunkId);
      if (!chunk) {
        let hasNonZero = false;
        const end = srcPos + sliceLen;
        for (let i = srcPos; i < end; i++) {
          if (source[i] !== 0) {
            hasNonZero = true;
            break;
          }
        }
        if (!hasNonZero) {
          srcPos += sliceLen;
          cur += sliceLen;
          continue;
        }
        chunk = new Float32Array(TAPE_CHUNK_SAMPLES);
        map.set(chunkId, chunk);
      }
      chunk.set(source.subarray(srcPos, srcPos + sliceLen), offsetInChunk);
      this.recordDirtyRange(trackIndex, chunkId, offsetInChunk, sliceLen, false);
      srcPos += sliceLen;
      cur += sliceLen;
    }
  }

  /**
   * Imports an exclusively owned chunk buffer (e.g. decoded from persistence or
   * transferred from AudioWorklet). Adopts full aligned chunks without extra copies
   * when the slot is unallocated, falling back to writeBlock for partial/existing chunks.
   */
  public writeOwnedChunk(trackIndex: number, chunkId: number, data: Float32Array): void {
    if (
      trackIndex < 0 ||
      trackIndex >= this.trackCount ||
      !Number.isInteger(chunkId) ||
      chunkId < 0 ||
      data.length === 0
    ) {
      return;
    }
    const baseSample = chunkId * TAPE_CHUNK_SAMPLES;
    const total = this.totalSamplesPerTrack;
    if (baseSample >= total) return;

    const map = this.chunks[trackIndex];
    if (
      !map.has(chunkId) &&
      data.length === TAPE_CHUNK_SAMPLES &&
      baseSample + TAPE_CHUNK_SAMPLES <= total &&
      data.byteOffset === 0 &&
      data.buffer.byteLength === TAPE_CHUNK_SAMPLES * Float32Array.BYTES_PER_ELEMENT
    ) {
      for (let i = 0; i < TAPE_CHUNK_SAMPLES; i++) {
        if (data[i] !== 0) {
          map.set(chunkId, data);
          this.recordDirtyRange(trackIndex, chunkId, 0, TAPE_CHUNK_SAMPLES, false);
          return;
        }
      }
      return;
    }

    this.writeBlock(trackIndex, baseSample, data, Math.min(data.length, total - baseSample));
  }

  public eraseRange(trackIndex: number, startSample: number, endSample: number, residualAttenuation = 0): void {
    if (trackIndex < 0 || trackIndex >= this.trackCount) return;
    const s0 = Math.max(0, Math.floor(startSample));
    const s1 = Math.min(this.totalSamplesPerTrack, Math.floor(endSample));
    if (s1 <= s0) return;

    const map = this.chunks[trackIndex];
    let cur = s0;
    while (cur < s1) {
      const chunkId = Math.floor(cur / TAPE_CHUNK_SAMPLES);
      const offset = cur - chunkId * TAPE_CHUNK_SAMPLES;
      const sliceLen = Math.min(s1 - cur, TAPE_CHUNK_SAMPLES - offset);
      const chunk = map.get(chunkId);
      if (!chunk) {
        cur += sliceLen;
        continue;
      }
      if (residualAttenuation === 0) {
        if (offset === 0 && sliceLen === TAPE_CHUNK_SAMPLES) {
          map.delete(chunkId);
          this.recordDirtyRange(trackIndex, chunkId, 0, TAPE_CHUNK_SAMPLES, true);
        } else {
          chunk.fill(0, offset, offset + sliceLen);
          this.recordDirtyRange(trackIndex, chunkId, offset, sliceLen, false);
        }
      } else {
        const end = offset + sliceLen;
        for (let i = offset; i < end; i++) {
          chunk[i] *= residualAttenuation;
        }
        this.recordDirtyRange(trackIndex, chunkId, offset, sliceLen, false);
      }
      cur += sliceLen;
    }
  }

  public clear(): void {
    for (let t = 0; t < this.trackCount; t++) {
      if (!this.dirtyTrackingPaused && this.chunks[t].size > 0) {
        for (const chunkId of this.chunks[t].keys()) {
          this.recordDirtyRange(t, chunkId, 0, TAPE_CHUNK_SAMPLES, true);
        }
      }
      this.chunks[t].clear();
    }
  }

  public getAllocatedChunkCount(trackIndex: number): number {
    return this.chunks[trackIndex]?.size ?? 0;
  }

  public getAllocatedChunkIds(trackIndex: number): number[] {
    const map = this.chunks[trackIndex];
    if (!map) return [];
    return Array.from(map.keys()).sort((a, b) => a - b);
  }
}

export function createCassetteState(params: {
  id: string;
  label: string;
  formulationId?: CassetteState['formulationId'];
  lengthCode?: CassetteLengthCode;
  formatId?: CassetteFormatId;
  hardwareConfig?: PortastudioHardwareConfig;
}): CassetteState {
  const hw = params.hardwareConfig;
  const formatId =
    params.formatId ?? (hw ? hw.cassette.defaultFormatSpec.formatId : 'tascam-244-special-4-track');
  const formatSpec = params.formatId ? getCassetteFormatSpec(params.formatId) : hw?.cassette.defaultFormatSpec;
  const geom = getPhysicalTapeGeometry(formatId);
  const lengthCode = params.lengthCode ?? hw?.cassette.defaultLengthCode ?? 'C-60';
  const durationMinutes = formatSpec
    ? getCassetteDurationMinutesForFormat(lengthCode, formatSpec)
    : getCassetteDurationMinutesAt244Speed(lengthCode);
  const totalLengthMeters = formatSpec
    ? getCassettePhysicalLengthMetersForFormat(lengthCode, formatSpec)
    : getCassettePhysicalLengthMeters(lengthCode);
  const originMachineId = hw ? hw.identity.machineId : 'tascam-244';
  const machineLabel = hw ? hw.identity.shortName : 'CATSAM 244';
  const defaultFormulation =
    params.formulationId ?? hw?.cassette.recommendedFormulations[0] ?? 'tdk-sa';

  const resolvedTrackCount = formatSpec ? formatSpec.trackCount : geom.physicalAudioTrackCount;
  const resolvedUnidirectional = formatSpec ? formatSpec.unidirectional : geom.unidirectional;
  const recordedPhysicalDistribution: RecordedPhysicalTrackInfo[] = geom.transverseTracks
    .filter((t) => t.role === 'audio' && t.logicalTrackIndex >= 0 && t.logicalTrackIndex < resolvedTrackCount)
    .map((t) => ({
      trackNumber: t.trackNumber,
      instrumentLabel: t.label,
      centerMm: t.centerMm,
      widthMm: t.widthMm,
      direction: t.direction,
    }));

  return {
    id: params.id,
    format: formatId,
    formulationId: defaultFormulation,
    lengthCode,
    durationMinutes,
    totalLengthMeters,
    originMachineId,
    currentPositionMeters: 0,
    recordedSpeedIps: hw ? hw.tapeSpeed.nominalSpeedIps : geom.nominalSpeedIps,
    recordedSpeedMetersPerSec: formatSpec ? formatSpec.nominalSpeedMetersPerSec : geom.nominalSpeedCmPerSec / 100,
    recordedOrientation: resolvedUnidirectional ? 'unidirectional-forward' : 'bidirectional',
    recordedPhysicalDistribution,
    recordedNrSystem: hw
      ? hw.noiseReduction.system === 'dbx-type-ii' && !hw.noiseReduction.enabledByDefault
        ? 'none'
        : hw.noiseReduction.system
      : geom.defaultNrExpectation,
    recordedEqMicroseconds: hw ? hw.heads.tapeEqMicroseconds.value : geom.nominalEqMicroseconds,
    recordedAzimuthDeg: 0,
    recordedTrackCount: resolvedTrackCount,
    recordedFormulationId: defaultFormulation,
    recordedBiasTrim: TAPE_PROFILES[defaultFormulation]?.optimalBias.value ?? 0.5,
    recordedCalibrationTrimDb: 0,
    sourceMachineLabel: machineLabel,
    magneticState: {
      coercivityRetention: 1.0,
      cumulativeWritePasses: 0,
      cumulativeErasePasses: 0,
    },
    mechanicalState: {
      frictionCoefficient: 1.0,
      cumulativeShuttleMeters: 0,
      tensionAnomalies: 0,
    },
    chemicalState: {
      storageYears: 0,
      ambientTempC: 21,
      relativeHumidityPct: 45,
      binderIntegrity: 1.0,
    },
    shellState: {
      housingIntact: true,
      guideRollersSmooth: true,
      label: params.label,
      writeProtected: false,
    },
    defects: [],
    generations: [],
    history: {
      entries: [
        {
          id: `hist-init-${Date.now()}`,
          timestampIso: new Date().toISOString(),
          kind: 'created',
          description: `${geom.mediumLabel} ${lengthCode} (${defaultFormulation}) creado para ${machineLabel}.`,
        },
      ],
    },
  };
}

export interface TapeMediumPhysicalSpec {
  readonly id: string;
  readonly formatId: CassetteFormatId;
  readonly mediumLabel: string;
  readonly tapeWidthMm: number;
  readonly physicalTrackCount: number;
  readonly totalMagneticTracks: number;
  readonly transverseGeometry: readonly PhysicalTrackGeometry[];
  readonly supportedSpeedsIps: readonly number[];
  readonly recordedSpeedIps: number;
  readonly totalLengthMeters: number;
  readonly nominalDurationMinutes: number;
  readonly formulationId: TapeFormulationId;
  readonly iecType: PhysicalTapeGeometrySpec['iecType'];
  readonly biasNominal: number;
  readonly recordedBiasTrim: number;
  readonly recordEqMicroseconds: number;
  readonly playbackEqMicroseconds: number;
  readonly compatibleNrSystems: readonly NoiseReductionSystemType[];
  readonly recordedNrSystem: NoiseReductionSystemType;
  readonly calibrationTrimDb: number;
  readonly writeProtected: boolean;
  readonly conservationScore: number;
  readonly estimatedNoiseFloorDbfs: number;
  readonly estimatedWowFlutterPercent: number;
  readonly saturationBehavior: {
    readonly mol315HzOver0VuDb: number;
    readonly sol10kHzOver0VuDb: number;
    readonly thdDriveCoeff: number;
    readonly coercivityRetention: number;
  };
  readonly usageAndWear: {
    readonly writePasses: number;
    readonly erasePasses: number;
    readonly shuttleMeters: number;
    readonly frictionCoefficient: number;
    readonly tensionAnomalies: number;
    readonly binderIntegrity: number;
    readonly storageYears: number;
    readonly defectCount: number;
  };
  readonly recordingHistoryCount: number;
}

export function computeCassetteAdditionalWowFlutterPercent(cassette: CassetteState): number {
  const friction = Math.max(0.8, cassette.mechanicalState?.frictionCoefficient ?? 1.0);
  const frictionPenalty = Math.max(0, friction - 1.0) * 0.14;
  const rollerPenalty = cassette.shellState?.guideRollersSmooth === false ? 0.045 : 0;
  const anomalyPenalty = Math.min(0.12, (cassette.mechanicalState?.tensionAnomalies ?? 0) * 0.025);
  const housingPenalty = cassette.shellState?.housingIntact === false ? 0.05 : 0;
  return Math.min(0.35, frictionPenalty + rollerPenalty + anomalyPenalty + housingPenalty);
}

/**
 * Devuelve una descripción completa e independiente de cualquier máquina del soporte físico.
 */
export function getTapeMediumPhysicalSpec(cassette: CassetteState): TapeMediumPhysicalSpec {
  const geom = getPhysicalTapeGeometry(cassette.format);
  const profile = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];
  const coercivity = Math.max(0.25, Math.min(1.0, cassette.magneticState?.coercivityRetention ?? 1.0));
  const binder = Math.max(0.25, Math.min(1.0, cassette.chemicalState?.binderIntegrity ?? 1.0));
  const friction = Math.max(0.8, cassette.mechanicalState?.frictionCoefficient ?? 1.0);
  const additionalWowFlutter = computeCassetteAdditionalWowFlutterPercent(cassette);
  const conservationScore = Math.max(
    0.1,
    Math.min(1.0, coercivity * 0.4 + binder * 0.4 + Math.max(0.4, 1.5 - friction * 0.5) * 0.2)
  );
  const wearNoisePenaltyDb = (1 - coercivity) * 8 + (1 - binder) * 5;
  const estimatedNoiseFloorDbfs =
    20 * Math.log10(Math.max(1e-7, profile.noiseFloorInternal.value / 0.1)) + wearNoisePenaltyDb;

  return {
    id: cassette.id,
    formatId: cassette.format,
    mediumLabel: geom.mediumLabel,
    tapeWidthMm: geom.tapeWidthMm,
    physicalTrackCount: cassette.recordedTrackCount ?? geom.physicalAudioTrackCount,
    totalMagneticTracks: geom.totalMagneticTracks,
    transverseGeometry: geom.transverseTracks,
    supportedSpeedsIps: geom.supportedSpeedsIps,
    recordedSpeedIps: cassette.recordedSpeedIps ?? geom.nominalSpeedIps,
    totalLengthMeters: cassette.totalLengthMeters,
    nominalDurationMinutes: cassette.durationMinutes,
    formulationId: cassette.formulationId,
    iecType: geom.iecType,
    biasNominal: profile.optimalBias.value,
    recordedBiasTrim: cassette.recordedBiasTrim ?? profile.optimalBias.value,
    recordEqMicroseconds: cassette.recordedEqMicroseconds ?? profile.tapeEqMicroseconds,
    playbackEqMicroseconds: profile.tapeEqMicroseconds,
    compatibleNrSystems: geom.compatibleNrSystems,
    recordedNrSystem: cassette.recordedNrSystem ?? geom.defaultNrExpectation,
    calibrationTrimDb: cassette.recordedCalibrationTrimDb ?? 0,
    writeProtected: Boolean(cassette.shellState?.writeProtected || cassette.isPermanentReference),
    conservationScore,
    estimatedNoiseFloorDbfs,
    estimatedWowFlutterPercent: geom.intrinsicWowFlutterPercent + additionalWowFlutter,
    saturationBehavior: {
      mol315HzOver0VuDb: profile.mol315HzOver0VuDb.value,
      sol10kHzOver0VuDb: profile.sol10kHzOver0VuDb.value,
      thdDriveCoeff: profile.thdDriveCoeff.value,
      coercivityRetention: coercivity,
    },
    usageAndWear: {
      writePasses: cassette.magneticState?.cumulativeWritePasses ?? 0,
      erasePasses: cassette.magneticState?.cumulativeErasePasses ?? 0,
      shuttleMeters: cassette.mechanicalState?.cumulativeShuttleMeters ?? 0,
      frictionCoefficient: friction,
      tensionAnomalies: cassette.mechanicalState?.tensionAnomalies ?? 0,
      binderIntegrity: binder,
      storageYears: cassette.chemicalState?.storageYears ?? 0,
      defectCount: cassette.defects.length,
    },
    recordingHistoryCount: cassette.history?.entries.length ?? 0,
  };
}

