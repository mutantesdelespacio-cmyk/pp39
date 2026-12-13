// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { getDefaultParamsForRoute } from '../../dsp/effects/UniversalProcessorCatalog';
import { AudioEngine } from '../../engine/AudioEngine';
import { cloneUniversalRoutingConfig } from '../../routing/UniversalRoutingTypes';
import {
  computeLevelMatchGainDb,
  createDefaultMixdownExportConfig,
  DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
  exportMixdownFromMaster,
  formatMixdownPathPreview,
  measureStereoAudioMetrics,
  MixdownStoragePreferences,
  shouldApplyDitherForConfig,
} from '../../session/MixdownExporter';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { MixdownDialog } from '../../ui/dialogs/MixdownDialog';

function createRealtimeHarnessAudioContext() {
  let scriptNode: {
    connect: () => void;
    disconnect: () => void;
    onaudioprocess: ((ev: {
      inputBuffer: { numberOfChannels: number; getChannelData: (ch: number) => Float32Array };
      outputBuffer: { numberOfChannels: number; getChannelData: (ch: number) => Float32Array };
    }) => void) | null;
  } | null = null;
  const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
  const ctx = {
    sampleRate: 48000,
    state: 'running' as AudioContextState,
    destination: makeNode(),
    resume: async () => {},
    close: async () => {},
    createChannelMerger: () => ({ ...makeNode(), channelInterpretation: 'discrete' }),
    createGain: () => ({
      ...makeNode(),
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    }),
    createScriptProcessor: () => {
      scriptNode = { ...makeNode(), onaudioprocess: null };
      return scriptNode;
    },
  } as unknown as AudioContext;
  return {
    ctx,
    processBlocks: (blocks: number, blockSize = 1024) => {
      if (!scriptNode?.onaudioprocess) return;
      const zeroIn = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      for (let b = 0; b < blocks; b++) {
        scriptNode.onaudioprocess({
          inputBuffer: {
            numberOfChannels: 6,
            getChannelData: () => zeroIn,
          },
          outputBuffer: {
            numberOfChannels: 2,
            getChannelData: (ch) => (ch === 0 ? outL : outR),
          },
        });
      }
    },
  };
}

function bytesContainAscii(bytes: Uint8Array, ascii: string): boolean {
  const needle = new TextEncoder().encode(ascii);
  outer: for (let i = 0; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

describe('PARTE IV — Mixdown Completo (Offline, Tiempo Real, A/B, Exportación y Persistencia)', () => {
  it('1. Detecta entradas externas en vivo antes del render offline y preserva colas de reverb sin mutar la cinta', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.insertNewBlankCassette({
      label: 'Tail Test C60',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    // Importar un pulso tonal de 2.2 s (sostenido hasta el final de la cinta para evaluar la cola)
    const toneLen = Math.round(48000 * 2.2);
    const tone = new Float32Array(toneLen);
    for (let i = 0; i < toneLen; i++) {
      const attack = Math.min(1, i / 480);
      const release = i > toneLen - 2400 ? (toneLen - i) / 2400 : 1;
      tone[i] = 0.55 * attack * release * Math.sin((2 * Math.PI * 440 * i) / 48000);
    }
    engine.importFloat32ToTrack(0, tone, 48000, 'Tono 440Hz', {
      replaceFullTrack: true,
      setInputSelectTape: true,
    });

    const baselineTapeSamples = Array.from({ length: 10 }, (_, k) =>
      engine.getTapeMedium().readSample(0, k * 1000)
    );

    // Canal 2 en 'line' activo sin grabar -> debe generar advertencia offline
    const ch2 = engine.getSnapshot().session.mixer.channels[1];
    engine.updateChannel(1, { ...ch2, inputSelect: 'line', fader: 0.75, mute: false });

    const readinessWarn = engine.analyzeOfflineMixdownReadiness();
    expect(readinessWarn.ready).toBe(true);
    expect(readinessWarn.externalLiveWarnings.some((w) => w.includes('Canal 2'))).toBe(true);

    // Apagar canal 2 y configurar canal 1 en TAPE -> comparar mixdown seco vs con Studio Plate Reverb en FX1 Send/Return
    engine.updateChannel(1, { ...ch2, inputSelect: 'off', fader: 0 });
    const ch1Dry = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1Dry, inputSelect: 'tape', fader: 0.75, auxMode: 'off', auxGain: 0 });
    const dryMix = engine.renderStereoMixdown('Seco', { includeEffectTails: true });
    expect(dryMix.tailSecondsAdded).toBe(0);

    const ch1Now = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1Now, inputSelect: 'tape', fader: 0.75, auxMode: 'post', auxGain: 0.9 });

    const routing = cloneUniversalRoutingConfig(
      engine.getSnapshot().session.universalRouting!
    );
    const fx1Slot = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'studio-plate-reverb';
    fx1Slot.bypassed = false;
    fx1Slot.params = {
      ...getDefaultParamsForRoute('studio-plate-reverb', 'parallel-fx'),
      decay: 0.9,
      mix: 1.0,
    };
    const auxConn = routing.connections.find((c) => c.id === 'conn-send-machine-aux-fx1');
    if (auxConn) {
      auxConn.enabled = true;
      auxConn.params.gain = 1.0;
    }
    const fx1Ret = routing.returns.find((r) => r.id === 'return-1');
    if (fx1Ret) {
      fx1Ret.mute = false;
      fx1Ret.volume = 0.85;
    }
    engine.updateUniversalRouting(routing);

    const readinessWithRev = engine.analyzeOfflineMixdownReadiness();
    expect(readinessWithRev.activeTailSecondsEstimate).toBeGreaterThan(2.0);

    const wetMix = engine.renderStereoMixdown('Plate Reverb', {
      mixName: 'Mix B Con Reverb',
      includeEffectTails: true,
    });
    expect(wetMix.tailSecondsAdded).toBeGreaterThan(0.2);
    expect(wetMix.externalSupport.leftChannel.length).toBeGreaterThan(
      dryMix.externalSupport.leftChannel.length
    );

    // Verificar que la cinta física permaneció bit-a-bit intacta
    for (let k = 0; k < 10; k++) {
      expect(engine.getTapeMedium().readSample(0, k * 1000)).toBe(baselineTapeSamples[k]);
    }
    engine.dispose();
  }, 30000);

  it('2. Captura Mixdown en Tiempo Real con métricas completas, registra cambios en vivo y permite recall A/B no destructivo', async () => {
    const harness = createRealtimeHarnessAudioContext();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: () => harness.ctx,
    });
    engine.recallPermanentReferenceCassette('tascam-244');

    // Mix A: canales a 0.75
    for (let i = 0; i < 4; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 0.75, mute: false });
    }
    engine.setMasterFader(0.8);
    const mixA = engine.renderStereoMixdown('Studio A', {
      versionNumber: 1,
      mixName: 'Mix A Base',
      notes: 'Referencia original',
    });

    // Mix B: Guitarra/Synth más presente y Mute en Pista 1 + automatización
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    const ch3 = engine.getSnapshot().session.mixer.channels[3];
    engine.updateChannel(0, { ...ch0, mute: true });
    engine.updateChannel(3, { ...ch3, fader: 0.95 });
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('read');
    engine.upsertAutomationPoint('master:fader', 0, 0.9);

    const mixB = engine.renderStereoMixdown('Studio B', {
      versionNumber: 2,
      mixName: 'Mix B Mute+Synth',
      notes: 'P1 mute, P4 arriba',
    });

    expect(mixA.versionRecord.name).toBe('Mix A Base');
    expect(mixB.versionRecord.name).toBe('Mix B Mute+Synth');
    expect(mixA.metrics.integratedLufs).toBeGreaterThan(-65);
    expect(mixB.metrics.integratedLufs).toBeGreaterThan(-65);

    // Verificar compensación LUFS para comparación justa sin sesgo de volumen
    const compDb = computeLevelMatchGainDb(
      mixB.metrics.integratedLufs,
      mixA.metrics.integratedLufs
    );
    expect(Number.isFinite(compDb)).toBe(true);
    expect(Math.abs(compDb)).toBeLessThanOrEqual(18);

    // Realtime mixdown modificando faders/pan en vivo
    engine.setAutomationEnabled(false);
    await engine.play();
    engine.seekToMeters(0.25);
    expect(engine.startRealtimeMixdown().ok).toBe(true);
    harness.processBlocks(6, 1024);
    const rtLiveStatusMid = engine.getRealtimeMixdownStatus();
    expect(rtLiveStatusMid.recording).toBe(true);
    expect(rtLiveStatusMid.sampleCount).toBe(6 * 1024);
    expect(rtLiveStatusMid.startedAtIso).toBeTruthy();

    // Cambiar fader durante la toma en vivo
    engine.updateChannel(3, { ...engine.getSnapshot().session.mixer.channels[3], fader: 0.3, pan: -0.8 });
    harness.processBlocks(6, 1024);

    const rtDone = engine.stopRealtimeMixdown('Tiempo Real En Vivo', {
      versionNumber: 3,
      mixName: 'Mix C Tiempo Real',
    });
    expect(rtDone.ok).toBe(true);
    expect(rtDone.versionRecord).toBeDefined();
    expect(rtDone.versionRecord!.captureMode).toBe('realtime');
    expect(rtDone.versionRecord!.startedAtIso).toBeTruthy();
    expect(rtDone.versionRecord!.endedAtIso).toBeTruthy();
    expect(rtDone.versionRecord!.endMeters).toBeGreaterThanOrEqual(
      rtDone.versionRecord!.startMeters
    );
    expect(rtDone.versionRecord!.metrics.sampleCount).toBe(12 * 1024);
    expect(rtDone.versionRecord!.sampleRate).toBe(48000);
    expect(rtDone.versionRecord!.bitDepth).toBe(24);

    // Recall no destructivo de Mix A restaura mute=false, fader=0.75 y master=0.8
    const recalled = engine.applyMixdownVersionSnapshot(mixA.versionRecord);
    expect(recalled.ok).toBe(true);
    expect(engine.getSnapshot().session.mixer.channels[0].mute).toBe(false);
    expect(engine.getSnapshot().session.mixer.channels[3].fader).toBeCloseTo(0.75, 4);
    expect(engine.getSnapshot().session.mixer.masterFader).toBeCloseTo(0.8, 4);

    engine.stop();
    engine.dispose();
  }, 30000);

  it('3. Exporta WAV (16/24/32f + BWF/iXML/INFO), FLAC (16/24 + Vorbis) y MP3 (CBR/VBR + ID3v2) desde el mismo Master, con resampling, dithering, rutas y sobrescritura', async () => {
    // Generar Master estéreo 48 kHz float32 de 0.8 segundos
    const sr = 48000;
    const n = Math.round(sr * 0.8);
    const masterL = new Float32Array(n);
    const masterR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      masterL[i] = 0.42 * Math.sin((2 * Math.PI * 330 * i) / sr);
      masterR[i] = 0.38 * Math.sin((2 * Math.PI * 550 * i) / sr);
    }

    const baseMeta = {
      projectName: 'Proyecto Cuatro Pistas',
      mixName: 'Mix Master Test',
      artist: 'Banda Analógica',
      album: 'Cinta CrO2',
      versionNumber: 4,
      exportDateIso: '2026-12-13T10:00:00.000Z',
      comments: 'Exportación verificada Parte IV',
    };

    let prefs: MixdownStoragePreferences = {
      ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      defaultFolderLabel: 'Estudio CASE/Proyectos',
      lastFolderLabel: 'Estudio CASE/Proyectos',
      lastSubfolder: 'Tema 01/Mezclas',
      exportedFilesIndex: [],
    };

    // Preview de ruta con subcarpeta
    expect(
      formatMixdownPathPreview(prefs, 'Tema 01/Mezclas', 'tema-01-v4', 'wav')
    ).toBe('Estudio CASE/Proyectos/Tema 01/Mezclas/tema-01-v4.wav');

    // A) WAV 24-bit 48 kHz con BWF bext/iXML/LIST INFO
    const cfgWav24 = {
      ...createDefaultMixdownExportConfig(),
      format: 'wav' as const,
      sampleRate: 48000 as const,
      wavBitDepth: 24 as const,
      dither: true,
      metadata: baseMeta,
    };
    const resWav24 = await exportMixdownFromMaster(masterL, masterR, sr, cfgWav24, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resWav24.receipt.status).toBe('ok');
    expect(resWav24.receipt.ditherApplied).toBe(true);
    expect(resWav24.receipt.fileSizeBytes).toBeGreaterThan(n * 6);
    expect(bytesContainAscii(resWav24.bytes!, 'RIFF')).toBe(true);
    expect(bytesContainAscii(resWav24.bytes!, 'bext')).toBe(true);
    expect(bytesContainAscii(resWav24.bytes!, 'iXML')).toBe(true);
    expect(bytesContainAscii(resWav24.bytes!, 'Proyecto Cuatro Pistas')).toBe(true);
    prefs = resWav24.updatedStoragePrefs;

    // Verificar protección contra sobrescritura sin confirmación y éxito tras confirmar
    const resOverwriteBlocked = await exportMixdownFromMaster(
      masterL,
      masterR,
      sr,
      cfgWav24,
      prefs,
      {
        mixVersionId: 'ver-test',
        filenameBase: 'tema-01-v4',
        subfolder: 'Tema 01/Mezclas',
        allowOverwrite: false,
        triggerDownload: false,
      }
    );
    expect(resOverwriteBlocked.requiresOverwriteConfirm).toBe(true);
    expect(resOverwriteBlocked.receipt.status).toBe('error');

    // B) WAV 32-bit float @ 96 kHz (sin dithering automático + resampling sinc)
    const cfgWav32 = {
      ...cfgWav24,
      sampleRate: 96000 as const,
      wavBitDepth: 32 as const,
      dither: true,
    };
    expect(shouldApplyDitherForConfig(cfgWav32)).toBe(false);
    const resWav32 = await exportMixdownFromMaster(masterL, masterR, sr, cfgWav32, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4-96k',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resWav32.receipt.status).toBe('ok');
    expect(resWav32.receipt.sampleRate).toBe(96000);
    expect(resWav32.receipt.ditherApplied).toBe(false);
    expect(resWav32.receipt.metrics.sampleCount).toBe(Math.round(n * 2));
    prefs = resWav32.updatedStoragePrefs;

    // C) FLAC 24-bit compresión 7 @ 44.1 kHz (resampling + fLaC + Vorbis tags)
    const cfgFlac24 = {
      ...cfgWav24,
      format: 'flac' as const,
      sampleRate: 44100 as const,
      flacBitDepth: 24 as const,
      flacCompressionLevel: 7,
    };
    const resFlac = await exportMixdownFromMaster(masterL, masterR, sr, cfgFlac24, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resFlac.receipt.status).toBe('ok');
    expect(resFlac.receipt.format).toBe('flac');
    expect(resFlac.receipt.sampleRate).toBe(44100);
    expect(bytesContainAscii(resFlac.bytes!, 'fLaC')).toBe(true);
    expect(bytesContainAscii(resFlac.bytes!, 'ARTIST=Banda Analógica')).toBe(true);
    prefs = resFlac.updatedStoragePrefs;

    // D) MP3 CBR 320 kbps & VBR @ 48 kHz (si piden 96k se ajusta a 48k estándar MPEG-1 Layer III)
    const cfgMp3Cbr = {
      ...cfgWav24,
      format: 'mp3' as const,
      sampleRate: 96000 as const,
      mp3Mode: 'cbr' as const,
      mp3BitrateKbps: 320 as const,
    };
    const resMp3Cbr = await exportMixdownFromMaster(masterL, masterR, sr, cfgMp3Cbr, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4-cbr',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resMp3Cbr.receipt.status).toBe('ok');
    expect(resMp3Cbr.receipt.sampleRate).toBe(48000);
    expect(resMp3Cbr.receipt.mp3Mode).toBe('cbr');
    expect(resMp3Cbr.receipt.mp3BitrateKbps).toBe(320);
    expect(bytesContainAscii(resMp3Cbr.bytes!, 'ID3')).toBe(true);
    expect(bytesContainAscii(resMp3Cbr.bytes!, 'Mix Master Test')).toBe(true);

    const cfgMp3Vbr = {
      ...cfgMp3Cbr,
      sampleRate: 44100 as const,
      mp3Mode: 'vbr' as const,
      mp3VbrQuality: 1,
    };
    const resMp3Vbr = await exportMixdownFromMaster(masterL, masterR, sr, cfgMp3Vbr, prefs, {
      mixVersionId: 'ver-test',
      filenameBase: 'tema-01-v4-vbr',
      subfolder: 'Tema 01/Mezclas',
      triggerDownload: false,
    });
    expect(resMp3Vbr.receipt.status).toBe('ok');
    expect(resMp3Vbr.receipt.mp3Mode).toBe('vbr');
    expect(resMp3Vbr.receipt.mp3VbrQuality).toBe(1);

    // E) Paquete portable C.A.S.E. v2 preserva versiones completas junto a la sesión sin perder audio
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const snap = engine.getSnapshot();
    const versionToSave = {
      id: 'mix-pkg-1',
      versionNumber: 1,
      name: 'Mix A Portable',
      notes: 'Incluye receipt FLAC + WAV',
      createdAtIso: '2026-12-13T10:00:00.000Z',
      startedAtIso: '2026-12-13T09:59:50.000Z',
      endedAtIso: '2026-12-13T10:00:00.000Z',
      startMeters: 0,
      endMeters: 1.5,
      captureMode: 'offline' as const,
      machineId: 'tascam-244' as const,
      sessionId: snap.session.id,
      cassetteId: snap.cassette.id,
      cassetteLabel: snap.cassette.shellState.label,
      deviceUsed: 'Estudio C.A.S.E.',
      sampleRate: 48000,
      bitDepth: 24 as const,
      durationSeconds: n / sr,
      leftChannel: masterL,
      rightChannel: masterR,
      metrics: measureStereoAudioMetrics(masterL, masterR, sr),
      warnings: [],
      mixerSnapshot: snap.session.mixer,
      auxReturnGain: 0.75,
      auxLoopback: false,
      exports: [resWav24.receipt, resFlac.receipt],
    };

    const pkgJson = exportPortableSessionPackage(
      snap.session,
      engine.getCassetteBundle(),
      undefined,
      [versionToSave]
    );
    const parsedPkg = parsePortableSessionPackage(pkgJson);
    expect(parsedPkg.mixdownVersions?.length).toBe(1);
    expect(parsedPkg.mixdownVersions![0].name).toBe('Mix A Portable');
    expect(parsedPkg.mixdownVersions![0].exports.length).toBe(2);
    expect(parsedPkg.mixdownVersions![0].leftChannel.length).toBe(n);
    expect(parsedPkg.mixdownVersions![0].leftChannel[100]).toBeCloseTo(masterL[100], 5);

    engine.dispose();
  }, 30000);

  it('4. UI MixdownDialog renderiza advertencias externas, modo minimizar tiempo real, versiones A/B y vista previa de ruta', async () => {
    if (typeof URL.createObjectURL !== 'function') {
      URL.createObjectURL = vi.fn(() => 'blob:case-test-url');
      URL.revokeObjectURL = vi.fn();
    }
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1, inputSelect: 'line', fader: 0.75 });
    const readiness = engine.analyzeOfflineMixdownReadiness();
    const onApplySpy = vi.fn(() => ({ ok: true }));

    render(
      <MixdownDialog
        open
        hardwareConfig={engine.getSnapshot().hardwareConfig}
        sessionId={engine.getSnapshot().session.id}
        cassetteId={engine.getSnapshot().cassette.id}
        projectName="Proyecto UI"
        cassetteLabel="Cinta UI"
        onClose={() => {}}
        onAnalyzeOfflineMixdown={() => readiness}
        onRenderMixdown={(dev, opts) => engine.renderStereoMixdown(dev, opts)}
        onStartRealtimeMixdown={() => engine.startRealtimeMixdown()}
        onStopRealtimeMixdown={(dev, opts) => engine.stopRealtimeMixdown(dev, opts)}
        onApplyMixdownVersion={onApplySpy}
        onReRecordExternalToTracks={(sup, pair) => engine.importExternalMixdownToTrackPair(sup, pair)}
      />
    );

    // Advertencia de entrada externa visible
    expect(screen.getByTestId('offline-external-warnings').textContent).toContain('Canal 1');

    // Cambiar a tiempo real y verificar barra flotante no bloqueante ("Mezclar en Vivo")
    fireEvent.click(screen.getByTestId('mixdown-mode-realtime-btn'));
    fireEvent.click(screen.getByTestId('minimize-realtime-mixdown-btn'));
    expect(screen.getByTestId('realtime-mixdown-floating-bar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Expandir Mixdown' }));

    // Cambiar a Offline y exportar un mixdown
    fireEvent.click(screen.getByTestId('mixdown-mode-offline-btn'));
    fireEvent.click(screen.getByTestId('export-offline-mixdown-btn'));

    // Ir a pestaña Versiones y A/B y verificar card y botón Cargar Mezcla y Auto
    fireEvent.click(screen.getByTestId('mixdown-tab-versions'));
    await waitFor(() => {
      expect(screen.getByTestId('ab-level-match-checkbox')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Cargar Mezcla y Auto' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cargar Mezcla y Auto' }));
    expect(onApplySpy).toHaveBeenCalledTimes(1);

    // Ir a pestaña Exportar y verificar preview de ruta dinámica
    fireEvent.click(screen.getByTestId('mixdown-tab-export'));
    fireEvent.change(screen.getByTestId('mixdown-export-subfolder-input'), {
      target: { value: 'Album/Master' },
    });
    fireEvent.change(screen.getByTestId('mixdown-export-filename-input'), {
      target: { value: 'track-01-final' },
    });
    fireEvent.change(screen.getByTestId('mixdown-export-format-select'), {
      target: { value: 'flac' },
    });
    expect(screen.getByTestId('mixdown-destination-preview').textContent).toContain(
      'Album/Master/track-01-final.flac'
    );

    engine.dispose();
  }, 30000);
});
