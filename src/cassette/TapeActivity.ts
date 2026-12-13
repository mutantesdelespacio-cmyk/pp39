import { nominalSecondsToMeters } from './TapePosition';
import { SparseTapeMedium, TAPE_CHUNK_SAMPLES } from './Cassette';
import type { TrackState } from '../session/Track';

export interface TapeSignalSegment {
  startMeters: number;
  endMeters: number;
  peak: number;
  generation: number;
}

export type TrackSignalActivityTuple = [
  TapeSignalSegment[],
  TapeSignalSegment[],
  TapeSignalSegment[],
  TapeSignalSegment[],
];

export const EMPTY_TRACK_SIGNAL_ACTIVITY: TrackSignalActivityTuple = [[], [], [], []];

// 25 ms @ 48 kHz (exact divisor of TAPE_CHUNK_SAMPLES = 192000 -> 160 windows per chunk)
const WINDOW_SAMPLES_48K = 1200;
const RMS_ACTIVITY_THRESHOLD = 0.0018;
const PEAK_ACTIVITY_THRESHOLD = 0.0045;

export interface AnalyzeTapeActivityParams {
  tape: SparseTapeMedium;
  nominalSpeedMetersPerSec: number;
  sampleRate: number;
  tracks?: readonly TrackState[];
}

function resolveRegionGeneration(
  startMeters: number,
  endMeters: number,
  track: TrackState | undefined
): number {
  if (!track || track.recordings.length === 0) return 1;
  let maxGen = 1;
  for (let i = 0; i < track.recordings.length; i++) {
    const r = track.recordings[i];
    if (r.endPosition >= startMeters && r.startPosition <= endMeters && r.generation > maxGen) {
      maxGen = r.generation;
    }
  }
  return maxGen;
}

/**
 * Computes real time-domain signal activity segments across all 4 tracks from the
 * actual samples stored in SparseTapeMedium. Silent gaps and empty tracks emit
 * zero segments so the timeline remains strictly neutral wherever no audio exists.
 */
export function analyzeTapeSignalActivity(
  params: AnalyzeTapeActivityParams
): TrackSignalActivityTuple {
  const { tape, nominalSpeedMetersPerSec, sampleRate, tracks } = params;
  const safeRate = Math.max(8000, sampleRate || 48000);
  const windowSamples = Math.max(
    256,
    Math.round((WINDOW_SAMPLES_48K * safeRate) / 48000)
  );
  const chunkReadBuf = new Float32Array(TAPE_CHUNK_SAMPLES);
  const result: TrackSignalActivityTuple = [[], [], [], []];

  for (let t = 0; t < 4; t++) {
    const chunkIds = tape.getAllocatedChunkIds(t);
    if (chunkIds.length === 0) continue;

    const trackMeta = tracks?.[t];
    const segs: TapeSignalSegment[] = [];
    let activeStartSample = -1;
    let activeEndSample = -1;
    let activePeak = 0;

    const flushSegment = () => {
      if (activeStartSample < 0 || activeEndSample <= activeStartSample) return;
      const startMeters = nominalSecondsToMeters(
        activeStartSample / safeRate,
        nominalSpeedMetersPerSec
      );
      const endMeters = nominalSecondsToMeters(
        activeEndSample / safeRate,
        nominalSpeedMetersPerSec
      );
      if (endMeters > startMeters) {
        const generation = resolveRegionGeneration(startMeters, endMeters, trackMeta);
        const last = segs[segs.length - 1];
        // Merge contiguous or sub-window touching segments of the same generation
        if (last && last.generation === generation && startMeters - last.endMeters <= 1e-5) {
          last.endMeters = endMeters;
          if (activePeak > last.peak) last.peak = activePeak;
        } else {
          segs.push({
            startMeters,
            endMeters,
            peak: activePeak,
            generation,
          });
        }
      }
      activeStartSample = -1;
      activeEndSample = -1;
      activePeak = 0;
    };

    for (let cIdx = 0; cIdx < chunkIds.length; cIdx++) {
      const chunkId = chunkIds[cIdx];
      const chunkBaseSample = chunkId * TAPE_CHUNK_SAMPLES;
      const chunkLen = Math.min(TAPE_CHUNK_SAMPLES, tape.totalSamplesPerTrack - chunkBaseSample);
      if (chunkLen <= 0) continue;

      // Check gap between previous active chunk and non-adjacent chunk
      if (activeStartSample >= 0 && chunkBaseSample > activeEndSample) {
        flushSegment();
      }

      tape.readBlock(t, chunkBaseSample, chunkReadBuf, chunkLen);

      for (let off = 0; off < chunkLen; off += windowSamples) {
        const winEnd = Math.min(chunkLen, off + windowSamples);
        const winLen = winEnd - off;
        let sumSq = 0;
        let peak = 0;
        for (let i = off; i < winEnd; i++) {
          const v = chunkReadBuf[i];
          const av = v < 0 ? -v : v;
          if (av > peak) peak = av;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, winLen));
        const hasSignal = rms >= RMS_ACTIVITY_THRESHOLD || peak >= PEAK_ACTIVITY_THRESHOLD;

        if (hasSignal) {
          const absStart = chunkBaseSample + off;
          const absEnd = chunkBaseSample + winEnd;
          if (activeStartSample < 0) {
            activeStartSample = absStart;
            activeEndSample = absEnd;
            activePeak = peak;
          } else {
            activeEndSample = absEnd;
            if (peak > activePeak) activePeak = peak;
          }
        } else {
          flushSegment();
        }
      }
    }

    flushSegment();
    result[t] = segs;
  }

  return result;
}
