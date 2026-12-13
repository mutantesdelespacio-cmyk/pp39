// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import {
  formatChronologicalMachineMenuLabel,
  listRegisteredMachines,
} from '../../machines/MachineRegistry';
import { createDefaultFostexX15SystemSessionExtension } from '../../session/MachineSessionExtensions';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

afterEach(() => {
  cleanup();
});

function measureRms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / n);
}

describe('Integración Completa Fostex X-15 Multitracker (1983) en C.A.S.E.', () => {
  it('1. Registra fostex-x15 en orden cronológico (1983) con 2 canales en mixer y preserva compatibilidad de demo e importación de 4 pistas', () => {
    const machines = listRegisteredMachines();
    const x15Meta = machines.find((m) => m.machineId === 'fostex-x15');
    expect(x15Meta).toBeDefined();
    expect(x15Meta!.releaseYear).toBe(1983);
    expect(formatChronologicalMachineMenuLabel(x15Meta!)).toBe('Fostex X-15 (1983)');

    const engine = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    const snap = engine.getSnapshot();
    expect(snap.hardwareConfig.identity.machineId).toBe('fostex-x15');
    // Mixer con 2 canales físicos (A y B), cassette con 4 pistas independientes
    expect(snap.session.mixer.channels).toHaveLength(2);
    expect(snap.session.tracks).toHaveLength(4);
    expect(snap.hardwareConfig.tapeSpeed.nominalSpeedIps).toBeCloseTo(1.875, 4);

    // Importar audio directamente en pistas 3 y 4 (índices 2 y 3) NO corrompe el arreglo de 2 canales A/B
    const tone = new Float32Array(2048);
    for (let i = 0; i < tone.length; i++) {
      tone[i] = 0.08 * Math.sin((2 * Math.PI * 520 * i) / PROJECT_SAMPLE_RATE);
    }
    engine.importFloat32ToTrack(2, tone, PROJECT_SAMPLE_RATE, 'pista3.wav', {
      replaceFullTrack: true,
    });
    engine.importFloat32ToTrack(3, tone, PROJECT_SAMPLE_RATE, 'pista4.wav', {
      replaceFullTrack: true,
    });

    const afterImport = engine.getSnapshot();
    expect(afterImport.session.mixer.channels).toHaveLength(2);
    expect(afterImport.session.tracks[2].recordings.length).toBeGreaterThan(0);
    expect(afterImport.session.tracks[3].recordings.length).toBeGreaterThan(0);

    engine.dispose();
  }, 30000);

  it('2. Permite grabación interna REMIX (ping-pong) sin micrófono, bounceTracks 4×2 y mixdown estéreo offline', async () => {
    let workletCore: WorkletProcessorCore | null = null;
    const mockNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    const fakeCtx = {
      sampleRate: PROJECT_SAMPLE_RATE,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: { addModule: vi.fn(async () => {}) },
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      createChannelMerger: vi.fn(() => mockNode()),
      createGain: vi.fn(() => mockNode()),
      createScriptProcessor: vi.fn(() => mockNode()),
    };
    const engine = new AudioEngine(undefined, {
      machineId: 'fostex-x15',
      createAudioContext: () => fakeCtx as unknown as AudioContext,
      createWorkletNode: () => {
        const node = {
          port: {
            onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
            postMessage: (data: unknown) => workletCore?.handleMessage(data),
          },
          onprocessorerror: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        workletCore = new WorkletProcessorCore(
          PROJECT_SAMPLE_RATE,
          (outbound) => {
            node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
          },
          undefined,
          'fostex-x15'
        );
        return node as unknown as AudioWorkletNode;
      },
      workletModuleUrl: '/mock/worklet.js',
    });

    const sr = PROJECT_SAMPLE_RATE;
    const toneA = new Float32Array(sr * 0.25);
    const toneB = new Float32Array(sr * 0.25);
    for (let i = 0; i < toneA.length; i++) {
      toneA[i] = 0.08 * Math.sin((2 * Math.PI * 330 * i) / sr);
      toneB[i] = 0.08 * Math.sin((2 * Math.PI * 495 * i) / sr);
    }
    engine.importFloat32ToTrack(0, toneA, sr, 'tr1.wav', { replaceFullTrack: true });
    engine.importFloat32ToTrack(1, toneB, sr, 'tr2.wav', { replaceFullTrack: true });

    // Armar grabación REMIX en Canal A -> Pista 3 sin micrófono externo
    engine.updateFostexX15Extension((prev) => ({
      ...prev,
      channels: [
        { ...prev.channels[0], inputSelect: 'remix', recAssign: 3, fader: 0.75 },
        { ...prev.channels[1], inputSelect: 'line', recAssign: 'safe' },
      ],
      monmix: [
        { trackNumber: 1, gain: 0.8, pan: -1 },
        { trackNumber: 2, gain: 0.8, pan: -1 },
        { trackNumber: 3, gain: 0, pan: 0 },
        { trackNumber: 4, gain: 0, pan: 0 },
      ],
    }));

    const recStart = await engine.startOrPunchInRecord();
    expect(recStart.ok).toBe(true);
    engine.stop();

    // Dejar libre la pista destino 3 (índice 2) tras la grabación de prueba / demo antes del bounce
    engine.getTapeMedium().eraseRange(2, 0, engine.getTapeMedium().totalSamplesPerTrack, 0);
    engine.getTapeMedium().eraseRange(3, 0, engine.getTapeMedium().totalSamplesPerTrack, 0);
    engine.getSnapshot().session.tracks[2].recordings = [];
    engine.getSnapshot().session.tracks[3].recordings = [];

    // Bounce guiado MONMIX -> REMIX hacia Pista 3 (índice 2)
    const bounceRes = engine.bounceTracks([0, 1], 2);
    expect(bounceRes.ok).toBe(true);
    expect(engine.getSnapshot().session.tracks[2].recordings.length).toBeGreaterThan(0);

    // Exportar mixdown estéreo offline (forzando recAssign safe internamente para no mutear pistas)
    const mixRes = engine.renderStereoMixdown('Fostex X-15 Mixdown Test');
    expect(mixRes.wavBlob.size).toBeGreaterThan(44);
    expect(mixRes.externalSupport.leftChannel.length).toBeGreaterThan(0);
    expect(measureRms(mixRes.externalSupport.leftChannel, Math.floor(sr * 0.05))).toBeGreaterThan(0.001);

    engine.dispose();
  }, 30000);

  it('3. WorkletProcessorCore y Serialización Portable preservan extensión Fostex X-15 (A/B, MONMIX, Dolby B, PHONES, Pitch)', () => {
    const outbound: unknown[] = [];
    const core = new WorkletProcessorCore(
      PROJECT_SAMPLE_RATE,
      (msg) => outbound.push(msg),
      undefined,
      'fostex-x15'
    );

    const ext = createDefaultFostexX15SystemSessionExtension();
    ext.dolbyBEnabled = false;
    ext.phonesLevel = 0.42;
    ext.pitchFraction = -0.1;
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'mic', trimDb: 28, bassDb: 6, trebleDb: -4, recAssign: 3 };
    ext.monmix[1] = { trackNumber: 2, gain: 0.88, pan: -0.75 };

    core.handleMessage({ type: 'fostexX15Extension', extension: ext });
    core.handleMessage({ type: 'record' });

    const inA = new Float32Array(128).fill(0.02);
    const inB = new Float32Array(128).fill(0);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    core.process([inA, inB], outL, outR, 128);

    const engine = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    engine.updateFostexX15Extension(ext);
    const json = exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle());
    const parsed = parsePortableSessionPackage(json);

    const fresh = new AudioEngine();
    fresh.loadFullSession(parsed.session, parsed.cassette);
    const restored = fresh.getFostexX15Extension();
    expect(fresh.getSnapshot().hardwareConfig.identity.machineId).toBe('fostex-x15');
    expect(restored.dolbyBEnabled).toBe(false);
    expect(restored.phonesLevel).toBeCloseTo(0.42, 4);
    expect(restored.pitchFraction).toBeCloseTo(-0.1, 4);
    expect(restored.channels[0].recAssign).toBe(3);
    expect(restored.channels[0].bassDb).toBe(6);
    expect(restored.monmix[1].gain).toBeCloseTo(0.88, 4);
    expect(restored.monmix[1].pan).toBeCloseTo(-0.75, 4);

    engine.dispose();
    fresh.dispose();
  }, 30000);

  it('4. Interfaz UI FostexX15ConsoleView en App permite cambiar a X-15, operar controles 4×2, Dolby B y muestra alerta de realimentación Ping-Pong', () => {
    render(React.createElement(App));

    const switcher = screen.getByTestId('machine-switcher-select') as HTMLSelectElement;
    act(() => {
      fireEvent.change(switcher, { target: { value: 'fostex-x15' } });
    });

    expect(screen.getByTestId('active-session-machine-label').textContent).toBe('Fostex X-15 (1983)');
    expect(screen.getByTestId('fostex-x15-console-view')).toBeTruthy();
    expect(screen.getByTestId('x15-dual-led-meter')).toBeTruthy();
    expect(screen.getByTestId('x15-red-cassette-door')).toBeTruthy();

    // No hay advertencia de feedback por defecto
    expect(screen.queryByTestId('x15-feedback-warning')).toBeNull();

    // Activar REMIX en Canal A + REC TRACK 1 (con MONMIX 1 abierto por defecto) -> aparece alerta de realimentación real
    act(() => {
      fireEvent.click(screen.getByTestId('x15-ch-A-input-remix'));
      fireEvent.click(screen.getByTestId('x15-rec-A-1'));
    });

    expect(screen.getByTestId('x15-feedback-warning')).toBeTruthy();

    // Pulsar botón rápido para poner MONMIX de pista destino en 0 -> desaparece el lazo de realimentación
    act(() => {
      fireEvent.click(screen.getByTestId('x15-zero-feedback-monmix-btn'));
    });
    expect(screen.queryByTestId('x15-feedback-warning')).toBeNull();

    // Conmutar Dolby B (LA2730)
    const dolbyBtn = screen.getByTestId('x15-dolby-b-toggle');
    expect(dolbyBtn.textContent).toContain('ON');
    act(() => {
      fireEvent.click(dolbyBtn);
    });
    expect(dolbyBtn.textContent).toContain('OFF');
  }, 30000);
});
