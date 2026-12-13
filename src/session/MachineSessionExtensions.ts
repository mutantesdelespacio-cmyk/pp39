import type { TapeFormulationId } from '../dsp/tape/TapeProfiles';
import type {
  Clarion5500SystemSessionExtension,
  Xa5500ChannelInputSource,
  Xa5500ChannelState,
  Xa5500EchoMode,
  Xa5500RhythmPreset,
  Xa5500TapeSelector,
  Xd5500ChannelMode,
  Xd5500ChannelState,
  Xd5500MonitorSelect,
} from '../machines/clarion5500/Clarion5500Types';
import { createDefaultMm30SessionState } from '../machines/yamahaMt44/Mm30MixerUnit';
import { createDefaultPb44SessionState } from '../machines/yamahaMt44/Pb44PatchbayUnit';
import type {
  Mt44DolbyMode,
  Mt44PersistedTrackState,
  Mt44RecorderSessionState,
  Mt44TrackMode,
  Mt44TrackNumber,
  YamahaMt44SystemSessionExtension,
} from '../machines/yamahaMt44/YamahaMt44Types';

import type {
  FostexX15ChannelState,
  FostexX15MonmixTrackState,
  FostexX15SystemSessionExtension,
  X15InputSelect,
  X15RecAssign,
} from '../machines/fostexX15/FostexX15Types';
import { isMachineDspImplemented } from '../machines/MachineRegistry';

/**
 * Mapa extensible de estados persistentes específicos por máquina en C.A.S.E.
 * Permite conservar la configuración propia de cada sistema (por ejemplo, Yamaha MT44/MM30/PB44,
 * Clarion XD-5500 + XA-5500 o Fostex X-15) sin acoplar conceptualmente el esquema de sesión a Tascam244Session.
 */
export interface MachineSessionExtensionMap {
  'yamaha-mt44'?: YamahaMt44SystemSessionExtension;
  'clarion-5500'?: Clarion5500SystemSessionExtension;
  'fostex-x15'?: FostexX15SystemSessionExtension;
  [machineId: string]: unknown;
}

export function createDefaultFostexX15SystemSessionExtension(): FostexX15SystemSessionExtension {
  const makeCh = (id: 'A' | 'B'): FostexX15ChannelState => ({
    id,
    inputSelect: 'line',
    trimDb: 0,
    fader: 0.7,
    bassDb: 0,
    trebleDb: 0,
    recAssign: 'safe',
    audioInputDeviceId: 'default',
    audioInputChannel: id === 'A' ? 1 : 2,
    preampModelId: 'fostex-x15',
    eqModelId: 'fostex-x15',
    eqLowMidFreqHz: 100,
    eqMidHighFreqHz: 10000,
  });
  return {
    channels: [makeCh('A'), makeCh('B')],
    monmix: [
      { trackNumber: 1, gain: 0.7, pan: -0.6 },
      { trackNumber: 2, gain: 0.7, pan: 0.6 },
      { trackNumber: 3, gain: 0.7, pan: -0.35 },
      { trackNumber: 4, gain: 0.7, pan: 0.35 },
    ],
    phonesLevel: 0.7,
    dolbyBEnabled: true,
    pitchFraction: 0,
  };
}

export function createDefaultMt44RecorderSessionState(): Mt44RecorderSessionState {
  const makeTrack = (trackNumber: Mt44TrackNumber): Mt44PersistedTrackState => ({
    trackNumber,
    mode: 'play',
    recLevel: 0.75,
    dolbyMode: 'off',
    recordedRegions: [],
  });
  return {
    hasReflectiveFoil: true, // Por defecto formato 4-Track multipista
    zeroReturnMode: 'stop',
    requestedPitchFraction: 0,
    recMuteActive: false,
    phonesLevel: 0.7,
    tracks: [makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)],
  };
}

export function createDefaultYamahaMt44SystemSessionExtension(): YamahaMt44SystemSessionExtension {
  return {
    schemaVersion: 1,
    mt44: createDefaultMt44RecorderSessionState(),
    mm30: createDefaultMm30SessionState() as unknown as Record<string, unknown>,
    pb44: createDefaultPb44SessionState() as unknown as Record<string, unknown>,
  };
}

export function createDefaultClarion5500SystemSessionExtension(): Clarion5500SystemSessionExtension {
  const makeXdChannel = (channelNumber: 1 | 2 | 3 | 4): Xd5500ChannelState => ({
    channelNumber,
    gainMode: 'normal',
    mode: 'play',
    inputOutputLevel: 0.75,
    pan: 0,
    positionMarker: null,
  });
  const makeXaChannel = (channelNumber: 1 | 2 | 3 | 4): Xa5500ChannelState => ({
    channelNumber,
    inputSource: 'xd-tape',
    inputTrimDb: 0,
    bassDb: 0,
    trebleDb: 0,
    pan: channelNumber === 1 ? -0.35 : channelNumber === 2 ? 0.35 : channelNumber === 3 ? -0.15 : 0.15,
    monitorLevel: 0.7,
    effectAssign: false,
    fader: 0.75,
    mute: false,
    solo: false,
    preampModelId: 'clarion-5500',
    eqModelId: 'clarion-5500',
  });

  return {
    schemaVersion: 1,
    xd5500: {
      powerOn: true,
      speedIps: 3.75,
      pitchFraction: 0,
      dolbyBEnabled: true,
      mixDownEnabled: false,
      lineModeEnabled: true,
      memoryStopEnabled: false,
      punchInArmed: false,
      monitorSelect: 'mix',
      outputMasterLevel: 0.8,
      phonesLevel: 0.7,
      channels: [makeXdChannel(1), makeXdChannel(2), makeXdChannel(3), makeXdChannel(4)],
    },
    xa5500: {
      powerOn: true,
      channels: [makeXaChannel(1), makeXaChannel(2), makeXaChannel(3), makeXaChannel(4)],
      graphicEqEnabled: true,
      graphicEqBandsDb: [0, 0, 0, 0, 0, 0, 0],
      echo: {
        mode: 'off',
        delayMs: 145,
        repeat: 0.42,
        level: 0.45,
      },
      rhythm: {
        preset: 'rock',
        running: false,
        tempoBpm: 112,
        level: 0.45,
        instrumentSwitches: {
          kick: true,
          snare: true,
          hihat: true,
          cymbal: true,
          percussion: true,
        },
      },
      stereoDeck: {
        tapeSpeedIps: 1.875,
        pitchFraction: 0,
        tapeSelector: 'cro2',
        formulationId: 'tdk-sa',
        dolbyBEnabled: true,
        mpxFilterEnabled: false,
        recordMuteActive: false,
        apcTargetIndex: 0,
        recordSource: 'mixer-stereo',
        recLevel: 0.75,
        playLevel: 0.8,
        monitorFromDeck: false,
        transportSnapshot: {
          state: 'STOP',
          positionMeters: 0,
          linearVelocityMetersPerSec: 0,
          headEngagement: 0,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        },
      },
      masterLevel: 0.8,
      phonesLevel: 0.7,
      speakerMonitorEnabled: false,
      xs5500SpeakersEnabled: false,
      masterMeterMode: 'post',
    },
    interconnect: {
      rackOrder: 'xd-top',
      xdTracksToXaChannels: true,
      xdMixOutToXaAux: false,
      xaMasterOutToXdRecord: false,
      xdSendLoopToXaEcho: true,
      dinRemoteLinked: true,
    },
  };
}

function normalizeMt44DolbyMode(raw: unknown): Mt44DolbyMode {
  return raw === 'dolby-b' || raw === 'dolby-c' ? raw : 'off';
}

function normalizeMt44TrackMode(raw: unknown): Mt44TrackMode {
  return raw === 'rec' ? 'rec' : 'play';
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

export function normalizeClarion5500SystemSessionExtension(
  raw: unknown
): Clarion5500SystemSessionExtension {
  const fallback = createDefaultClarion5500SystemSessionExtension();
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Partial<Clarion5500SystemSessionExtension>;
  const rXd = obj.xd5500 && typeof obj.xd5500 === 'object' ? obj.xd5500 : fallback.xd5500;
  const rXa = obj.xa5500 && typeof obj.xa5500 === 'object' ? obj.xa5500 : fallback.xa5500;
  const rInt =
    obj.interconnect && typeof obj.interconnect === 'object'
      ? obj.interconnect
      : fallback.interconnect;

  const xdChannelsRaw = Array.isArray(rXd.channels) ? rXd.channels : [];
  const normXdCh = (idx: number): Xd5500ChannelState => {
    const def = fallback.xd5500.channels[idx];
    const e = (xdChannelsRaw[idx] ?? {}) as Partial<Xd5500ChannelState>;
    const mode: Xd5500ChannelMode =
      e.mode === 'rec' || e.mode === 'send' || e.mode === 'play' ? e.mode : def.mode;
    return {
      channelNumber: (idx + 1) as 1 | 2 | 3 | 4,
      gainMode: e.gainMode === 'low' ? 'low' : 'normal',
      mode,
      inputOutputLevel: clampNum(e.inputOutputLevel, 0, 1, def.inputOutputLevel),
      pan: clampNum(e.pan, -1, 1, def.pan),
      positionMarker:
        typeof e.positionMarker === 'number' && Number.isFinite(e.positionMarker)
          ? clampNum(e.positionMarker, 0, 1, 0.75)
          : null,
    };
  };

  const validMonitor = (m: unknown): Xd5500MonitorSelect =>
    m === 1 || m === 2 || m === 3 || m === 4 || m === 'mix' || m === 'off' ? m : 'mix';

  const xaChannelsRaw = Array.isArray(rXa.channels) ? rXa.channels : [];
  const normXaCh = (idx: number): Xa5500ChannelState => {
    const def = fallback.xa5500.channels[idx];
    const e = (xaChannelsRaw[idx] ?? {}) as Partial<Xa5500ChannelState>;
    const src: Xa5500ChannelInputSource =
      e.inputSource === 'mic-line' ||
      e.inputSource === 'guitar-hi-z' ||
      e.inputSource === 'aux' ||
      e.inputSource === 'off' ||
      e.inputSource === 'xd-tape'
        ? e.inputSource
        : def.inputSource;
    return {
      channelNumber: (idx + 1) as 1 | 2 | 3 | 4,
      inputSource: src,
      inputTrimDb: clampNum(e.inputTrimDb, 0, 50, def.inputTrimDb),
      bassDb: clampNum(e.bassDb, -15, 15, def.bassDb),
      trebleDb: clampNum(e.trebleDb, -15, 15, def.trebleDb),
      pan: clampNum(e.pan, -1, 1, def.pan),
      monitorLevel: clampNum(e.monitorLevel, 0, 1, def.monitorLevel),
      effectAssign: Boolean(e.effectAssign),
      fader: clampNum(e.fader, 0, 1, def.fader),
      mute: Boolean(e.mute),
      solo: Boolean(e.solo),
      preampModelId: typeof e.preampModelId === 'string' ? e.preampModelId : 'clarion-5500',
      eqModelId: typeof e.eqModelId === 'string' ? e.eqModelId : 'clarion-5500',
      eqLowMidFreqHz:
        typeof e.eqLowMidFreqHz === 'number' && Number.isFinite(e.eqLowMidFreqHz)
          ? clampNum(e.eqLowMidFreqHz, 40, 2000, 100)
          : 100,
      eqMidHighFreqHz:
        typeof e.eqMidHighFreqHz === 'number' && Number.isFinite(e.eqMidHighFreqHz)
          ? clampNum(e.eqMidHighFreqHz, 500, 16000, 10000)
          : 10000,
    };
  };

  const rawBands = Array.isArray(rXa.graphicEqBandsDb) ? rXa.graphicEqBandsDb : [];
  const graphicEqBandsDb: [number, number, number, number, number, number, number] = [
    clampNum(rawBands[0], -10, 10, 0),
    clampNum(rawBands[1], -10, 10, 0),
    clampNum(rawBands[2], -10, 10, 0),
    clampNum(rawBands[3], -10, 10, 0),
    clampNum(rawBands[4], -10, 10, 0),
    clampNum(rawBands[5], -10, 10, 0),
    clampNum(rawBands[6], -10, 10, 0),
  ];

  const rawEcho = rXa.echo && typeof rXa.echo === 'object' ? rXa.echo : fallback.xa5500.echo;
  const echoMode: Xa5500EchoMode =
    rawEcho.mode === 'echo-1' || rawEcho.mode === 'echo-2' ? rawEcho.mode : 'off';

  const rawRhythm =
    rXa.rhythm && typeof rXa.rhythm === 'object' ? rXa.rhythm : fallback.xa5500.rhythm;
  const validPresets: readonly Xa5500RhythmPreset[] = [
    'beguine',
    'bossa-nova',
    'bossa-rock',
    'rock',
    'swing',
    'march',
    'waltz-rock',
    'waltz',
  ];
  const preset: Xa5500RhythmPreset = validPresets.includes(rawRhythm.preset as Xa5500RhythmPreset)
    ? (rawRhythm.preset as Xa5500RhythmPreset)
    : 'rock';
  const rSw = rawRhythm.instrumentSwitches ?? fallback.xa5500.rhythm.instrumentSwitches;

  const rawDeck =
    rXa.stereoDeck && typeof rXa.stereoDeck === 'object'
      ? rXa.stereoDeck
      : fallback.xa5500.stereoDeck;
  const tapeSelector: Xa5500TapeSelector =
    rawDeck.tapeSelector === 'normal' ||
    rawDeck.tapeSelector === 'fecr' ||
    rawDeck.tapeSelector === 'cro2' ||
    rawDeck.tapeSelector === 'metal'
      ? rawDeck.tapeSelector
      : 'cro2';
  const defaultFormBySelector: Record<Xa5500TapeSelector, TapeFormulationId> = {
    normal: 'tdk-d',
    fecr: 'sony-fecr',
    cro2: 'tdk-sa',
    metal: 'tdk-ma',
  };

  return {
    schemaVersion: 1,
    ...(typeof obj.secondaryCassetteId === 'string' && obj.secondaryCassetteId.trim().length > 0
      ? { secondaryCassetteId: obj.secondaryCassetteId.trim() }
      : {}),
    xd5500: {
      powerOn: rXd.powerOn !== false,
      speedIps: 3.75,
      pitchFraction: clampNum(rXd.pitchFraction, -0.1, 0.1, 0),
      dolbyBEnabled: rXd.dolbyBEnabled !== false,
      mixDownEnabled: Boolean(rXd.mixDownEnabled),
      lineModeEnabled: rXd.lineModeEnabled !== false,
      memoryStopEnabled: Boolean(rXd.memoryStopEnabled),
      punchInArmed: Boolean(rXd.punchInArmed),
      monitorSelect: validMonitor(rXd.monitorSelect),
      outputMasterLevel: clampNum(rXd.outputMasterLevel, 0, 1, 0.8),
      phonesLevel: clampNum(rXd.phonesLevel, 0, 1, 0.7),
      channels: [normXdCh(0), normXdCh(1), normXdCh(2), normXdCh(3)],
    },
    xa5500: {
      powerOn: rXa.powerOn !== false,
      channels: [normXaCh(0), normXaCh(1), normXaCh(2), normXaCh(3)],
      graphicEqEnabled: rXa.graphicEqEnabled !== false,
      graphicEqBandsDb,
      echo: {
        mode: echoMode,
        delayMs: clampNum(rawEcho.delayMs, 35, 340, 145),
        repeat: clampNum(rawEcho.repeat, 0, 0.88, 0.42),
        level: clampNum(rawEcho.level, 0, 1, 0.45),
      },
      rhythm: {
        preset,
        running: Boolean(rawRhythm.running),
        tempoBpm: clampNum(rawRhythm.tempoBpm, 50, 210, 112),
        level: clampNum(rawRhythm.level, 0, 1, 0.45),
        instrumentSwitches: {
          kick: rSw.kick !== false,
          snare: rSw.snare !== false,
          hihat: rSw.hihat !== false,
          cymbal: rSw.cymbal !== false,
          percussion: rSw.percussion !== false,
        },
      },
      stereoDeck: {
        tapeSpeedIps: rawDeck.tapeSpeedIps === 3.75 ? 3.75 : 1.875,
        pitchFraction: clampNum(rawDeck.pitchFraction, -0.15, 0.15, 0),
        tapeSelector,
        formulationId:
          typeof rawDeck.formulationId === 'string'
            ? rawDeck.formulationId
            : defaultFormBySelector[tapeSelector],
        dolbyBEnabled: rawDeck.dolbyBEnabled !== false,
        mpxFilterEnabled: Boolean(rawDeck.mpxFilterEnabled),
        recordMuteActive: Boolean(rawDeck.recordMuteActive),
        apcTargetIndex: Math.round(clampNum(rawDeck.apcTargetIndex, 0, 12, 0)),
        recordSource: rawDeck.recordSource === 'xd-mix-out' ? 'xd-mix-out' : 'mixer-stereo',
        recLevel: clampNum(rawDeck.recLevel, 0, 1, 0.75),
        playLevel: clampNum(rawDeck.playLevel, 0, 1, 0.8),
        monitorFromDeck: Boolean(rawDeck.monitorFromDeck),
        transportSnapshot:
          rawDeck.transportSnapshot && typeof rawDeck.transportSnapshot === 'object'
            ? {
                ...fallback.xa5500.stereoDeck.transportSnapshot,
                ...rawDeck.transportSnapshot,
              }
            : { ...fallback.xa5500.stereoDeck.transportSnapshot },
      },
      masterLevel: clampNum(rXa.masterLevel, 0, 1, 0.8),
      phonesLevel: clampNum(rXa.phonesLevel, 0, 1, 0.7),
      speakerMonitorEnabled: Boolean(rXa.speakerMonitorEnabled),
      xs5500SpeakersEnabled: Boolean(rXa.xs5500SpeakersEnabled),
      masterMeterMode: rXa.masterMeterMode === 'pre' ? 'pre' : 'post',
    },
    interconnect: {
      rackOrder: rInt.rackOrder === 'xa-top' ? 'xa-top' : 'xd-top',
      xdTracksToXaChannels: rInt.xdTracksToXaChannels !== false,
      xdMixOutToXaAux: Boolean(rInt.xdMixOutToXaAux),
      xaMasterOutToXdRecord: Boolean(rInt.xaMasterOutToXdRecord),
      xdSendLoopToXaEcho: rInt.xdSendLoopToXaEcho !== false,
      dinRemoteLinked: rInt.dinRemoteLinked !== false,
    },
  };
}

export function normalizeYamahaMt44SystemSessionExtension(
  raw: unknown
): YamahaMt44SystemSessionExtension {
  const fallback = createDefaultYamahaMt44SystemSessionExtension();
  if (!raw || typeof raw !== 'object') {
    return fallback;
  }
  const obj = raw as Partial<YamahaMt44SystemSessionExtension>;
  const rawMt44 = obj.mt44 && typeof obj.mt44 === 'object' ? obj.mt44 : fallback.mt44;
  const rawTracks = Array.isArray(rawMt44.tracks) ? rawMt44.tracks : [];

  const normalizeTrack = (idx: number): Mt44PersistedTrackState => {
    const trackNumber = (idx + 1) as Mt44TrackNumber;
    const entry = (rawTracks[idx] ?? {}) as Partial<Mt44PersistedTrackState>;
    const recLevel =
      typeof entry.recLevel === 'number' && Number.isFinite(entry.recLevel)
        ? Math.max(0, Math.min(1, entry.recLevel))
        : 0.75;
    return {
      trackNumber,
      mode: normalizeMt44TrackMode(entry.mode),
      recLevel,
      dolbyMode: normalizeMt44DolbyMode(entry.dolbyMode),
      recordedRegions: Array.isArray(entry.recordedRegions) ? [...entry.recordedRegions] : [],
    };
  };

  const pitchRaw =
    typeof rawMt44.requestedPitchFraction === 'number' &&
    Number.isFinite(rawMt44.requestedPitchFraction)
      ? Math.max(-0.1, Math.min(0.1, rawMt44.requestedPitchFraction))
      : 0;

  const phonesRaw =
    typeof rawMt44.phonesLevel === 'number' && Number.isFinite(rawMt44.phonesLevel)
      ? Math.max(0, Math.min(1, rawMt44.phonesLevel))
      : 0.7;

  return {
    schemaVersion: 1,
    mt44: {
      hasReflectiveFoil:
        typeof rawMt44.hasReflectiveFoil === 'boolean' ? rawMt44.hasReflectiveFoil : true,
      zeroReturnMode: rawMt44.zeroReturnMode === 'play' ? 'play' : 'stop',
      requestedPitchFraction: pitchRaw,
      recMuteActive: Boolean(rawMt44.recMuteActive),
      phonesLevel: phonesRaw,
      tracks: [normalizeTrack(0), normalizeTrack(1), normalizeTrack(2), normalizeTrack(3)],
    },
    mm30:
      obj.mm30 && typeof obj.mm30 === 'object'
        ? JSON.parse(JSON.stringify(obj.mm30))
        : (createDefaultMm30SessionState() as unknown as Record<string, unknown>),
    pb44:
      obj.pb44 && typeof obj.pb44 === 'object'
        ? JSON.parse(JSON.stringify(obj.pb44))
        : (createDefaultPb44SessionState() as unknown as Record<string, unknown>),
  };
}

export function normalizeFostexX15SystemSessionExtension(
  raw: unknown
): FostexX15SystemSessionExtension {
  const fallback = createDefaultFostexX15SystemSessionExtension();
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Partial<FostexX15SystemSessionExtension>;
  const rawChannels = Array.isArray(obj.channels) ? obj.channels : [];
  const normCh = (idx: 0 | 1): FostexX15ChannelState => {
    const def = fallback.channels[idx];
    const entry = (rawChannels[idx] ?? {}) as Partial<FostexX15ChannelState>;
    const inputSelect: X15InputSelect =
      entry.inputSelect === 'mic' || entry.inputSelect === 'line' || entry.inputSelect === 'remix'
        ? entry.inputSelect
        : def.inputSelect;
    const recAssign: X15RecAssign =
      idx === 0
        ? entry.recAssign === 1 || entry.recAssign === 3
          ? entry.recAssign
          : 'safe'
        : entry.recAssign === 2 || entry.recAssign === 4
        ? entry.recAssign
        : 'safe';
    return {
      id: idx === 0 ? 'A' : 'B',
      inputSelect,
      trimDb: clampNum(entry.trimDb, 0, 40, def.trimDb),
      fader: clampNum(entry.fader, 0, 1, def.fader),
      bassDb: clampNum(entry.bassDb, -12, 12, def.bassDb),
      trebleDb: clampNum(entry.trebleDb, -12, 12, def.trebleDb),
      recAssign,
      audioInputDeviceId:
        typeof entry.audioInputDeviceId === 'string' && entry.audioInputDeviceId.trim().length > 0
          ? entry.audioInputDeviceId.trim()
          : entry.audioInputDeviceId === null
          ? null
          : def.audioInputDeviceId,
      audioInputChannel:
        typeof entry.audioInputChannel === 'number' && Number.isFinite(entry.audioInputChannel)
          ? Math.max(1, Math.min(6, Math.round(entry.audioInputChannel)))
          : def.audioInputChannel,
      preampModelId:
        typeof entry.preampModelId === 'string' && isMachineDspImplemented(entry.preampModelId)
          ? entry.preampModelId
          : 'fostex-x15',
      eqModelId:
        typeof entry.eqModelId === 'string' && isMachineDspImplemented(entry.eqModelId)
          ? entry.eqModelId
          : 'fostex-x15',
      eqLowMidFreqHz:
        typeof entry.eqLowMidFreqHz === 'number' && Number.isFinite(entry.eqLowMidFreqHz)
          ? clampNum(entry.eqLowMidFreqHz, 40, 2000, 100)
          : 100,
      eqMidHighFreqHz:
        typeof entry.eqMidHighFreqHz === 'number' && Number.isFinite(entry.eqMidHighFreqHz)
          ? clampNum(entry.eqMidHighFreqHz, 500, 16000, 10000)
          : 10000,
    };
  };

  const rawMonmix = Array.isArray(obj.monmix) ? obj.monmix : [];
  const normMon = (idx: 0 | 1 | 2 | 3): FostexX15MonmixTrackState => {
    const def = fallback.monmix[idx];
    const entry = (rawMonmix[idx] ?? {}) as Partial<FostexX15MonmixTrackState>;
    return {
      trackNumber: (idx + 1) as 1 | 2 | 3 | 4,
      gain: clampNum(entry.gain, 0, 1, def.gain),
      pan: clampNum(entry.pan, -1, 1, def.pan),
    };
  };

  return {
    channels: [normCh(0), normCh(1)],
    monmix: [normMon(0), normMon(1), normMon(2), normMon(3)],
    phonesLevel: clampNum(obj.phonesLevel, 0, 1, fallback.phonesLevel),
    dolbyBEnabled: obj.dolbyBEnabled !== false,
    pitchFraction: clampNum(obj.pitchFraction, -0.15, 0.15, fallback.pitchFraction),
  };
}

export function normalizeMachineSessionExtensions(
  raw: unknown
): MachineSessionExtensionMap | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const source = raw as Record<string, unknown>;
  const result: MachineSessionExtensionMap = {};
  let hasKeys = false;

  for (const [key, value] of Object.entries(source)) {
    if (key === 'yamaha-mt44') {
      result['yamaha-mt44'] = normalizeYamahaMt44SystemSessionExtension(value);
      hasKeys = true;
    } else if (key === 'clarion-5500') {
      result['clarion-5500'] = normalizeClarion5500SystemSessionExtension(value);
      hasKeys = true;
    } else if (key === 'fostex-x15') {
      result['fostex-x15'] = normalizeFostexX15SystemSessionExtension(value);
      hasKeys = true;
    } else if (value !== undefined) {
      result[key] = value;
      hasKeys = true;
    }
  }

  return hasKeys ? result : undefined;
}

export function getMachineSessionExtension<K extends keyof MachineSessionExtensionMap>(
  session: { machineExtensions?: MachineSessionExtensionMap },
  machineId: K
): MachineSessionExtensionMap[K] | undefined {
  return session.machineExtensions?.[machineId];
}

export function setMachineSessionExtension<
  S extends { machineExtensions?: MachineSessionExtensionMap },
  K extends keyof MachineSessionExtensionMap,
>(session: S, machineId: K, extension: MachineSessionExtensionMap[K]): S {
  return {
    ...session,
    machineExtensions: {
      ...(session.machineExtensions ?? {}),
      [machineId]: extension,
    },
  };
}
