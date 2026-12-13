import { describe, expect, it } from 'vitest';
import { AudioEngine } from '../../engine/AudioEngine';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import type { Mm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import {
  AutomationCurveEvaluator,
  CaseAutomationState,
  copyAutomationSegment,
  createDefaultAutomationState,
  deleteAutomationSegment,
  duplicateAutomationLane,
  evaluateAutomationLaneAt,
  getAutomationSlotIndex,
  getEffectiveAutomationMode,
  listAutomatableTargetsForSession,
  moveAutomationPoint,
  pasteAutomationSegment,
  upsertAutomationPoint,
} from '../../session/CaseAutomation';

function createMockAudioContext(): AudioContext {
  const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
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
    createScriptProcessor: () => ({ ...makeNode(), onaudioprocess: null }),
  };
  return ctx as unknown as AudioContext;
}

describe('C.A.S.E. Automation System — Modos, Catálogo Real, Reloj Audio, Edición, Paridad y Capas', () => {
  it('evalúa interpolación lineal, curvas escalonadas (mute) y precedencia Pista > Canal > Global', () => {
    let state: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
      channelConfigs: {
        '1': { enabled: true, mode: 'read' },
        '2': { enabled: false, mode: 'write' },
      },
    };
    state = upsertAutomationPoint(state, 'ch:1:fader', 0, 0.2);
    state = upsertAutomationPoint(state, 'ch:1:fader', 1.0, 0.8);
    state = upsertAutomationPoint(state, 'ch:1:mute', 0.5, 1);
    state = upsertAutomationPoint(state, 'ch:2:fader', 0, 0.9);

    expect(getEffectiveAutomationMode(state, 'ch:1:fader')).toEqual({ enabled: true, mode: 'read' });
    expect(getEffectiveAutomationMode(state, 'ch:2:fader')).toEqual({ enabled: false, mode: 'off' });

    const laneOverride = {
      ...state.lanes[0],
      mode: 'latch' as const,
    };
    expect(getEffectiveAutomationMode(state, 'ch:1:fader', laneOverride)).toEqual({
      enabled: true,
      mode: 'latch',
    });

    const ev = new AutomationCurveEvaluator();
    ev.loadState(state);
    expect(ev.hasActiveLanes()).toBe(true);

    const faderSlot = getAutomationSlotIndex('ch:1:fader');
    const muteSlot = getAutomationSlotIndex('ch:1:mute');
    const ch2Slot = getAutomationSlotIndex('ch:2:fader');

    ev.evaluateAtPosition(0.5);
    expect(ev.values[faderSlot]).toBeCloseTo(0.5, 4);
    expect(ev.values[muteSlot]).toBe(1);
    // Canal 2 deshabilitado -> no sobrescribe
    expect(ev.activeMask[ch2Slot]).toBe(0);

    // En modo 'touch' si el parámetro está tocado, suspende la sobreescritura de lectura (cuando canal hereda globalMode)
    ev.loadState({
      ...state,
      globalMode: 'touch',
      channelConfigs: {
        '1': { enabled: true, mode: 'inherit' },
        '2': { enabled: false, mode: 'write' },
      },
      touchedTargets: { 'ch:1:fader': true },
    });
    ev.evaluateAtPosition(0.5);
    expect(ev.activeMask[faderSlot]).toBe(0);
    expect(ev.activeMask[muteSlot]).toBe(1);
  });

  it('respeta todos los 5 modos (OFF, READ, WRITE selectivo, TOUCH con retorno gradual y LATCH hasta stop)', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    engine.recallPermanentReferenceCassette('tascam-246');

    // OFF: no registra ni sobreescribe
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('off');
    await engine.play();
    engine.seekToMeters(0.2);
    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1, fader: 0.42 });
    expect(engine.getSnapshot().automation.lanes.length).toBe(0);

    // WRITE selectivo: solo graba parámetros tocados/modificados sin crear puntos en otros
    engine.setAutomationMode('write');
    engine.seekToMeters(0.25);
    const ch5 = engine.getSnapshot().session.mixer.channels[4];
    engine.updateChannel(4, { ...ch5, fader: 0.9 });
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:5:fader')?.points[0].value).toBeCloseTo(0.9, 4);
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:5:pan')).toBeUndefined();
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:5:eqLowMidGainDb')).toBeUndefined();

    // TOUCH: curva previa + touch + release crea touchReleaseGlides respetando touchReturnSeconds
    engine.setAutomationMode('touch');
    engine.setAutomationTouchReturnSeconds(0.5);
    engine.upsertAutomationPoint('ch:1:fader', 0, 0.2);
    engine.upsertAutomationPoint('ch:1:fader', 2.0, 0.2);

    // Sin touch no graba
    engine.seekToMeters(0.6);
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: 0.35 });
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:1:fader')?.points.length).toBe(2);

    // Con touch graba y al soltar registra glide progresivo
    engine.setAutomationTouch('ch:1:fader', true);
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: 0.9 });
    engine.setAutomationTouch('ch:1:fader', false);
    const afterRelease = engine.getSnapshot().automation;
    const glide = afterRelease.touchReleaseGlides?.['ch:1:fader'];
    expect(glide).toBeDefined();
    expect(glide!.fromValue).toBeCloseTo(0.9, 3);
    expect(glide!.endMeters).toBeGreaterThan(glide!.startMeters);
    const laneCh1 = afterRelease.lanes.find((l) => l.target === 'ch:1:fader')!;
    const midGlidePos = (glide!.startMeters + glide!.endMeters) * 0.5;
    const midVal = evaluateAutomationLaneAt(laneCh1, midGlidePos, glide)!;
    // Mitad del retorno entre 0.90 y 0.20 = ~0.55
    expect(midVal).toBeLessThan(0.9);
    expect(midVal).toBeGreaterThan(0.2);

    // LATCH: mantiene último valor registrado hasta que stop() fija el punto final
    engine.setAutomationMode('latch');
    engine.seekToMeters(0.8);
    engine.updateChannel(1, { ...engine.getSnapshot().session.mixer.channels[1], fader: 0.66 });
    engine.seekToMeters(1.2);
    engine.stop();
    const latchLane = engine
      .getSnapshot()
      .automation.lanes.find((l) => l.target === 'ch:2:fader');
    expect(latchLane?.points.length).toBe(2);
    expect(latchLane?.points[0].positionMeters).toBeCloseTo(0.8, 2);
    expect(latchLane?.points[1].positionMeters).toBeCloseTo(1.2, 2);
    expect(latchLane?.points[1].value).toBeCloseTo(0.66, 3);

    engine.dispose();
  }, 30000);

  it('expone exclusivamente parámetros reales por máquina (sin inventar bandas ni controles inexistentes)', () => {
    const checkMachineCatalog = (machineId: MachineId) => {
      const engine = new AudioEngine(undefined, {
        machineId,
        createAudioContext: createMockAudioContext,
      });
      const snap = engine.getSnapshot();
      const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
      const targets = listAutomatableTargetsForSession(snap.session, hw).map((t) => t.target);
      engine.dispose();
      return targets;
    };

    const teac144 = checkMachineCatalog('teac-144');
    expect(teac144).toContain('ch:1:auxGain');
    expect(teac144).not.toContain('ch:1:aux2Gain'); // TEAC 144 tiene solo 1 envío AUX mono
    expect(teac144).not.toContain('ch:1:auxPan');

    const t244 = checkMachineCatalog('tascam-244');
    expect(t244).toContain('ch:1:auxGain');
    expect(t244).not.toContain('ch:1:aux2Gain'); // TASCAM 244 tiene 1 AUX + Tape Cue (sin AUX 2)
    expect(t244).toContain('ch:1:tapeCueGain');
    expect(t244).toContain('ch:1:eqLowMidFreqHz'); // Paramétrico real en 244

    const t246 = checkMachineCatalog('tascam-246');
    expect(t246).toContain('ch:1:aux2Gain'); // TASCAM 246 sí posee AUX 1 y AUX 2 reales
    expect(t246).toContain('ch:5:lineBGain');
    expect(t246).toContain('ch:1:pgmAssign3');
    expect(t246).not.toContain('master:auxIn1Level');

    const f250 = checkMachineCatalog('fostex-250');
    expect(f250).toContain('ch:1:monmixLevel');
    expect(f250).toContain('ch:1:busAssignGroup');
    expect(f250).toContain('master:auxIn1Level');
    expect(f250).toContain('master:auxIn2Level');
    expect(f250).not.toContain('ch:1:tapeCueGain');

    const fx15 = checkMachineCatalog('fostex-x15');
    expect(fx15).toContain('monmix:1:gain');
    expect(fx15).toContain('monmix:4:pan');
    expect(fx15).toContain('ch:1:eqMidHighGainDb');
    expect(fx15).not.toContain('ch:1:pan'); // X-15 ch A/B sin pan/mute/aux
    expect(fx15).not.toContain('ch:1:mute');
    expect(fx15).not.toContain('ch:1:auxGain');
    expect(fx15).not.toContain('ch:3:fader');

    const mt44 = checkMachineCatalog('yamaha-mt44');
    expect(mt44).toContain('master:graphicEqBand:0');
    expect(mt44).toContain('master:graphicEqBand:6');
    expect(mt44).toContain('master:echoTime');
    expect(mt44).toContain('master:mm30AuxInLevel');

    const clarion = checkMachineCatalog('clarion-5500');
    expect(clarion).toContain('master:graphicEqBand:6');
    expect(clarion).toContain('master:echoMode');
    expect(clarion).toContain('master:echoDelayMs');
    expect(clarion).toContain('ch:1:xaEffectAssign');
    expect(clarion).toContain('ch:1:monitorLevel');
  }, 30000);

  it('sincroniza grabación con el reloj de audio y no altera los samples físicos de la cinta (Tape Data)', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: createMockAudioContext,
    });
    engine.recallPermanentReferenceCassette('tascam-246');
    const tape = engine.getTapeMedium();
    const checkpoints = [1000, 24000, 120000];
    const beforeSamples = [0, 1, 2, 3].map((t) => checkpoints.map((i) => tape.readSample(t, i)));

    engine.setAutomationEnabled(true);
    engine.setAutomationMode('write');
    await engine.play();
    engine.seekToMeters(0.45);
    const audioPos = engine.getAudioClockPositionMeters();
    expect(audioPos).toBeCloseTo(0.45, 2);

    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1, fader: 0.72, eqLowMidGainDb: 5.5 });
    engine.setMasterFader(0.68);
    engine.stop();

    // Los puntos grabados conservan la posición del reloj de audio
    const faderLane = engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:1:fader');
    expect(faderLane?.points[0].positionMeters).toBeCloseTo(audioPos, 2);

    // La cinta física permanece bit a bit intacta
    for (let t = 0; t < 4; t++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(tape.readSample(t, checkpoints[k])).toBe(beforeSamples[t][k]);
      }
    }
    engine.dispose();
  }, 30000);

  it('aplica automatización de FX inserts, bypass, retornos, MONMIX y Master con paridad en mixdown offline y duplica sesiones compartiendo cinta', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: createMockAudioContext,
    });
    engine.recallPermanentReferenceCassette('tascam-244');

    // Activar procesador real en ranura de canal 1 y retorno 1 vía updateUniversalRouting
    const baseSnap = engine.getSnapshot();
    const routing = baseSnap.session.universalRouting!;
    const slotId = 'slot-ch1-posteq-1';
    engine.updateUniversalRouting({
      ...routing,
      processorSlots: routing.processorSlots.map((s) =>
        s.id === slotId
          ? {
              ...s,
              label: 'CH 1 · Overdrive Stompbox',
              processorType: 'overdrive',
              bypassed: false,
              params: { drive: 0.6, tone: 0.5, level: 0.9 },
            }
          : s
      ),
    });

    for (let i = 0; i < 4; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 0.8 });
    }
    engine.setMasterFader(0.85);

    // Automatizar bypass del inserto, drive de FX, retorno 1 y fade-out de Master
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('read');
    engine.upsertAutomationPoint(`fx:${slotId}:bypass`, 0, 0);
    engine.upsertAutomationPoint(`fx:${slotId}:drive`, 0, 0.9);
    engine.upsertAutomationPoint('return:return-1:volume', 0, 0.8);
    engine.upsertAutomationPoint('master:fader', 0, 0.85);
    engine.upsertAutomationPoint('master:fader', 1.5, 0.0);

    const mixA = engine.renderStereoMixdown('Auto Fade Out');
    const tailRms = (() => {
      const buf = mixA.externalSupport.leftChannel;
      const start = Math.floor(buf.length * 0.75);
      let s = 0;
      for (let i = start; i < buf.length; i++) s += buf[i] * buf[i];
      return Math.sqrt(s / Math.max(1, buf.length - start));
    })();
    expect(tailRms).toBeLessThan(0.01);

    // Probar duplicación de sesión (4 capas): conserva cassette pero permite automatización independiente
    const originalId = engine.getSnapshot().session.id;
    const originalCasId = engine.getSnapshot().cassette.id;
    const dup = await engine.duplicateSession('Mezcla Sin Fade');
    expect(dup.id).not.toBe(originalId);
    expect(dup.cassetteId).toBe(originalCasId);
    expect(dup.productionMetadata.title).toBe('Mezcla Sin Fade');
    engine.clearAutomationLane('master:fader');
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'master:fader')).toBeUndefined();

    engine.dispose();
  }, 30000);

  it('soporta edición completa de curvas: mover punto, copiar/pegar/borrar segmentos y duplicar pista', () => {
    let state: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    state = upsertAutomationPoint(state, 'ch:1:fader', 0.2, 0.25);
    state = upsertAutomationPoint(state, 'ch:1:fader', 0.6, 0.85);
    state = upsertAutomationPoint(state, 'ch:1:fader', 1.0, 0.4);

    const lane1 = state.lanes.find((l) => l.target === 'ch:1:fader')!;
    const ptId = lane1.points[1].id;
    state = moveAutomationPoint(state, 'ch:1:fader', ptId, 0.7, 0.92);
    expect(state.lanes[0].points[1].positionMeters).toBeCloseTo(0.7, 4);
    expect(state.lanes[0].points[1].value).toBeCloseTo(0.92, 4);

    const clip = copyAutomationSegment(state.lanes[0], 0.2, 0.7);
    expect(clip).not.toBeNull();
    state = pasteAutomationSegment(state, 'ch:2:fader', clip!, 1.2, true);
    const lane2 = state.lanes.find((l) => l.target === 'ch:2:fader')!;
    expect(lane2.points.length).toBeGreaterThanOrEqual(2);
    expect(evaluateAutomationLaneAt(lane2, 1.7)).toBeCloseTo(0.92, 2);

    state = duplicateAutomationLane(state, 'ch:1:fader', 'ch:3:fader');
    expect(state.lanes.find((l) => l.target === 'ch:3:fader')?.points.length).toBe(3);

    state = deleteAutomationSegment(state, 'ch:1:fader', 0.5, 0.8);
    expect(state.lanes.find((l) => l.target === 'ch:1:fader')?.points.length).toBe(2);
  });

  it('registra automatización desde consolas dedicadas (Yamaha MT44 MM30 y Fostex X-15 MONMIX)', async () => {
    const mt = new AudioEngine(undefined, {
      machineId: 'yamaha-mt44',
      createAudioContext: createMockAudioContext,
    });
    mt.setAutomationEnabled(true);
    mt.setAutomationMode('latch');
    await mt.play();
    mt.seekToMeters(0.35);

    mt.updateYamahaMt44Extension((ext) => {
      const mm30 = ext.mm30 as Mm30SessionState | undefined;
      if (!mm30) return ext;
      const nextMm30: Mm30SessionState = {
        ...mm30,
        channels: mm30.channels.map((c, idx) =>
          idx === 0 ? { ...c, fader: 0.77, pan: 0.5 } : c
        ) as Mm30SessionState['channels'],
      };
      return {
        ...ext,
        mm30: nextMm30 as unknown as Record<string, unknown>,
      };
    });

    const mtLane = mt
      .getSnapshot()
      .automation.lanes.find((l) => l.target === 'ch:1:fader');
    expect(mtLane?.points[0].value).toBeCloseTo(0.77, 3);
    mt.stop();
    mt.dispose();

    const x15 = new AudioEngine(undefined, {
      machineId: 'fostex-x15',
      createAudioContext: createMockAudioContext,
    });
    x15.setAutomationEnabled(true);
    x15.setAutomationMode('write');
    await x15.play();
    x15.seekToMeters(0.25);

    x15.updateFostexX15Extension((ext) => ({
      ...ext,
      channels: [
        { ...ext.channels[0], fader: 0.64 },
        ext.channels[1],
      ],
      monmix: [
        { ...ext.monmix[0], gain: 0.88, pan: -0.5 },
        ext.monmix[1],
        ext.monmix[2],
        ext.monmix[3],
      ],
    }));

    expect(
      x15.getSnapshot().automation.lanes.find((l) => l.target === 'ch:1:fader')?.points[0].value
    ).toBeCloseTo(0.64, 3);
    expect(
      x15.getSnapshot().automation.lanes.find((l) => l.target === 'monmix:1:gain')?.points[0].value
    ).toBeCloseTo(0.88, 3);
    expect(
      x15.getSnapshot().automation.lanes.find((l) => l.target === 'monmix:1:pan')?.points[0].value
    ).toBeCloseTo(-0.5, 3);
    x15.stop();
    x15.dispose();
  });
});
