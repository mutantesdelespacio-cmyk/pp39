import {
  type AutomationMode,
  type AutomationTargetKey,
  describeAutomationTarget,
  type ListedAutomationTarget,
} from '../session/CaseAutomation';

export type CaseMidiChannelControlParam =
  | 'fader'
  | 'pan'
  | 'mute'
  | 'solo'
  | 'auxGain'
  | 'aux2Gain'
  | 'trim'
  | 'eqLowMidGainDb'
  | 'eqMidHighGainDb'
  | 'recArmed';

export type CaseMidiControlTarget =
  | 'transport:play'
  | 'transport:stop'
  | 'transport:pause'
  | 'transport:rewind'
  | 'transport:fast-forward'
  | 'transport:zero-return'
  | 'transport:record'
  | 'transport:punch'
  | 'master:fader'
  | 'auxReturn:gain'
  | 'phones:level'
  | 'automation:toggle-enabled'
  | 'automation:cycle-mode'
  | `automation:mode:${AutomationMode}`
  | 'channel:select-prev'
  | 'channel:select-next'
  | `channel:select:${number}`
  | 'bank:prev'
  | 'bank:next'
  | `selected-ch:${CaseMidiChannelControlParam}`
  | `bank-ch:${number}:${CaseMidiChannelControlParam}`
  | `ch:${number}:${CaseMidiChannelControlParam}`
  | `param:${AutomationTargetKey}`;

export type CaseMidiMessageType = 'cc' | 'note' | 'pitch-bend';

export type CaseMidiCcEncoding =
  | 'absolute'
  | 'relative-twos-comp'
  | 'relative-binary-offset'
  | 'relative-sign-bit';

export type CaseMidiCalibrationCurve =
  | 'linear'
  | 'logarithmic'
  | 'exponential'
  | 'center-detent';

export type CaseMidiTakeoverMode = 'immediate' | 'pickup';

export type CaseMidiValueResolution = '7bit' | '14bit';

export interface CaseMidiCalibrationConfig {
  /** Lower physical travel threshold in [0..1] mapped to output minNormalized (dead-bottom trim). */
  readonly inputMin?: number;
  /** Upper physical travel threshold in [0..1] mapped to output maxNormalized (dead-top trim). */
  readonly inputMax?: number;
  /** Output lower bound in [0..1] (e.g. clamp fader floor). */
  readonly minNormalized?: number;
  /** Output upper bound in [0..1] (e.g. limit max level). */
  readonly maxNormalized?: number;
  /** Symmetric deadzone width around 0.5 center in [0..0.25]. */
  readonly centerDeadzone?: number;
  /** Reverse control polarity (1 - x). */
  readonly invert?: boolean;
  /** Response transfer curve across calibrated travel. */
  readonly curve?: CaseMidiCalibrationCurve;
  /** Prevents jumps when physical control differs from current DSP value. */
  readonly takeoverMode?: CaseMidiTakeoverMode;
  /** Effective bit resolution metadata. */
  readonly resolution?: CaseMidiValueResolution;
  /** Relative step increment per encoder detent when ccEncoding is relative. */
  readonly relativeStepScale?: number;
}

export interface CaseMidiMappingEntry {
  readonly id: string;
  /** CC number (0..127) for 'cc' mappings, or fallback note number for 'note' mappings. */
  readonly cc: number;
  /** Optional LSB CC number (typically cc + 32) for 14-bit high-resolution CC pairs. */
  readonly ccLsb?: number;
  /** Optional explicit MIDI note number (0..127) when messageType === 'note'. */
  readonly note?: number;
  /** MIDI message type. Defaults to 'cc' for backward compatibility. */
  readonly messageType?: CaseMidiMessageType;
  /** Absolute or relative rotary encoder decoding. Defaults to 'absolute'. */
  readonly ccEncoding?: CaseMidiCcEncoding;
  /** Optional MIDI channel (0..15). undefined matches any channel. */
  readonly channel?: number;
  readonly target: CaseMidiControlTarget;
  readonly label: string;
  readonly mode: 'continuous' | 'toggle-on-high' | 'trigger-on-high' | 'momentary';
  /** Travel calibration, curve, resolution, and pickup configuration. */
  readonly calibration?: CaseMidiCalibrationConfig;
  /** Enables bidirectional LED / motorized fader feedback on this mapping. */
  readonly feedbackEnabled?: boolean;
}

export interface CaseMidiDeviceSummary {
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string;
  readonly state: 'connected' | 'disconnected';
  readonly type?: 'input' | 'output';
  readonly version?: string;
  readonly fingerprint?: string;
}

export interface CaseMidiOutputPortLike {
  readonly id: string;
  readonly name?: string | null;
  readonly manufacturer?: string | null;
  readonly state?: string;
  readonly version?: string | null;
  send: (data: number[] | Uint8Array, timestamp?: number) => void;
}

export interface CaseMidiInputPortLike {
  readonly id: string;
  readonly name?: string | null;
  readonly manufacturer?: string | null;
  readonly state?: string;
  readonly version?: string | null;
  onmidimessage: ((ev: { data: Uint8Array | null }) => void) | null;
}

export interface CaseMidiDeviceProfile {
  readonly id: string;
  readonly name: string;
  readonly manufacturerPattern?: string;
  readonly deviceNamePattern?: string;
  readonly bankSize?: number;
  readonly supportsFeedback?: boolean;
  readonly description?: string;
  readonly mappings: readonly CaseMidiMappingEntry[];
}

export interface CaseMidiFeedbackStateSnapshot {
  readonly valuesByTarget: Readonly<Record<string, number>>;
  readonly activeAutomationMode: AutomationMode;
  readonly automationEnabled: boolean;
  readonly transportState: string;
  readonly selectedChannelIndex: number;
  readonly bankOffset: number;
}

export interface CaseMidiControllerStatus {
  readonly supported: boolean;
  readonly active: boolean;
  readonly profileName: string;
  readonly activeProfileId: string;
  readonly inputs: readonly CaseMidiDeviceSummary[];
  readonly outputs: readonly CaseMidiDeviceSummary[];
  readonly matchedDeviceName: string | null;
  readonly feedbackEnabled: boolean;
  readonly selectedChannelIndex: number;
  readonly bankOffset: number;
  readonly bankSize: number;
  readonly learnTarget: CaseMidiControlTarget | null;
  readonly lastEventLabel: string | null;
  readonly mappings: readonly CaseMidiMappingEntry[];
}

export interface CaseMidiEngineActions {
  readonly getChannelCount: () => number;
  readonly getChannelState: (
    index: number
  ) => {
    fader: number;
    pan: number;
    mute: boolean;
    solo: boolean;
    auxGain: number;
    aux2Gain?: number;
    trimDb: number;
    eqLowMidGainDb: number;
    eqMidHighGainDb: number;
    recArmed: boolean;
  } | null;
  readonly setChannelFader: (index: number, value: number) => void;
  readonly setChannelPan: (index: number, value: number) => void;
  readonly setChannelMute: (index: number, muted: boolean) => void;
  readonly setChannelSolo: (index: number, solo: boolean) => void;
  readonly setChannelAux1: (index: number, value: number) => void;
  readonly setChannelAux2: (index: number, value: number) => void;
  readonly setChannelTrimDb: (index: number, trimDb: number) => void;
  readonly setChannelEqLowGainDb: (index: number, gainDb: number) => void;
  readonly setChannelEqHighGainDb: (index: number, gainDb: number) => void;
  readonly toggleChannelRecArm: (index: number) => void;
  readonly setMasterFader: (value: number) => void;
  readonly setAuxReturnGain: (value: number) => void;
  readonly setPhonesLevel: (value: number) => void;
  readonly setAutomationTouch?: (target: AutomationTargetKey, touched: boolean) => void;
  readonly toggleAutomationEnabled?: () => void;
  readonly cycleAutomationMode?: () => void;
  readonly setAutomationMode?: (mode: AutomationMode) => void;
  readonly getAutomationStateSnapshot?: () => {
    enabled: boolean;
    globalMode: AutomationMode;
  };
  readonly getTransportStateSnapshot?: () => {
    state: 'STOP' | 'PLAY' | 'PAUSE' | 'FF' | 'REW' | 'RECORD';
    punchActive?: boolean;
  };
  readonly listAutomatableTargets?: () => ListedAutomationTarget[];
  readonly getParameterValue?: (target: AutomationTargetKey) => number;
  readonly setParameterValue?: (target: AutomationTargetKey, value: number) => boolean;
  readonly setChannelSelection?: (selectedChannelIndex: number, bankOffset: number) => void;
  readonly play: () => void;
  readonly stop: () => void;
  readonly pause: () => void;
  readonly rewind: () => void;
  readonly fastForward: () => void;
  readonly zeroReturn: () => void;
  readonly startRecord: () => void;
  readonly togglePunch: () => void;
}

/**
 * Default Portastudio MIDI CC mapping layout inspired by classic 4/6-channel cassette console strips:
 * - CC 64: Sustain Pedal Punch-In / Punch-Out
 * - CC 7: Master Fader
 * - CC 12 / 13: AUX Return / Phones Level
 * - CC 16..21: Channel 1..6 Faders
 * - CC 22..27: Channel 1..6 Pans
 * - CC 28..33: Channel 1..6 Mutes
 * - CC 34..39: Channel 1..6 AUX 1 Sends
 * - CC 40..45: Channel 1..6 EQ Low Gain
 * - CC 46..51: Channel 1..6 EQ High Gain
 * - CC 102..108: Transport (Stop / Play / FF / Rew / Zero / Pause / Rec)
 */
export const DEFAULT_PORTASTUDIO_MIDI_MAPPINGS: readonly CaseMidiMappingEntry[] = [
  { id: 'midi-punch', cc: 64, target: 'transport:punch', label: 'Pedal Punch In/Out (CC 64)', mode: 'trigger-on-high' },
  { id: 'midi-master', cc: 7, target: 'master:fader', label: 'Master Fader (CC 7)', mode: 'continuous' },
  { id: 'midi-auxret', cc: 12, target: 'auxReturn:gain', label: 'AUX Return (CC 12)', mode: 'continuous' },
  { id: 'midi-phones', cc: 13, target: 'phones:level', label: 'Phones Level (CC 13)', mode: 'continuous' },
  { id: 'midi-auto-on', cc: 109, target: 'automation:toggle-enabled', label: 'Automatización ON/OFF (CC 109)', mode: 'trigger-on-high' },
  { id: 'midi-auto-mode', cc: 110, target: 'automation:cycle-mode', label: 'Modo Automatización (CC 110)', mode: 'trigger-on-high' },
  { id: 'midi-tr-stop', cc: 102, target: 'transport:stop', label: 'Transporte STOP (CC 102)', mode: 'trigger-on-high' },
  { id: 'midi-tr-play', cc: 103, target: 'transport:play', label: 'Transporte PLAY (CC 103)', mode: 'trigger-on-high' },
  { id: 'midi-tr-ff', cc: 104, target: 'transport:fast-forward', label: 'Transporte FF (CC 104)', mode: 'trigger-on-high' },
  { id: 'midi-tr-rew', cc: 105, target: 'transport:rewind', label: 'Transporte REW (CC 105)', mode: 'trigger-on-high' },
  { id: 'midi-tr-zero', cc: 106, target: 'transport:zero-return', label: 'Zero Return (CC 106)', mode: 'trigger-on-high' },
  { id: 'midi-tr-pause', cc: 107, target: 'transport:pause', label: 'Transporte PAUSE (CC 107)', mode: 'trigger-on-high' },
  { id: 'midi-tr-rec', cc: 108, target: 'transport:record', label: 'Transporte REC (CC 108)', mode: 'trigger-on-high' },
  ...Array.from({ length: 6 }, (_, idx): CaseMidiMappingEntry[] => {
    const ch = idx + 1;
    return [
      { id: `midi-ch${ch}-fader`, cc: 16 + idx, target: `ch:${ch}:fader`, label: `CH ${ch} Fader (CC ${16 + idx})`, mode: 'continuous' },
      { id: `midi-ch${ch}-pan`, cc: 22 + idx, target: `ch:${ch}:pan`, label: `CH ${ch} Pan (CC ${22 + idx})`, mode: 'continuous' },
      { id: `midi-ch${ch}-mute`, cc: 28 + idx, target: `ch:${ch}:mute`, label: `CH ${ch} Mute (CC ${28 + idx})`, mode: 'toggle-on-high' },
      { id: `midi-ch${ch}-aux`, cc: 34 + idx, target: `ch:${ch}:auxGain`, label: `CH ${ch} AUX 1 (CC ${34 + idx})`, mode: 'continuous' },
      { id: `midi-ch${ch}-eqlo`, cc: 40 + idx, target: `ch:${ch}:eqLowMidGainDb`, label: `CH ${ch} EQ Low (CC ${40 + idx})`, mode: 'continuous' },
      { id: `midi-ch${ch}-eqhi`, cc: 46 + idx, target: `ch:${ch}:eqMidHighGainDb`, label: `CH ${ch} EQ High (CC ${46 + idx})`, mode: 'continuous' },
    ];
  }).flat(),
];

export const DEFAULT_CLASSIC_DEVICE_PROFILE: CaseMidiDeviceProfile = {
  id: 'portastudio-classic-cc',
  name: 'Portastudio Console Classic CC + MMC',
  bankSize: 6,
  supportsFeedback: true,
  description: 'Mapa estándar de 6 canales CC + MMC SysEx + Notas Touch 104..110.',
  mappings: DEFAULT_PORTASTUDIO_MIDI_MAPPINGS,
};

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function applyMidiCalibration(
  rawNorm: number,
  calibration?: CaseMidiCalibrationConfig
): number {
  let x = clamp01(rawNorm);
  if (!calibration) return x;

  const inMin = clamp01(calibration.inputMin ?? 0);
  const inMax = Math.max(inMin + 1e-4, clamp01(calibration.inputMax ?? 1));
  x = clamp01((x - inMin) / (inMax - inMin));

  if (calibration.invert) {
    x = 1 - x;
  }

  const deadzone = Math.max(0, Math.min(0.25, calibration.centerDeadzone ?? 0));
  if (deadzone > 0 && Math.abs(x - 0.5) <= deadzone) {
    x = 0.5;
  }

  const curve = calibration.curve ?? 'linear';
  if (curve === 'exponential') {
    x = x * x;
  } else if (curve === 'logarithmic') {
    x = Math.sqrt(x);
  } else if (curve === 'center-detent') {
    const dz = Math.max(0.015, deadzone);
    if (Math.abs(x - 0.5) <= dz) {
      x = 0.5;
    } else if (x < 0.5) {
      x = ((x / (0.5 - dz)) * 0.5);
    } else {
      x = 0.5 + (((x - (0.5 + dz)) / (0.5 - dz)) * 0.5);
    }
    x = clamp01(x);
  }

  const outMin = clamp01(calibration.minNormalized ?? 0);
  const outMax = Math.max(outMin, clamp01(calibration.maxNormalized ?? 1));
  return outMin + x * (outMax - outMin);
}

export function invertMidiCalibration(
  outputNorm: number,
  calibration?: CaseMidiCalibrationConfig
): number {
  let y = clamp01(outputNorm);
  if (!calibration) return y;
  const outMin = clamp01(calibration.minNormalized ?? 0);
  const outMax = Math.max(outMin + 1e-6, clamp01(calibration.maxNormalized ?? 1));
  y = clamp01((y - outMin) / (outMax - outMin));

  const curve = calibration.curve ?? 'linear';
  if (curve === 'exponential') {
    y = Math.sqrt(y);
  } else if (curve === 'logarithmic') {
    y = y * y;
  }

  if (calibration.invert) {
    y = 1 - y;
  }

  const inMin = clamp01(calibration.inputMin ?? 0);
  const inMax = Math.max(inMin, clamp01(calibration.inputMax ?? 1));
  return clamp01(inMin + y * (inMax - inMin));
}

export function decodeRelativeCcDelta(
  raw7Bit: number,
  encoding: CaseMidiCcEncoding,
  stepScale = 1 / 127
): number {
  if (encoding === 'relative-twos-comp') {
    // 1..63 = +steps, 65..127 = -(128 - val) steps
    const steps = raw7Bit <= 63 ? raw7Bit : -(128 - raw7Bit);
    return steps * stepScale;
  }
  if (encoding === 'relative-binary-offset') {
    // 64 = 0, >64 = +(val - 64), <64 = -(64 - val)
    return (raw7Bit - 64) * stepScale;
  }
  if (encoding === 'relative-sign-bit') {
    // bit 6 (0x40) = negative sign, lower 6 bits = magnitude
    const mag = raw7Bit & 0x3f;
    const sign = (raw7Bit & 0x40) !== 0 ? -1 : 1;
    return sign * mag * stepScale;
  }
  return 0;
}

function buildDeviceFingerprint(manufacturer?: string | null, name?: string | null): string {
  const m = (manufacturer ?? 'Genérico').trim().toLowerCase();
  const n = (name ?? 'Dispositivo MIDI').trim().toLowerCase();
  return `${m}::${n}`;
}

function inferMappingMode(target: CaseMidiControlTarget): CaseMidiMappingEntry['mode'] {
  if (
    target.startsWith('transport:') ||
    target.startsWith('automation:') ||
    target.startsWith('channel:') ||
    target.startsWith('bank:')
  ) {
    return 'trigger-on-high';
  }
  if (target.endsWith(':mute') || target.endsWith(':solo') || target.endsWith(':recArmed')) {
    return 'toggle-on-high';
  }
  if (target.startsWith('param:')) {
    const rawTarget = target.slice('param:'.length) as AutomationTargetKey;
    const meta = describeAutomationTarget(rawTarget);
    if (meta.stepCurve) {
      return meta.max - meta.min <= 1.001 ? 'toggle-on-high' : 'trigger-on-high';
    }
  }
  return 'continuous';
}

export class CaseMidiControllerBridge {
  private mappings: CaseMidiMappingEntry[] = [...DEFAULT_PORTASTUDIO_MIDI_MAPPINGS];
  private profiles: CaseMidiDeviceProfile[] = [DEFAULT_CLASSIC_DEVICE_PROFILE];
  private activeProfileId: string = DEFAULT_CLASSIC_DEVICE_PROFILE.id;
  private activeProfileName: string = DEFAULT_CLASSIC_DEVICE_PROFILE.name;
  private matchedDeviceName: string | null = null;
  private learnTarget: CaseMidiControlTarget | null = null;
  private lastEventLabel: string | null = null;
  private inputs: CaseMidiDeviceSummary[] = [];
  private outputs: CaseMidiDeviceSummary[] = [];
  private outputPorts = new Map<string, CaseMidiOutputPortLike>();
  private midiAccess: MIDIAccess | null = null;
  private actions: CaseMidiEngineActions;
  private readonly listeners = new Set<() => void>();

  // Multi-message & encoder tracking (zero DOM/UI dependency)
  private readonly lsbCache = new Map<string, number>();
  private readonly pickupArmed = new Set<string>();
  private readonly lastHardwareRawNorm = new Map<string, number>();
  private readonly lastFeedbackSignature = new Map<string, string>();

  private selectedChannelIndex = 0;
  private bankOffset = 0;
  private bankSize = 6;
  private feedbackEnabled = true;

  constructor(actions: CaseMidiEngineActions) {
    this.actions = actions;
  }

  public setActions(actions: CaseMidiEngineActions): void {
    this.actions = actions;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  public setLearnTarget(target: CaseMidiControlTarget | null): void {
    this.learnTarget = target;
    this.notify();
  }

  public setFeedbackEnabled(enabled: boolean): void {
    this.feedbackEnabled = Boolean(enabled);
    this.notify();
  }

  public setSelectedChannel(index: number): void {
    const chCount = Math.max(1, this.actions.getChannelCount());
    const next = Math.max(0, Math.min(chCount - 1, Math.floor(index)));
    if (next === this.selectedChannelIndex) return;
    this.selectedChannelIndex = next;
    this.pickupArmed.clear();
    this.actions.setChannelSelection?.(this.selectedChannelIndex, this.bankOffset);
    this.notify();
  }

  public setBankOffset(offset: number): void {
    const chCount = Math.max(1, this.actions.getChannelCount());
    const maxOffset = Math.max(0, chCount - 1);
    const next = Math.max(0, Math.min(maxOffset, Math.floor(offset)));
    if (next === this.bankOffset) return;
    this.bankOffset = next;
    this.pickupArmed.clear();
    this.actions.setChannelSelection?.(this.selectedChannelIndex, this.bankOffset);
    this.notify();
  }

  public setBankSize(size: number): void {
    this.bankSize = Math.max(1, Math.min(16, Math.floor(size)));
    this.notify();
  }

  public resetDefaultMappings(): void {
    this.activateProfile(DEFAULT_CLASSIC_DEVICE_PROFILE.id);
    this.learnTarget = null;
    this.pickupArmed.clear();
    this.lsbCache.clear();
    this.notify();
  }

  public upsertMapping(entry: CaseMidiMappingEntry): void {
    const cleanType: CaseMidiMessageType = entry.messageType ?? 'cc';
    this.mappings = [
      ...this.mappings.filter((m) => m.id !== entry.id && m.target !== entry.target),
      { ...entry, messageType: cleanType },
    ];
    this.pickupArmed.clear();
    this.notify();
  }

  public removeMapping(mappingId: string): boolean {
    const before = this.mappings.length;
    this.mappings = this.mappings.filter((m) => m.id !== mappingId);
    if (this.mappings.length !== before) {
      this.notify();
      return true;
    }
    return false;
  }

  public registerDeviceProfile(profile: CaseMidiDeviceProfile): void {
    this.profiles = [
      ...this.profiles.filter((p) => p.id !== profile.id),
      { ...profile, mappings: [...profile.mappings] },
    ];
    this.notify();
  }

  public listDeviceProfiles(): readonly CaseMidiDeviceProfile[] {
    return this.profiles;
  }

  public activateProfile(profileId: string): boolean {
    const found = this.profiles.find((p) => p.id === profileId);
    if (!found) return false;
    this.activeProfileId = found.id;
    this.activeProfileName = found.name;
    this.mappings = [...found.mappings];
    if (typeof found.bankSize === 'number' && Number.isFinite(found.bankSize)) {
      this.bankSize = Math.max(1, Math.min(16, Math.floor(found.bankSize)));
    }
    if (typeof found.supportsFeedback === 'boolean') {
      this.feedbackEnabled = found.supportsFeedback;
    }
    this.pickupArmed.clear();
    this.lsbCache.clear();
    this.notify();
    return true;
  }

  public matchConnectedDeviceProfile(
    devices: readonly CaseMidiDeviceSummary[] = [...this.inputs, ...this.outputs]
  ): CaseMidiDeviceProfile | null {
    for (const dev of devices) {
      for (const prof of this.profiles) {
        if (prof.id === DEFAULT_CLASSIC_DEVICE_PROFILE.id) continue;
        const mOk =
          !prof.manufacturerPattern ||
          new RegExp(prof.manufacturerPattern, 'i').test(dev.manufacturer);
        const nOk =
          !prof.deviceNamePattern || new RegExp(prof.deviceNamePattern, 'i').test(dev.name);
        if (mOk && nOk && (prof.manufacturerPattern || prof.deviceNamePattern)) {
          this.matchedDeviceName = dev.name;
          this.activateProfile(prof.id);
          return prof;
        }
      }
    }
    return null;
  }

  public exportProfile(profileName = this.activeProfileName): CaseMidiDeviceProfile {
    return {
      id: this.activeProfileId,
      name: profileName,
      bankSize: this.bankSize,
      supportsFeedback: this.feedbackEnabled,
      mappings: this.mappings.map((m) => ({
        ...m,
        ...(m.calibration ? { calibration: { ...m.calibration } } : {}),
      })),
    };
  }

  public importProfile(profile: CaseMidiDeviceProfile, activate = true): void {
    this.registerDeviceProfile(profile);
    if (activate) {
      this.activateProfile(profile.id);
    }
  }

  public listModelAutomatableTargets(): ListedAutomationTarget[] {
    return this.actions.listAutomatableTargets?.() ?? [];
  }

  public getStatus(): CaseMidiControllerStatus {
    const supported =
      typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
    return {
      supported,
      active: Boolean(this.midiAccess) || this.inputs.length > 0 || this.outputPorts.size > 0,
      profileName: this.activeProfileName,
      activeProfileId: this.activeProfileId,
      inputs: this.inputs,
      outputs: this.outputs,
      matchedDeviceName: this.matchedDeviceName,
      feedbackEnabled: this.feedbackEnabled,
      selectedChannelIndex: this.selectedChannelIndex,
      bankOffset: this.bankOffset,
      bankSize: this.bankSize,
      learnTarget: this.learnTarget,
      lastEventLabel: this.lastEventLabel,
      mappings: this.mappings,
    };
  }

  /**
   * Headless / testable attachment for virtual or native MIDI ports without requiring browser Web MIDI UI.
   */
  public attachExternalPorts(
    inputs: readonly CaseMidiInputPortLike[],
    outputs: readonly CaseMidiOutputPortLike[] = []
  ): void {
    const inSummaries: CaseMidiDeviceSummary[] = [];
    for (const input of inputs) {
      const name = input.name || 'Dispositivo MIDI';
      const manufacturer = input.manufacturer || 'Genérico';
      inSummaries.push({
        id: input.id,
        name,
        manufacturer,
        state: input.state === 'disconnected' ? 'disconnected' : 'connected',
        type: 'input',
        version: input.version ?? undefined,
        fingerprint: buildDeviceFingerprint(manufacturer, name),
      });
      input.onmidimessage = (ev) => {
        if (ev.data) {
          this.handleMidiMessage(ev.data, name);
        }
      };
    }

    this.outputPorts.clear();
    const outSummaries: CaseMidiDeviceSummary[] = [];
    for (const output of outputs) {
      const name = output.name || 'Salida MIDI';
      const manufacturer = output.manufacturer || 'Genérico';
      outSummaries.push({
        id: output.id,
        name,
        manufacturer,
        state: output.state === 'disconnected' ? 'disconnected' : 'connected',
        type: 'output',
        version: output.version ?? undefined,
        fingerprint: buildDeviceFingerprint(manufacturer, name),
      });
      this.outputPorts.set(output.id, output);
    }

    this.inputs = inSummaries;
    this.outputs = outSummaries;
    this.lastFeedbackSignature.clear();
    this.matchConnectedDeviceProfile([...inSummaries, ...outSummaries]);
    this.notify();
  }

  public async connectWebMidi(): Promise<{ ok: boolean; error?: string }> {
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
      return { ok: false, error: 'Web MIDI no está disponible en este navegador/entorno.' };
    }
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      this.midiAccess = access;
      this.bindAccessPorts(access);
      access.onstatechange = () => {
        if (this.midiAccess) this.bindAccessPorts(this.midiAccess);
      };
      this.notify();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo autorizar acceso Web MIDI.',
      };
    }
  }

  private bindAccessPorts(access: MIDIAccess): void {
    const inputs = Array.from(access.inputs.values()) as unknown as CaseMidiInputPortLike[];
    const outputs = access.outputs
      ? (Array.from(access.outputs.values()) as unknown as CaseMidiOutputPortLike[])
      : [];
    this.attachExternalPorts(inputs, outputs);
  }

  public disconnectWebMidi(): void {
    if (this.midiAccess) {
      this.midiAccess.onstatechange = null;
      for (const input of this.midiAccess.inputs.values()) {
        input.onmidimessage = null;
      }
      this.midiAccess = null;
    }
    this.inputs = [];
    this.outputs = [];
    this.outputPorts.clear();
    this.matchedDeviceName = null;
    this.notify();
  }

  /**
   * Resolves virtual strip targets (`selected-ch:*`, `bank-ch:*`) to concrete channel indices,
   * and returns the current normalized [0..1] value from the audio engine / actions.
   */
  public resolveTargetCurrentNormalized(target: CaseMidiControlTarget): number | null {
    if (target === 'master:fader') {
      return this.actions.getParameterValue ? clamp01(this.actions.getParameterValue('master:fader')) : null;
    }
    if (target === 'auxReturn:gain') {
      return this.actions.getParameterValue ? clamp01(this.actions.getParameterValue('auxReturn:gain')) : null;
    }
    if (target === 'phones:level') {
      return this.actions.getParameterValue ? clamp01(this.actions.getParameterValue('master:phonesLevel')) : null;
    }
    if (target.startsWith('param:')) {
      const modelTarget = target.slice('param:'.length) as AutomationTargetKey;
      const meta = describeAutomationTarget(modelTarget);
      const val = this.actions.getParameterValue?.(modelTarget);
      if (val === undefined || !Number.isFinite(val)) return null;
      if (meta.interpolation === 'logarithmic' && meta.min > 0 && meta.max > meta.min) {
        const clamped = Math.max(meta.min, Math.min(meta.max, val));
        return clamp01(Math.log(clamped / meta.min) / Math.log(meta.max / meta.min));
      }
      const span = Math.max(1e-6, meta.max - meta.min);
      return clamp01((val - meta.min) / span);
    }

    const resolved = this.resolveChannelTarget(target);
    if (resolved) {
      const ch = this.actions.getChannelState(resolved.channelIndex);
      if (!ch) return null;
      switch (resolved.param) {
        case 'fader':
          return clamp01(ch.fader);
        case 'pan':
          return clamp01((ch.pan + 1) * 0.5);
        case 'mute':
          return ch.mute ? 1 : 0;
        case 'solo':
          return ch.solo ? 1 : 0;
        case 'auxGain':
          return clamp01(ch.auxGain);
        case 'aux2Gain':
          return clamp01(ch.aux2Gain ?? 0);
        case 'trim':
          return clamp01(ch.trimDb / 40);
        case 'eqLowMidGainDb':
          return clamp01((ch.eqLowMidGainDb / 15 + 1) * 0.5);
        case 'eqMidHighGainDb':
          return clamp01((ch.eqMidHighGainDb / 15 + 1) * 0.5);
        case 'recArmed':
          return ch.recArmed ? 1 : 0;
      }
    }

    const autoSnap = this.actions.getAutomationStateSnapshot?.();
    if (autoSnap) {
      if (target === 'automation:toggle-enabled') return autoSnap.enabled ? 1 : 0;
      if (target.startsWith('automation:mode:')) {
        const mode = target.slice('automation:mode:'.length) as AutomationMode;
        return autoSnap.globalMode === mode ? 1 : 0;
      }
    }

    const trSnap = this.actions.getTransportStateSnapshot?.();
    if (trSnap) {
      if (target === 'transport:play') return trSnap.state === 'PLAY' ? 1 : 0;
      if (target === 'transport:stop') return trSnap.state === 'STOP' ? 1 : 0;
      if (target === 'transport:pause') return trSnap.state === 'PAUSE' ? 1 : 0;
      if (target === 'transport:rewind') return trSnap.state === 'REW' ? 1 : 0;
      if (target === 'transport:fast-forward') return trSnap.state === 'FF' ? 1 : 0;
      if (target === 'transport:record') return trSnap.state === 'RECORD' ? 1 : 0;
      if (target === 'transport:punch') return trSnap.punchActive ? 1 : 0;
    }

    if (target.startsWith('channel:select:')) {
      const chOne = Number(target.slice('channel:select:'.length));
      if (Number.isInteger(chOne)) {
        return chOne - 1 === this.selectedChannelIndex ? 1 : 0;
      }
    }

    return null;
  }

  public getFeedbackStateSnapshot(): CaseMidiFeedbackStateSnapshot {
    const valuesByTarget: Record<string, number> = {};
    for (const mapping of this.mappings) {
      const v = this.resolveTargetCurrentNormalized(mapping.target);
      if (v !== null) {
        valuesByTarget[mapping.target] = v;
      }
    }
    const auto = this.actions.getAutomationStateSnapshot?.() ?? {
      enabled: false,
      globalMode: 'read' as AutomationMode,
    };
    const tr = this.actions.getTransportStateSnapshot?.() ?? { state: 'STOP' as const };
    return {
      valuesByTarget,
      activeAutomationMode: auto.globalMode,
      automationEnabled: auto.enabled,
      transportState: tr.state,
      selectedChannelIndex: this.selectedChannelIndex,
      bankOffset: this.bankOffset,
    };
  }

  public sendFeedbackForTarget(
    target: CaseMidiControlTarget,
    normalizedValue: number,
    force = false
  ): number {
    if (!this.feedbackEnabled || this.outputPorts.size === 0) return 0;
    const norm = clamp01(normalizedValue);
    let sentCount = 0;
    for (const mapping of this.mappings) {
      if (mapping.target !== target) continue;
      if (mapping.feedbackEnabled === false) continue;
      sentCount += this.sendFeedbackForMapping(mapping, norm, force);
    }
    return sentCount;
  }

  public syncFeedbackToController(forceAll = false): number {
    if (!this.feedbackEnabled || this.outputPorts.size === 0) return 0;
    let sentCount = 0;
    for (const mapping of this.mappings) {
      if (mapping.feedbackEnabled === false) continue;
      const v = this.resolveTargetCurrentNormalized(mapping.target);
      if (v === null) continue;
      sentCount += this.sendFeedbackForMapping(mapping, v, forceAll);
    }
    return sentCount;
  }

  private sendFeedbackForMapping(
    mapping: CaseMidiMappingEntry,
    targetNorm: number,
    force: boolean
  ): number {
    const ch = Math.max(0, Math.min(15, mapping.channel ?? 0));
    const msgType = mapping.messageType ?? 'cc';
    const rawNorm = invertMidiCalibration(targetNorm, mapping.calibration);
    const messages: Uint8Array[] = [];

    if (msgType === 'note') {
      const note = mapping.note ?? mapping.cc;
      const vel = targetNorm >= 0.5 ? 127 : 0;
      messages.push(new Uint8Array([vel > 0 ? 0x90 | ch : 0x80 | ch, note & 0x7f, vel]));
    } else if (msgType === 'pitch-bend') {
      const v14 = Math.max(0, Math.min(16383, Math.round(rawNorm * 16383)));
      messages.push(new Uint8Array([0xe0 | ch, v14 & 0x7f, (v14 >> 7) & 0x7f]));
    } else if (typeof mapping.ccLsb === 'number') {
      const v14 = Math.max(0, Math.min(16383, Math.round(rawNorm * 16383)));
      const msb = (v14 >> 7) & 0x7f;
      const lsb = v14 & 0x7f;
      messages.push(new Uint8Array([0xb0 | ch, mapping.cc & 0x7f, msb]));
      messages.push(new Uint8Array([0xb0 | ch, mapping.ccLsb & 0x7f, lsb]));
    } else {
      const v7 =
        mapping.mode === 'continuous'
          ? Math.max(0, Math.min(127, Math.round(rawNorm * 127)))
          : targetNorm >= 0.5
          ? 127
          : 0;
      messages.push(new Uint8Array([0xb0 | ch, mapping.cc & 0x7f, v7]));
    }

    const sig = messages.map((m) => Array.from(m).join(',')).join('|');
    if (!force && this.lastFeedbackSignature.get(mapping.id) === sig) {
      return 0;
    }
    this.lastFeedbackSignature.set(mapping.id, sig);

    let deliveries = 0;
    for (const port of this.outputPorts.values()) {
      if (port.state === 'disconnected') continue;
      for (const msg of messages) {
        port.send(msg);
      }
      deliveries++;
    }
    return deliveries;
  }

  /**
   * Processes raw MIDI bytes (7-bit CC, 14-bit CC MSB+LSB, Relative Encoders,
   * Pitch Bend, Note On/Off, MMC SysEx, or Automation touch Note On/Off).
   * Designed so physical Portastudio-inspired USB-MIDI hardware fader boxes plug in directly.
   */
  public handleMidiMessage(data: Uint8Array, sourceName?: string): boolean {
    if (!data || data.length < 2) return false;

    // 1. MIDI Machine Control (MMC) SysEx: F0 7F <deviceId> 06 <cmd> F7
    if (data.length >= 6 && data[0] === 0xf0 && data[1] === 0x7f && data[3] === 0x06) {
      const cmd = data[4];
      const prefix = sourceName ? `${sourceName} · ` : '';
      if (cmd === 0x01) {
        this.actions.stop();
        this.lastEventLabel = `${prefix}MMC STOP`;
        this.notify();
        return true;
      }
      if (cmd === 0x02 || cmd === 0x03) {
        this.actions.play();
        this.lastEventLabel = `${prefix}MMC PLAY`;
        this.notify();
        return true;
      }
      if (cmd === 0x04) {
        this.actions.fastForward();
        this.lastEventLabel = `${prefix}MMC FF`;
        this.notify();
        return true;
      }
      if (cmd === 0x05) {
        this.actions.rewind();
        this.lastEventLabel = `${prefix}MMC REW`;
        this.notify();
        return true;
      }
      if (cmd === 0x06) {
        this.actions.startRecord();
        this.lastEventLabel = `${prefix}MMC REC STROBE`;
        this.notify();
        return true;
      }
      if (cmd === 0x09) {
        this.actions.pause();
        this.lastEventLabel = `${prefix}MMC PAUSE`;
        this.notify();
        return true;
      }
      return false;
    }

    if (data.length < 3) return false;
    const statusType = data[0] & 0xf0;
    const midiChannel = data[0] & 0x0f;
    const d1 = data[1];
    const d2 = data[2];

    // 2. Pitch Bend (0xE0): 14-bit physical fader / wheel
    if (statusType === 0xe0) {
      if (this.learnTarget) {
        const targetToLearn = this.learnTarget;
        this.learnTarget = null;
        this.mappings = [
          ...this.mappings.filter(
            (m) =>
              m.target !== targetToLearn &&
              !(m.messageType === 'pitch-bend' && m.channel === midiChannel)
          ),
          {
            id: `midi-learn-${targetToLearn}`,
            cc: 0,
            messageType: 'pitch-bend',
            channel: midiChannel,
            target: targetToLearn,
            label: `${targetToLearn} (Pitch Bend 14-bit · Ch ${midiChannel + 1})`,
            mode: 'continuous',
            calibration: { resolution: '14bit' },
          },
        ];
        this.lastEventLabel = `Asignado ${targetToLearn} → Pitch Bend Ch ${midiChannel + 1}`;
        this.notify();
        return true;
      }

      const mapping = this.mappings.find(
        (m) =>
          m.messageType === 'pitch-bend' &&
          (m.channel === undefined || m.channel === midiChannel)
      );
      if (!mapping) return false;

      const val14 = ((d2 & 0x7f) << 7) | (d1 & 0x7f);
      const rawNorm = val14 === 8192 ? 0.5 : clamp01(val14 / 16383);
      const isCenter14 = val14 === 8192;
      const calibrated = applyMidiCalibration(rawNorm, mapping.calibration);
      if (!this.checkPickupTakeover(mapping, rawNorm, calibrated)) {
        this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}Pickup esperando ${mapping.target}`;
        this.notify();
        return true;
      }
      this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}PB ${val14} → ${mapping.target}`;
      this.applyMappingTarget(mapping, calibrated, d2, isCenter14);
      this.notify();
      return true;
    }

    // 3. Note On / Note Off (0x90 / 0x80): Learn, custom Note mappings, or Touch-Fader 104..110
    if (statusType === 0x90 || statusType === 0x80) {
      const note = d1;
      const vel = statusType === 0x90 ? d2 : 0;
      const isHigh = vel > 0;

      if (this.learnTarget && isHigh) {
        const targetToLearn = this.learnTarget;
        this.learnTarget = null;
        this.mappings = [
          ...this.mappings.filter(
            (m) =>
              m.target !== targetToLearn &&
              !(m.messageType === 'note' && (m.note ?? m.cc) === note && m.channel === midiChannel)
          ),
          {
            id: `midi-learn-${targetToLearn}`,
            cc: note,
            note,
            messageType: 'note',
            channel: midiChannel,
            target: targetToLearn,
            label: `${targetToLearn} (Note ${note} · Ch ${midiChannel + 1})`,
            mode: inferMappingMode(targetToLearn),
          },
        ];
        this.lastEventLabel = `Asignado ${targetToLearn} → Note ${note}`;
        this.notify();
        return true;
      }

      const noteMapping = this.mappings.find(
        (m) =>
          m.messageType === 'note' &&
          (m.note ?? m.cc) === note &&
          (m.channel === undefined || m.channel === midiChannel)
      );
      if (noteMapping) {
        if (noteMapping.mode === 'momentary') {
          this.applyMappingTarget(noteMapping, isHigh ? 1 : 0, isHigh ? 127 : 0, false);
        } else if (isHigh) {
          this.applyMappingTarget(noteMapping, vel / 127, Math.max(64, vel), false);
        }
        this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}Note ${note} vel=${vel} → ${noteMapping.target}`;
        this.notify();
        return true;
      }

      // Legacy Touch-fader Note convention (Notes 104..110 for fader touch ch 1..6 + master)
      if (d1 >= 104 && d1 <= 109) {
        const chNum = d1 - 103;
        this.actions.setAutomationTouch?.(`ch:${chNum}:fader`, isHigh);
        this.lastEventLabel = `Touch CH ${chNum} ${isHigh ? 'ON' : 'OFF'}`;
        this.notify();
        return true;
      }
      if (d1 === 110) {
        this.actions.setAutomationTouch?.('master:fader', isHigh);
        this.lastEventLabel = `Touch Master ${isHigh ? 'ON' : 'OFF'}`;
        this.notify();
        return true;
      }
      return false;
    }

    if (statusType !== 0xb0) return false;
    const cc = d1;
    const value = d2;

    // 4. MIDI Learn (CC)
    if (this.learnTarget) {
      const targetToLearn = this.learnTarget;
      this.learnTarget = null;
      const mode = inferMappingMode(targetToLearn);
      this.mappings = [
        ...this.mappings.filter(
          (m) =>
            m.target !== targetToLearn &&
            !((m.messageType ?? 'cc') === 'cc' && m.cc === cc)
        ),
        {
          id: `midi-learn-${targetToLearn}`,
          cc,
          messageType: 'cc',
          channel: midiChannel,
          target: targetToLearn,
          label: `${targetToLearn} (CC ${cc} · Ch ${midiChannel + 1})`,
          mode,
        },
      ];
      this.lastEventLabel = `Asignado ${targetToLearn} → CC ${cc}`;
      this.notify();
      return true;
    }

    // 5a. Check if this CC is an LSB byte paired with a 14-bit MSB CC mapping
    const msbParent = this.mappings.find(
      (m) =>
        (m.messageType ?? 'cc') === 'cc' &&
        m.ccLsb === cc &&
        (m.channel === undefined || m.channel === midiChannel)
    );
    if (msbParent) {
      this.lsbCache.set(`${midiChannel}:${cc}`, value & 0x7f);
      return true;
    }

    // 5b. Standard 7-bit CC, 14-bit MSB CC, or Relative Encoder CC
    const mapping = this.mappings.find(
      (m) =>
        (m.messageType ?? 'cc') === 'cc' &&
        m.cc === cc &&
        (m.channel === undefined || m.channel === midiChannel)
    );
    if (!mapping) return false;

    const ccEncoding = mapping.ccEncoding ?? 'absolute';
    if (ccEncoding !== 'absolute' && mapping.mode === 'continuous') {
      const current = this.resolveTargetCurrentNormalized(mapping.target) ?? 0.5;
      const delta = decodeRelativeCcDelta(
        value,
        ccEncoding,
        mapping.calibration?.relativeStepScale ?? 1 / 127
      );
      const nextNorm = clamp01(current + delta);
      const calibrated = applyMidiCalibration(nextNorm, {
        ...mapping.calibration,
        // Relative encoders adjust directly from current target without curve double-warping
        curve: 'linear',
        invert: mapping.calibration?.invert,
      });
      this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}ENC CC ${cc} Δ=${delta.toFixed(3)} → ${mapping.target}`;
      this.applyMappingTarget(mapping, calibrated, Math.round(calibrated * 127), false);
      this.notify();
      return true;
    }

    let rawNorm: number;
    let isExactCenter = value === 64;
    if (typeof mapping.ccLsb === 'number') {
      const lsb = this.lsbCache.get(`${midiChannel}:${mapping.ccLsb}`) ?? 0;
      const val14 = ((value & 0x7f) << 7) | (lsb & 0x7f);
      rawNorm = clamp01(val14 / 16383);
      isExactCenter = val14 === 8192 || (value === 64 && lsb === 0);
    } else {
      rawNorm = clamp01(value / 127);
    }

    const calibrated = applyMidiCalibration(rawNorm, mapping.calibration);
    if (mapping.mode === 'continuous' && !this.checkPickupTakeover(mapping, rawNorm, calibrated)) {
      this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}Pickup esperando ${mapping.target}`;
      this.notify();
      return true;
    }

    this.lastEventLabel = `${sourceName ? `${sourceName} · ` : ''}CC ${cc}=${value} → ${mapping.target}`;
    this.applyMappingTarget(mapping, calibrated, value, isExactCenter);
    this.notify();
    return true;
  }

  private checkPickupTakeover(
    mapping: CaseMidiMappingEntry,
    rawNorm: number,
    calibratedValue: number
  ): boolean {
    if (mapping.calibration?.takeoverMode !== 'pickup') {
      return true;
    }
    if (this.pickupArmed.has(mapping.id)) {
      this.lastHardwareRawNorm.set(mapping.id, rawNorm);
      return true;
    }
    const targetCur = this.resolveTargetCurrentNormalized(mapping.target);
    if (targetCur === null) {
      this.pickupArmed.add(mapping.id);
      return true;
    }
    const prevCalibrated = this.lastHardwareRawNorm.get(mapping.id);
    this.lastHardwareRawNorm.set(mapping.id, calibratedValue);

    const nearTarget = Math.abs(calibratedValue - targetCur) <= 0.035;
    const crossedTarget =
      prevCalibrated !== undefined &&
      ((prevCalibrated <= targetCur && calibratedValue >= targetCur) ||
        (prevCalibrated >= targetCur && calibratedValue <= targetCur));

    if (nearTarget || crossedTarget) {
      this.pickupArmed.add(mapping.id);
      return true;
    }
    return false;
  }

  private resolveChannelTarget(
    target: CaseMidiControlTarget
  ): { channelIndex: number; param: CaseMidiChannelControlParam } | null {
    const chCount = this.actions.getChannelCount();
    if (target.startsWith('ch:')) {
      const parts = target.split(':');
      const chIndex = Number(parts[1]) - 1;
      const param = parts[2] as CaseMidiChannelControlParam;
      if (!Number.isInteger(chIndex) || chIndex < 0 || chIndex >= chCount) return null;
      return { channelIndex: chIndex, param };
    }
    if (target.startsWith('selected-ch:')) {
      const param = target.slice('selected-ch:'.length) as CaseMidiChannelControlParam;
      if (this.selectedChannelIndex < 0 || this.selectedChannelIndex >= chCount) return null;
      return { channelIndex: this.selectedChannelIndex, param };
    }
    if (target.startsWith('bank-ch:')) {
      const parts = target.split(':');
      const slotOneBased = Number(parts[1]);
      const param = parts[2] as CaseMidiChannelControlParam;
      const chIndex = this.bankOffset + (slotOneBased - 1);
      if (!Number.isInteger(slotOneBased) || chIndex < 0 || chIndex >= chCount) return null;
      return { channelIndex: chIndex, param };
    }
    return null;
  }

  private applyMappingTarget(
    mapping: CaseMidiMappingEntry,
    norm: number,
    raw7Bit: number,
    isExactCenter: boolean
  ): void {
    const target = mapping.target;
    if (
      mapping.mode !== 'continuous' &&
      mapping.mode !== 'momentary' &&
      raw7Bit < 64
    ) {
      return;
    }

    switch (target) {
      case 'transport:play':
        this.actions.play();
        return;
      case 'transport:stop':
        this.actions.stop();
        return;
      case 'transport:pause':
        this.actions.pause();
        return;
      case 'transport:rewind':
        this.actions.rewind();
        return;
      case 'transport:fast-forward':
        this.actions.fastForward();
        return;
      case 'transport:zero-return':
        this.actions.zeroReturn();
        return;
      case 'transport:record':
        this.actions.startRecord();
        return;
      case 'transport:punch':
        this.actions.togglePunch();
        return;
      case 'master:fader':
        this.actions.setMasterFader(norm);
        return;
      case 'auxReturn:gain':
        this.actions.setAuxReturnGain(norm);
        return;
      case 'phones:level':
        this.actions.setPhonesLevel(norm);
        return;
      case 'automation:toggle-enabled':
        this.actions.toggleAutomationEnabled?.();
        return;
      case 'automation:cycle-mode':
        this.actions.cycleAutomationMode?.();
        return;
      case 'channel:select-prev':
        this.setSelectedChannel(this.selectedChannelIndex - 1);
        return;
      case 'channel:select-next':
        this.setSelectedChannel(this.selectedChannelIndex + 1);
        return;
      case 'bank:prev':
        this.setBankOffset(this.bankOffset - this.bankSize);
        return;
      case 'bank:next':
        this.setBankOffset(this.bankOffset + this.bankSize);
        return;
    }

    if (target.startsWith('automation:mode:')) {
      const mode = target.slice('automation:mode:'.length) as AutomationMode;
      this.actions.setAutomationMode?.(mode);
      return;
    }

    if (target.startsWith('channel:select:')) {
      const chNum = Number(target.slice('channel:select:'.length));
      if (Number.isInteger(chNum)) {
        this.setSelectedChannel(chNum - 1);
      }
      return;
    }

    if (target.startsWith('param:')) {
      const modelTarget = target.slice('param:'.length) as AutomationTargetKey;
      const meta = describeAutomationTarget(modelTarget);
      let scaled: number;
      if (mapping.mode === 'toggle-on-high') {
        const cur = this.actions.getParameterValue?.(modelTarget) ?? meta.defaultValue;
        const mid = (meta.min + meta.max) * 0.5;
        scaled = cur >= mid ? meta.min : meta.max;
      } else if (mapping.mode === 'trigger-on-high') {
        scaled = meta.max;
      } else if (mapping.mode === 'momentary') {
        scaled = norm >= 0.5 ? meta.max : meta.min;
      } else if (isExactCenter && meta.min < 0 && Math.abs(meta.min + meta.max) < 1e-6) {
        scaled = 0;
      } else if (
        meta.interpolation === 'logarithmic' &&
        meta.min > 0 &&
        meta.max > meta.min
      ) {
        scaled = meta.min * Math.pow(meta.max / meta.min, norm);
      } else {
        scaled = meta.min + norm * (meta.max - meta.min);
      }
      this.actions.setParameterValue?.(modelTarget, scaled);
      return;
    }

    const chResolved = this.resolveChannelTarget(target);
    if (chResolved) {
      const { channelIndex: chIndex, param } = chResolved;
      const cur = this.actions.getChannelState(chIndex);
      if (!cur) return;

      if (param === 'fader') {
        this.actions.setChannelFader(chIndex, norm);
      } else if (param === 'pan') {
        // Center detent around MIDI midpoint (CC 64 / PB 8192)
        const pan = isExactCenter && !mapping.calibration?.invert ? 0 : norm * 2 - 1;
        this.actions.setChannelPan(chIndex, Math.max(-1, Math.min(1, pan)));
      } else if (param === 'mute') {
        const nextMute = mapping.mode === 'momentary' ? norm >= 0.5 : !cur.mute;
        this.actions.setChannelMute(chIndex, nextMute);
      } else if (param === 'solo') {
        const nextSolo = mapping.mode === 'momentary' ? norm >= 0.5 : !cur.solo;
        this.actions.setChannelSolo(chIndex, nextSolo);
      } else if (param === 'auxGain') {
        this.actions.setChannelAux1(chIndex, norm);
      } else if (param === 'aux2Gain') {
        this.actions.setChannelAux2(chIndex, norm);
      } else if (param === 'trim') {
        this.actions.setChannelTrimDb(chIndex, norm * 40);
      } else if (param === 'eqLowMidGainDb') {
        const db = isExactCenter && !mapping.calibration?.invert ? 0 : (norm * 2 - 1) * 15;
        this.actions.setChannelEqLowGainDb(chIndex, db);
      } else if (param === 'eqMidHighGainDb') {
        const db = isExactCenter && !mapping.calibration?.invert ? 0 : (norm * 2 - 1) * 15;
        this.actions.setChannelEqHighGainDb(chIndex, db);
      } else if (param === 'recArmed') {
        this.actions.toggleChannelRecArm(chIndex);
      }
    }
  }
}
