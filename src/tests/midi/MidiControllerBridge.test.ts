import { describe, expect, it, vi } from 'vitest';
import { CaseMidiControllerBridge, CaseMidiEngineActions } from '../../midi/MidiControllerBridge';

function createMockActions() {
  const chState = Array.from({ length: 6 }, () => ({
    fader: 0,
    pan: 0,
    mute: false,
    solo: false,
    auxGain: 0,
    aux2Gain: 0,
    trimDb: 0,
    eqLowMidGainDb: 0,
    eqMidHighGainDb: 0,
    recArmed: false,
  }));

  const actions: CaseMidiEngineActions = {
    getChannelCount: () => chState.length,
    getChannelState: (idx) => chState[idx] ?? null,
    setChannelFader: vi.fn((idx, v) => {
      chState[idx].fader = v;
    }),
    setChannelPan: vi.fn((idx, v) => {
      chState[idx].pan = v;
    }),
    setChannelMute: vi.fn((idx, m) => {
      chState[idx].mute = m;
    }),
    setChannelSolo: vi.fn((idx, s) => {
      chState[idx].solo = s;
    }),
    setChannelAux1: vi.fn((idx, v) => {
      chState[idx].auxGain = v;
    }),
    setChannelAux2: vi.fn((idx, v) => {
      chState[idx].aux2Gain = v;
    }),
    setChannelTrimDb: vi.fn((idx, v) => {
      chState[idx].trimDb = v;
    }),
    setChannelEqLowGainDb: vi.fn((idx, v) => {
      chState[idx].eqLowMidGainDb = v;
    }),
    setChannelEqHighGainDb: vi.fn((idx, v) => {
      chState[idx].eqMidHighGainDb = v;
    }),
    toggleChannelRecArm: vi.fn((idx) => {
      chState[idx].recArmed = !chState[idx].recArmed;
    }),
    setMasterFader: vi.fn(),
    setAuxReturnGain: vi.fn(),
    setPhonesLevel: vi.fn(),
    setAutomationTouch: vi.fn(),
    toggleAutomationEnabled: vi.fn(),
    cycleAutomationMode: vi.fn(),
    play: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    rewind: vi.fn(),
    fastForward: vi.fn(),
    zeroReturn: vi.fn(),
    startRecord: vi.fn(),
    togglePunch: vi.fn(),
  };

  return { actions, chState };
}

describe('CaseMidiControllerBridge — Arquitectura MIDI preparada para Portastudios', () => {
  it('mapea CC estándar de Portastudio: faders, pan center-detent, mute, master, pedal punch CC64 y transporte', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    // CC 16 (CH 1 Fader) = 127 -> 1.0
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 127]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(1, 3);

    // CC 22 (CH 1 Pan) = 64 -> center 0
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 22, 64]))).toBe(true);
    expect(chState[0].pan).toBe(0);

    // CC 28 (CH 1 Mute) = 127 -> toggle true
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 28, 127]))).toBe(true);
    expect(chState[0].mute).toBe(true);

    // CC 7 (Master) = 64 -> ~0.504
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 7, 64]))).toBe(true);
    expect(actions.setMasterFader).toHaveBeenCalledTimes(1);

    // CC 64 (Sustain pedal Punch In/Out) = 127 -> togglePunch
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 64, 127]))).toBe(true);
    expect(actions.togglePunch).toHaveBeenCalledTimes(1);

    // CC 109 (Automation toggle)
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 109, 127]))).toBe(true);
    expect(actions.toggleAutomationEnabled).toHaveBeenCalledTimes(1);
  });

  it('procesa mensajes MMC SysEx de transporte y notas Touch-Fader de automatización', () => {
    const { actions } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    // MMC Play (0x02), Stop (0x01), Rec Strobe (0x06)
    expect(bridge.handleMidiMessage(new Uint8Array([0xf0, 0x7f, 0x7f, 0x06, 0x02, 0xf7]))).toBe(true);
    expect(actions.play).toHaveBeenCalledTimes(1);

    expect(bridge.handleMidiMessage(new Uint8Array([0xf0, 0x7f, 0x7f, 0x06, 0x01, 0xf7]))).toBe(true);
    expect(actions.stop).toHaveBeenCalledTimes(1);

    expect(bridge.handleMidiMessage(new Uint8Array([0xf0, 0x7f, 0x7f, 0x06, 0x06, 0xf7]))).toBe(true);
    expect(actions.startRecord).toHaveBeenCalledTimes(1);

    // Touch fader Note 104 ON / OFF
    expect(bridge.handleMidiMessage(new Uint8Array([0x90, 104, 127]))).toBe(true);
    expect(actions.setAutomationTouch).toHaveBeenCalledWith('ch:1:fader', true);
    expect(bridge.handleMidiMessage(new Uint8Array([0x80, 104, 0]))).toBe(true);
    expect(actions.setAutomationTouch).toHaveBeenCalledWith('ch:1:fader', false);
  });

  it('soporta MIDI Learn para reasignar CC y restablecimiento al mapa clásico', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    bridge.setLearnTarget('ch:2:fader');
    expect(bridge.getStatus().learnTarget).toBe('ch:2:fader');

    // Enviar CC 77 mientras aprende -> asigna ch:2:fader a CC 77
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 77, 100]))).toBe(true);
    expect(bridge.getStatus().learnTarget).toBeNull();

    // Ahora CC 77 mueve el fader 2
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 77, 127]))).toBe(true);
    expect(chState[1].fader).toBeCloseTo(1, 3);

    bridge.resetDefaultMappings();
    expect(bridge.getStatus().mappings.some((m) => m.cc === 17 && m.target === 'ch:2:fader')).toBe(true);
  });
});
