import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium, TAPE_CHUNK_SAMPLES } from '../../cassette/Cassette';
import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import {
  restoreTapeMediumFromChunks,
  serializeTapeMediumToChunks,
  StoredCassetteBundle,
} from '../../cassette/CassetteLibrary';
import { AudioEngine } from '../../engine/AudioEngine';
import { createInitialSessionForMachine } from '../../session/Session';

function estimateFreqZeroCrossings(buf: Float32Array, start: number, len: number, sampleRate: number): number {
  let crossings = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = start + 1; i < start + len; i++) {
    if (buf[i - 1] <= 0 && buf[i] > 0) {
      const frac = -buf[i - 1] / Math.max(1e-12, buf[i] - buf[i - 1]);
      const pos = i - 1 + frac;
      if (firstIdx < 0) firstIdx = pos;
      lastIdx = pos;
      crossings++;
    }
  }
  if (crossings <= 1 || lastIdx <= firstIdx) return 0;
  return ((crossings - 1) * sampleRate) / (lastIdx - firstIdx);
}

describe('Step 4 — Remuestreo real y continuo de sesiones heredadas', () => {
  it.each([44100, 96000])(
    'remuestrea sin saltos de fase ni clics en los bordes de chunk (>384,000 muestras) desde %i Hz a 48,000 Hz',
    (sourceRate) => {
      const speed = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
      const cassette = createCassetteState({
        id: `cas-multi-${sourceRate}`,
        label: `Multi-chunk ${sourceRate}`,
        lengthCode: 'C-60',
      });
      const srcTape = new SparseTapeMedium(cassette.totalLengthMeters, speed, sourceRate);

      // Span chunks 0 -> 1 -> 2 cleanly across 192,000 and 384,000 boundaries
      const totalSrcSamples = TAPE_CHUNK_SAMPLES * 2 + 2400; // 386,400 samples
      const freqHz = 1000;
      const amp = 0.5;
      const srcWave = new Float32Array(totalSrcSamples);
      for (let i = 0; i < totalSrcSamples; i++) {
        srcWave[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sourceRate);
      }
      srcTape.writeBlock(0, 0, srcWave, totalSrcSamples);
      expect(srcTape.getAllocatedChunkIds(0)).toEqual([0, 1, 2]);

      const chunks = serializeTapeMediumToChunks(srcTape, 20, sourceRate);
      expect(chunks).toHaveLength(3);

      const restored = restoreTapeMediumFromChunks(cassette, chunks, 48000, speed, sourceRate);

      const ratio = 48000 / sourceRate;
      const b1Target = Math.round(TAPE_CHUNK_SAMPLES * ratio);
      const b2Target = Math.round(TAPE_CHUNK_SAMPLES * 2 * ratio);

      // Inspect window spanning each boundary (-120..+120 target samples) against ideal 1 kHz @ 48 kHz
      for (const center of [b1Target, b2Target]) {
        const winStart = center - 120;
        const winLen = 240;
        const out = new Float32Array(winLen);
        restored.readBlock(0, winStart, out, winLen);

        let maxPhaseAmpErr = 0;
        for (let i = 0; i < winLen; i++) {
          const targetIdx = winStart + i;
          const expected = amp * Math.sin((2 * Math.PI * freqHz * targetIdx) / 48000);
          maxPhaseAmpErr = Math.max(maxPhaseAmpErr, Math.abs(out[i] - expected));
        }
        // Without contiguous phase-locked resampling, 44.1k->48k boundary shifts ~0.41 samples -> error > 0.027
        expect(maxPhaseAmpErr).toBeLessThan(0.004);
      }
    }
  );

  it.each([
    ['teac-144', 44100],
    ['tascam-244', 96000],
  ] as const)(
    'AudioEngine.loadFullSession migra sesión heredada (%s, %i Hz + 1-7/8 ips) remuestreando a 48 kHz y preservando tono y metadatos',
    (machineId, srcRate) => {
      const speed = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
      const baseCassette = createCassetteState({
        id: `cas-leg-${machineId}`,
        label: `Legacy ${srcRate}`,
        lengthCode: 'C-60',
      });
      const srcTape = new SparseTapeMedium(85.725, speed, srcRate);

      // Write across chunk 0 -> chunk 1 boundary (192,000 +/- 3000) so resampling crosses chunk boundary
      const segStart = TAPE_CHUNK_SAMPLES - 3000;
      const segLen = 6000;
      const seg = new Float32Array(segLen);
      for (let i = 0; i < segLen; i++) {
        seg[i] = 0.4 * Math.sin((2 * Math.PI * 1000 * (segStart + i)) / srcRate);
      }
      srcTape.writeBlock(1, segStart, seg, segLen);

      const bundle: StoredCassetteBundle = {
        state: {
          ...baseCassette,
          originMachineId: machineId,
          durationMinutes: 30, // Legacy 1-7/8 ips duration metadata on 85.725 m
          totalLengthMeters: 85.725,
        },
        sampleRate: srcRate,
        chunks: serializeTapeMediumToChunks(srcTape, 20, srcRate),
        updatedAtMs: 1700000000000,
      };

      const legacySession = createInitialSessionForMachine({
        id: `sess-leg-${machineId}`,
        cassetteId: bundle.state.id,
        machineId,
        sampleRate: srcRate,
      });

      const engine = new AudioEngine(undefined, { machineId });
      engine.loadFullSession(legacySession, bundle);

      const snap = engine.getSnapshot();
      expect(snap.session.sampleRate).toBe(48000);
      expect(snap.cassette.durationMinutes).toBe(15);
      expect(snap.cassette.legacyMetadata?.originalSampleRate).toBe(srcRate);
      expect(snap.cassette.legacyMetadata?.originalDurationMinutes).toBe(30);

      // Verify Track 2 (index 1) resampled across boundary preserves exact 1000 Hz pitch at 48,000 Hz
      const boundaryTarget = Math.round(TAPE_CHUNK_SAMPLES * (48000 / srcRate));
      const checkBuf = new Float32Array(3000);
      engine.getTapeMedium().readBlock(1, boundaryTarget - 1500, checkBuf, checkBuf.length);
      const measuredHz = estimateFreqZeroCrossings(checkBuf, 200, 2600, 48000);
      expect(measuredHz).toBeGreaterThan(998);
      expect(measuredHz).toBeLessThan(1002);

      engine.dispose();
    }
  );
});
