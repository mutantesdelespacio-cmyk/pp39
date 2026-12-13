import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import {
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  type TrackSignalActivityTuple,
} from '../../cassette/TapeActivity';
import type { ReelGeometry } from '../../cassette/TapePosition';
import type { StageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import type { KernelTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import type { AudioInputDeviceInfo, EngineLiveTelemetry } from '../../engine/AudioEngine';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
  resolveEqualizerModuleConfig,
} from '../../machines/HardwareModuleCatalog';
import type { MachineId } from '../../machines/Machine';
import { detectFostexX15PingPongFeedback } from '../../machines/fostexX15/FostexX15Routing';
import type {
  FostexX15ChannelState,
  FostexX15SystemSessionExtension,
  FostexX15TelemetryData,
  X15InputSelect,
  X15RecAssign,
} from '../../machines/fostexX15/FostexX15Types';
import type { ChannelMixerState, LoopRangeState, TransportSnapshot } from '../../session/Session';
import type { TrackState } from '../../session/Track';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { TapeTimelinePanel } from '../transport/TapeTimelinePanel';

const X15_LED_SEGMENTS = [
  { id: '+6', label: '+6', threshold: 0.92, color: '#ef3324', dim: 'rgba(239, 51, 36, 0.22)' },
  { id: '+3', label: '+3', threshold: 0.78, color: '#ef3324', dim: 'rgba(239, 51, 36, 0.20)' },
  { id: '0', label: '0', threshold: 0.62, color: '#e34b26', dim: 'rgba(227, 75, 38, 0.22)' },
  { id: '-3', label: '-3', threshold: 0.48, color: '#f1962b', dim: 'rgba(241, 150, 43, 0.20)' },
  { id: '-6', label: '-6', threshold: 0.34, color: '#f1962b', dim: 'rgba(241, 150, 43, 0.18)' },
  { id: '-10', label: '-10', threshold: 0.21, color: '#6ec44b', dim: 'rgba(110, 196, 75, 0.18)' },
  { id: '-14', label: '-14', threshold: 0.10, color: '#6ec44b', dim: 'rgba(110, 196, 75, 0.16)' },
  { id: '-20', label: '-20', threshold: 0.025, color: '#6ec44b', dim: 'rgba(110, 196, 75, 0.15)' },
] as const;

const HUB_TEETH = [0, 60, 120, 180, 240, 300] as const;

export interface FostexX15ConsoleViewProps {
  extension: FostexX15SystemSessionExtension;
  cassette: CassetteState;
  transport: TransportSnapshot;
  reelGeometry: ReelGeometry;
  telemetry: KernelTelemetrySnapshot;
  channels: readonly ChannelMixerState[];
  tracks: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  audioInputDevices: readonly AudioInputDeviceInfo[];
  availablePhysicalInputs: number;
  hasTestSynthChannel: boolean;
  micConnected: boolean;
  connectedDeviceSummary: string | null;
  inputSignalLevels: readonly number[];
  recordingError: string | null;
  channelFxCounts?: readonly number[];
  hasCustomPreOrEq?: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  onUpdateExtension: (
    updater: (prev: FostexX15SystemSessionExtension) => FostexX15SystemSessionExtension
  ) => void;
  onChannelAudioInputChange: (
    channelIndex: number,
    deviceId: string,
    inputChannel: 1 | 2 | 3 | 4 | 5 | 6
  ) => void;
  onDetectAudioDevices: () => void;
  onTriggerSynthNote: (freq: number) => void;
  onImportTrackFile: (trackIndex: 0 | 1 | 2 | 3, file: File) => void;
  onFocusChannelFx?: (channelIndex: number) => void;
  onRestoreFactoryPreEq?: () => void;
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRecord: () => void;
  onRecordReady: () => void;
  onRewind: () => void;
  onFastForward: () => void;
  onResetCounter: () => void;
  onSetPitch: (pitchFraction: number) => void;
  onSetPhonesLevel: (level: number) => void;
  onSeekMeters: (meters: number) => void;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
  onToggleLoop?: () => void;
  onOpenCassetteDialog: () => void;
  onAutomationTouch?: (target: string, touched: boolean) => void;
}

export const FostexX15ConsoleView: React.FC<FostexX15ConsoleViewProps> = ({
  extension,
  cassette,
  transport,
  reelGeometry,
  telemetry,
  channels,
  tracks,
  signalActivity = EMPTY_TRACK_SIGNAL_ACTIVITY,
  loop = { enabled: false, inMeters: null, outMeters: null },
  loopError = null,
  audioInputDevices,
  availablePhysicalInputs,
  micConnected,
  connectedDeviceSummary,
  inputSignalLevels,
  recordingError,
  channelFxCounts = [0, 0],
  hasCustomPreOrEq = false,
  subscribeLiveTelemetry,
  onUpdateExtension,
  onChannelAudioInputChange,
  onDetectAudioDevices,
  onTriggerSynthNote,
  onImportTrackFile,
  onFocusChannelFx,
  onRestoreFactoryPreEq,
  onPlay,
  onStop,
  onPause,
  onRecord,
  onRecordReady,
  onRewind,
  onFastForward,
  onResetCounter,
  onSetPitch,
  onSetPhonesLevel,
  onSeekMeters,
  onSetLoopIn,
  onSetLoopOut,
  onClearLoop,
  onToggleLoop,
  onOpenCassetteDialog,
  onAutomationTouch,
}) => {
  const leftSpoolRef = useRef<SVGGElement>(null);
  const rightSpoolRef = useRef<SVGGElement>(null);
  const angleLRef = useRef(0);
  const angleRRef = useRef(0);
  const activeTouchTargetRef = useRef<string | null>(null);
  const onAutomationTouchRef = useRef(onAutomationTouch);
  onAutomationTouchRef.current = onAutomationTouch;

  const beginTouch = (target: string) => {
    if (activeTouchTargetRef.current && activeTouchTargetRef.current !== target) {
      onAutomationTouchRef.current?.(activeTouchTargetRef.current, false);
    }
    activeTouchTargetRef.current = target;
    onAutomationTouchRef.current?.(target, true);
  };

  const endTouch = () => {
    if (activeTouchTargetRef.current) {
      const target = activeTouchTargetRef.current;
      activeTouchTargetRef.current = null;
      onAutomationTouchRef.current?.(target, false);
    }
  };

  useEffect(() => {
    return () => endTouch();
  }, []);

  const [liveTransport, setLiveTransport] = useState<TransportSnapshot>(transport);
  const [liveReel, setLiveReel] = useState<ReelGeometry>(reelGeometry);
  const [liveX15, setLiveX15] = useState<FostexX15TelemetryData | undefined>(
    telemetry.fostexX15Telemetry
  );
  const [liveLineOut, setLiveLineOut] = useState<readonly StageMeterTelemetry[]>(
    telemetry.masterMeters
  );

  useEffect(() => {
    setLiveTransport(transport);
  }, [transport]);

  useEffect(() => {
    setLiveReel(reelGeometry);
  }, [reelGeometry]);

  useEffect(() => {
    setLiveX15(telemetry.fostexX15Telemetry);
    setLiveLineOut(telemetry.masterMeters);
  }, [telemetry.fostexX15Telemetry, telemetry.masterMeters]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      setLiveTransport(live.transport);
      setLiveReel(live.reelGeometry);
      const xt = live.telemetry.fostexX15Telemetry;
      if (xt) {
        setLiveX15({
          ...xt,
          channelMeters: [
            { ...xt.channelMeters[0] },
            { ...xt.channelMeters[1] },
          ],
          channelLedLevels: [...xt.channelLedLevels] as [number, number],
          channelLedPeaks: [...xt.channelLedPeaks] as [number, number],
          feedbackTracks: [...xt.feedbackTracks] as [
            boolean,
            boolean,
            boolean,
            boolean,
          ],
        });
      }
      setLiveLineOut(live.telemetry.masterMeters);
    });
  }, [subscribeLiveTelemetry]);

  const velL = liveReel.supplyAngularVelocityRadPerSec;
  const velR = liveReel.takeUpAngularVelocityRadPerSec;
  const isSpinning = Math.abs(velL) > 1e-4 || Math.abs(velR) > 1e-4;
  const velRef = useRef({ velL, velR });
  velRef.current.velL = velL;
  velRef.current.velR = velR;

  useEffect(() => {
    if (!isSpinning) return;
    let rafId = 0;
    let lastTs = performance.now();
    const radToDeg = 180 / Math.PI;
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const { velL: vL, velR: vR } = velRef.current;
      angleLRef.current = (angleLRef.current - vL * dt * radToDeg) % 360;
      angleRRef.current = (angleRRef.current - vR * dt * radToDeg) % 360;
      if (leftSpoolRef.current) {
        leftSpoolRef.current.setAttribute(
          'transform',
          `rotate(${angleLRef.current.toFixed(1)} 72 60)`
        );
      }
      if (rightSpoolRef.current) {
        rightSpoolRef.current.setAttribute(
          'transform',
          `rotate(${angleRRef.current.toFixed(1)} 208 60)`
        );
      }
      if (Math.abs(vL) > 1e-4 || Math.abs(vR) > 1e-4) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isSpinning]);

  const preampModules = useMemo(() => listPreampHardwareModules(), []);
  const eqModules = useMemo(() => listEqualizerHardwareModules(), []);

  const feedbackStatus = useMemo(
    () => detectFostexX15PingPongFeedback(extension),
    [extension]
  );
  const showFeedbackWarning =
    feedbackStatus.active || Boolean(liveX15?.feedbackLoopActive);

  const chA = extension.channels[0];
  const chB = extension.channels[1];
  const chMixA = channels[0];
  const chMixB = channels[1];

  const nominalSpeedMps = 0.047625;
  const relMeters = liveTransport.positionMeters - liveTransport.zeroReferenceMeters;
  const rawCounts = Math.round((relMeters / nominalSpeedMps) * 2.5);
  const absCounts = Math.abs(rawCounts) % 1000;
  const counterText = `${rawCounts < 0 ? '-' : ''}${String(absCounts).padStart(3, '0')}`;

  const mapPackR = (rMeters: number) =>
    18 + Math.max(0, Math.min(1, (rMeters - 0.011) / 0.014)) * 18;
  const supplyPackPx = mapPackR(liveReel.supplyRadiusMeters);
  const takeUpPackPx = mapPackR(liveReel.takeUpRadiusMeters);

  const activeProfile = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];

  const updateChannelExt = (
    idx: 0 | 1,
    patch: Partial<FostexX15ChannelState>
  ) => {
    onUpdateExtension((prev) => {
      const nextChannels: [FostexX15ChannelState, FostexX15ChannelState] = [
        { ...prev.channels[0] },
        { ...prev.channels[1] },
      ];
      nextChannels[idx] = { ...nextChannels[idx], ...patch };
      return { ...prev, channels: nextChannels };
    });
  };

  const updateMonmix = (trackIdx: 0 | 1 | 2 | 3, patch: { gain?: number; pan?: number }) => {
    onUpdateExtension((prev) => {
      const nextMonmix = [...prev.monmix] as FostexX15SystemSessionExtension['monmix'];
      nextMonmix[trackIdx] = { ...nextMonmix[trackIdx], ...patch };
      return { ...prev, monmix: nextMonmix };
    });
  };

  const handleZeroFeedbackDestinationMonmix = () => {
    onUpdateExtension((prev) => {
      const nextMonmix = [...prev.monmix] as FostexX15SystemSessionExtension['monmix'];
      for (let t = 0; t < 4; t++) {
        if (feedbackStatus.tracks[t]) {
          nextMonmix[t] = { ...nextMonmix[t], gain: 0 };
        }
      }
      return { ...prev, monmix: nextMonmix };
    });
  };

  const handleTrackFileInput = (trackIndex: 0 | 1 | 2 | 3) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onImportTrackFile(trackIndex, file);
  };

  const isRecActive = liveTransport.state === 'RECORD';
  const isRecReady =
    liveTransport.state === 'RECORD_READY' || liveTransport.state === 'RECORD_PAUSE';
  const isPlayActive = liveTransport.state === 'PLAY' || isRecActive;
  const isPauseActive =
    liveTransport.state === 'PAUSE' || liveTransport.state === 'RECORD_PAUSE';
  const isRewActive = liveTransport.state === 'REWIND';
  const isFfActive = liveTransport.state === 'FAST_FORWARD';
  const isStopActive = liveTransport.state === 'STOP';

  const ledLevelA = Math.max(
    liveX15?.channelLedLevels[0] ?? 0,
    chA.inputSelect !== 'remix' ? (inputSignalLevels[0] ?? 0) * 0.5 : 0
  );
  const ledLevelB = Math.max(
    liveX15?.channelLedLevels[1] ?? 0,
    chB.inputSelect !== 'remix' ? (inputSignalLevels[1] ?? 0) * 0.5 : 0
  );
  const ledPeakA = liveX15?.channelLedPeaks[0] ?? ledLevelA;
  const ledPeakB = liveX15?.channelLedPeaks[1] ?? ledLevelB;
  const meterClipA = Boolean(liveX15?.channelMeters[0]?.clip);
  const meterClipB = Boolean(liveX15?.channelMeters[1]?.clip);

  const physicalInputOptions = useMemo(() => {
    const realDevices = audioInputDevices.filter((d) => !d.isVirtual);
    const items: Array<{ label: string; deviceId: string; inputChannel: 1 | 2 | 3 | 4 | 5 | 6 }> = [];
    for (const dev of realDevices) {
      const chCount = Math.max(1, Math.min(6, dev.channelCount || availablePhysicalInputs || 2));
      for (let c = 1; c <= chCount; c++) {
        items.push({
          label: `${dev.label} · In ${c}`,
          deviceId: dev.deviceId,
          inputChannel: c as 1 | 2 | 3 | 4 | 5 | 6,
        });
      }
    }
    return items;
  }, [audioInputDevices, availablePhysicalInputs]);

  const renderChannelControlsHeader = (idx: 0 | 1) => {
    const xCh = idx === 0 ? chA : chB;
    const mCh = idx === 0 ? chMixA : chMixB;
    const chLetter = idx === 0 ? 'A' : 'B';
    const isMic = xCh.inputSelect === 'mic';
    const isLine = xCh.inputSelect === 'line';
    const isRemix = xCh.inputSelect === 'remix';
    const preId = xCh.preampModelId ?? 'fostex-x15';
    const eqId = xCh.eqModelId ?? 'fostex-x15';
    const eqMod = resolveEqualizerModuleConfig(eqId);
    const selectedDeviceValue = `${xCh.audioInputDeviceId ?? 'default'}::${xCh.audioInputChannel ?? idx + 1}`;
    const hasSignal = (inputSignalLevels[idx] ?? 0) > 0.008;

    return (
      <div
        data-testid={`x15-channel-${chLetter}-strip`}
        style={{ borderColor: 'var(--case-border)' }}
        className="case-panel-soft rounded-[4px] border p-2 flex flex-col gap-1.5"
      >
        <div className="flex items-center justify-between gap-1">
          <span
            style={{ color: 'var(--case-accent)' }}
            className="text-[11px] font-display font-extrabold tracking-wider"
          >
            CANAL {chLetter}
          </span>
          <div className="flex items-center gap-1">
            {!isRemix && (
              <span
                title={
                  hasSignal
                    ? `Señal entrante activa en Canal ${chLetter}`
                    : `Sin señal entrante detectada en Canal ${chLetter}`
                }
                style={{
                  backgroundColor: hasSignal ? 'var(--case-ok)' : '#2b2d36',
                  boxShadow: hasSignal ? '0 0 6px var(--case-ok)' : undefined,
                }}
                className="inline-block w-2 h-2 rounded-full border border-black/60"
              />
            )}
            <button
              type="button"
              onClick={() => onFocusChannelFx?.(idx)}
              title={`Abrir inserciones y envíos FX C.A.S.E. para Canal ${chLetter}`}
              className="case-drawn-btn px-1.5 py-0 text-[8.5px] font-mono cursor-pointer"
            >
              FX{(channelFxCounts[idx] ?? 0) > 0 ? ` (${channelFxCounts[idx]})` : ''}
            </button>
          </div>
        </div>

        {/* 3-position Hardware Switch: MIC | LINE | REMIX */}
        <div
          role="group"
          aria-label={`Selector entrada Canal ${chLetter}`}
          className="case-well grid grid-cols-3 gap-0.5 p-0.5 rounded-[3px]"
        >
          {(['mic', 'line', 'remix'] as const satisfies readonly X15InputSelect[]).map((mode) => {
            const active = xCh.inputSelect === mode;
            const label = mode === 'mic' ? 'MIC' : mode === 'line' ? 'LINE' : 'REMIX';
            return (
              <button
                key={mode}
                type="button"
                data-testid={`x15-ch-${chLetter}-input-${mode}`}
                aria-pressed={active}
                onClick={() =>
                  updateChannelExt(idx, {
                    inputSelect: mode,
                    trimDb: mode === 'mic' ? Math.max(20, xCh.trimDb || 30) : mode === 'line' ? 0 : xCh.trimDb,
                  })
                }
                style={
                  active
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                      }
                    : { color: 'var(--case-well-muted)' }
                }
                className="py-0.5 text-[9px] font-mono font-bold rounded-[2px] cursor-pointer transition-colors"
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Source details: MIC sensitivity / LINE level / REMIX bus info */}
        {isRemix ? (
          <div
            style={{ color: 'var(--case-accent-2)', borderColor: 'var(--case-border-muted)' }}
            className="text-[8.5px] font-mono px-1.5 py-1 rounded-[2px] border border-dashed leading-tight"
          >
            REMIX BUS {chLetter}: recibe suma MONMIX (pistas 1–4) hacia fader y REC TRACK
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-1">
              <span style={{ color: 'var(--case-ink-muted)' }} className="text-[8px] font-mono">
                {isMic ? 'MIC -50/-60dBV · 50kΩ' : 'LINE -20dBV · 20kΩ'}
              </span>
              {isMic && (
                <span style={{ color: 'var(--case-accent)' }} className="text-[8.5px] font-mono font-bold">
                  +{xCh.trimDb.toFixed(0)}dB
                </span>
              )}
            </div>

            {isMic && (
              <input
                type="range"
                aria-label={`Ganancia MIC Canal ${chLetter}`}
                min={0}
                max={40}
                step={1}
                value={xCh.trimDb}
                onPointerDown={() => beginTouch(`ch:${idx + 1}:trimDb`)}
                onPointerUp={endTouch}
                onPointerCancel={endTouch}
                onChange={(e) => updateChannelExt(idx, { trimDb: Number(e.target.value) })}
                className="case-range w-full h-1.5 cursor-pointer"
              />
            )}

            <div className="flex items-center gap-1">
              <select
                aria-label={`Fuente física Canal ${chLetter}`}
                value={selectedDeviceValue}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === 'test-synth') {
                    onChannelAudioInputChange(idx, 'test-synth', 1);
                    return;
                  }
                  const [devId, chStr] = raw.split('::');
                  onChannelAudioInputChange(
                    idx,
                    devId || 'default',
                    (Number(chStr) || idx + 1) as 1 | 2 | 3 | 4 | 5 | 6
                  );
                }}
                className="case-select flex-1 min-w-0 px-1 py-0.5 text-[8.5px] font-mono truncate cursor-pointer"
              >
                <option value={`default::${idx + 1}`}>
                  Entrada {idx + 1} ({micConnected ? 'Placa activa' : 'Predet.'})
                </option>
                {physicalInputOptions.map((opt) => (
                  <option
                    key={`${opt.deviceId}::${opt.inputChannel}`}
                    value={`${opt.deviceId}::${opt.inputChannel}`}
                  >
                    {opt.label}
                  </option>
                ))}
                <option value="test-synth">Sinte Interno C.A.S.E. (Prueba)</option>
              </select>
              {xCh.audioInputDeviceId === 'test-synth' ? (
                <button
                  type="button"
                  onClick={() => onTriggerSynthNote(idx === 0 ? 220 : 330)}
                  className="case-drawn-btn-accent px-1.5 py-0.5 text-[8px] font-mono font-bold cursor-pointer shrink-0"
                  title="Disparar nota de prueba al preamplificador"
                >
                  Nota
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onDetectAudioDevices}
                  className="case-drawn-btn px-1.5 py-0.5 text-[8px] font-mono cursor-pointer shrink-0"
                  title="Conectar o detectar interfaz de audio / micrófono"
                >
                  Placa
                </button>
              )}
            </div>
          </div>
        )}

        {/* Interchangeable PRE / EQ C.A.S.E. Modules */}
        <div className="grid grid-cols-2 gap-1 pt-0.5 border-t border-white/10">
          <label className="flex flex-col gap-0.5">
            <span style={{ color: 'var(--case-ink-muted)' }} className="text-[7px] font-mono">
              PRE
            </span>
            <select
              aria-label={`Módulo PRE Canal ${chLetter}`}
              value={preId}
              onChange={(e) =>
                updateChannelExt(idx, { preampModelId: e.target.value as MachineId })
              }
              className="case-select px-1 py-0.5 text-[8px] font-mono truncate cursor-pointer"
            >
              {preampModules.map((mod) => (
                <option key={mod.modelId} value={mod.modelId}>
                  {mod.shortName}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-0.5">
            <span style={{ color: 'var(--case-ink-muted)' }} className="text-[7px] font-mono">
              EQ ({eqMod.config.topology === 'two-band-bass-treble' ? '100/10k' : eqMod.shortName})
            </span>
            <select
              aria-label={`Módulo EQ Canal ${chLetter}`}
              value={eqId}
              onChange={(e) => {
                const nextEqId = e.target.value as MachineId;
                const nextMod = resolveEqualizerModuleConfig(nextEqId);
                updateChannelExt(idx, {
                  eqModelId: nextEqId,
                  eqLowMidFreqHz:
                    nextMod.config.lowShelfCornerHz?.value ??
                    mCh?.eqLowMidFreqHz ??
                    100,
                  eqMidHighFreqHz:
                    nextMod.config.highShelfCornerHz?.value ??
                    nextMod.config.highPeakCenterHz?.value ??
                    mCh?.eqMidHighFreqHz ??
                    10000,
                });
              }}
              className="case-select px-1 py-0.5 text-[8px] font-mono truncate cursor-pointer"
            >
              {eqModules.map((mod) => (
                <option key={mod.modelId} value={mod.modelId}>
                  {mod.shortName}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="fostex-x15-console-view"
      className="flex-1 flex flex-col min-w-0 machine-faceplate text-[var(--case-face-ink)]"
    >
      {/* Top Hardware Faceplate Header */}
      <div
        style={{
          backgroundColor: 'var(--case-faceplate-header)',
          borderBottomColor: 'var(--case-accent)',
        }}
        className="px-2.5 py-1 border-b-[2px] flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            style={{ color: 'var(--case-accent)' }}
            className="font-display font-extrabold tracking-[0.12em] text-[13px] leading-none"
          >
            FOSTEX X-15
          </span>
          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[9px] font-mono truncate"
          >
            MULTITRACKER 1983 · MIXER 4×2 · 1⅞ ips (4,75 cm/s) · 2 CABEZALES PERMALLOY/FERRITA
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {hasCustomPreOrEq && onRestoreFactoryPreEq && (
            <button
              type="button"
              onClick={onRestoreFactoryPreEq}
              className="case-drawn-btn px-1.5 py-0.5 text-[8.5px] font-mono font-bold cursor-pointer"
            >
              PRE/EQ fábrica
            </button>
          )}
          <span
            style={{ color: connectedDeviceSummary ? 'var(--case-ok)' : 'var(--case-ink-muted)' }}
            className="text-[8.5px] font-mono"
          >
            {connectedDeviceSummary ? `Placa: ${connectedDeviceSummary}` : 'CrO₂ 70 µs (3180/70 µs)'}
          </span>
          <button
            type="button"
            data-testid="x15-dolby-b-toggle"
            aria-pressed={extension.dolbyBEnabled}
            onClick={() =>
              onUpdateExtension((prev) => ({
                ...prev,
                dolbyBEnabled: !prev.dolbyBEnabled,
              }))
            }
            style={
              extension.dolbyBEnabled
                ? {
                    backgroundColor: 'var(--case-accent)',
                    color: 'var(--case-accent-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`${
              extension.dolbyBEnabled ? 'border rounded-[3px]' : 'case-drawn-btn'
            } px-2 py-0.5 text-[8.5px] font-mono font-bold cursor-pointer`}
            title="Activar o desactivar reducción de ruido Dolby B (Sanyo LA2730)"
          >
            DOLBY B (LA2730): {extension.dolbyBEnabled ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>

      {/* Real Ping-Pong Feedback Loop Hazard Banner (Manual Warning) */}
      {showFeedbackWarning && (
        <div
          role="alert"
          data-testid="x15-feedback-warning"
          style={{
            backgroundColor: 'rgba(226, 56, 40, 0.16)',
            borderColor: 'var(--case-danger)',
            color: '#ffd7d2',
          }}
          className="mx-2 mt-1.5 px-2.5 py-1.5 rounded-[3px] border flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono"
        >
          <span>
            <strong style={{ color: '#ff6c5c' }}>REALIMENTACIÓN PING-PONG DETECTADA:</strong>{' '}
            Pista(s) destino [{feedbackStatus.warningTracks.join(', ')}] con{' '}
            <strong>MONMIX GAIN abierto</strong> mientras el canal graba desde{' '}
            <strong>REMIX</strong> (comportamiento real del manual X-15). Bajá el GAIN MONMIX a 0.
          </span>
          <button
            type="button"
            data-testid="x15-zero-feedback-monmix-btn"
            onClick={handleZeroFeedbackDestinationMonmix}
            style={{
              backgroundColor: 'var(--case-danger)',
              color: 'var(--case-danger-ink)',
            }}
            className="px-2 py-0.5 rounded-[2px] text-[9px] font-bold cursor-pointer shrink-0"
          >
            Poner MONMIX destino en 0
          </button>
        </div>
      )}

      {/* Main Two-Zone Hardware Console (Left 4x2 Mixer + Right Deck & Piano Transport) */}
      <div className="p-2 grid grid-cols-1 lg:grid-cols-[1.28fr_0.92fr] gap-2.5 flex-1">
        {/* LEFT HALF: 4x2 MONMIX + Channels A/B + Dual LED Meter Bridge + Bass/Treble + REC TRACK */}
        <div
          style={{ borderColor: 'var(--case-border)' }}
          className="case-panel rounded-[4px] p-2 flex flex-col gap-2"
        >
          {/* TOP MATRIX: 4-TRACK MONMIX (GAIN + PAN per track) + Pre-MONMIX TAPE OUT 1-4 */}
          <div
            style={{ borderColor: 'var(--case-border)' }}
            className="case-panel-soft rounded-[4px] border p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <div className="flex items-center gap-2">
                <span
                  style={{ color: 'var(--case-accent)' }}
                  className="text-[10px] font-display font-extrabold tracking-widest"
                >
                  MONMIX (4×2 → BUS REMIX A/B)
                </span>
                <span style={{ color: 'var(--case-ink-muted)' }} className="text-[8px] font-mono">
                  TAPE OUT 1–4 tomados ANTES de MONMIX
                </span>
              </div>
              <span style={{ color: 'var(--case-ink-muted)' }} className="text-[8px] font-mono">
                2 cabezales (sin simul-sync)
              </span>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {extension.monmix.map((mon, tIdx) => {
                const trackNum = (tIdx + 1) as 1 | 2 | 3 | 4;
                const trState = tracks[tIdx];
                const hasAudio = Boolean(trState && trState.recordings.length > 0);
                const isRecArmed = chA.recAssign === trackNum || chB.recAssign === trackNum;
                const isActivelyRec = isRecActive && isRecArmed;
                const isFeedback =
                  feedbackStatus.tracks[tIdx] ||
                  Boolean(liveX15?.feedbackTracks[tIdx]);

                return (
                  <div
                    key={trackNum}
                    data-testid={`x15-monmix-track-${trackNum}`}
                    style={{
                      borderColor: isFeedback
                        ? 'var(--case-danger)'
                        : isActivelyRec
                        ? 'var(--case-danger)'
                        : 'var(--case-border)',
                      backgroundColor: isFeedback ? 'rgba(226, 56, 40, 0.10)' : 'var(--case-panel-2)',
                    }}
                    className="rounded-[3px] border p-1.5 flex flex-col items-center gap-1"
                  >
                    <div className="w-full flex items-center justify-between text-[9px] font-mono font-bold">
                      <span style={{ color: 'var(--case-accent)' }}>{trackNum}</span>
                      <span
                        style={{
                          color: isFeedback
                            ? 'var(--case-danger)'
                            : isActivelyRec
                            ? 'var(--case-danger)'
                            : hasAudio
                            ? 'var(--case-ok)'
                            : 'var(--case-ink-muted)',
                        }}
                        className="text-[7.5px]"
                      >
                        {isFeedback
                          ? 'FB!'
                          : isActivelyRec
                          ? 'REC'
                          : hasAudio
                          ? 'CINTA'
                          : 'VACÍA'}
                      </span>
                    </div>

                    <RotaryKnob
                      label="GAIN"
                      value={mon.gain}
                      min={0}
                      max={1}
                      defaultValue={0.7}
                      step={0.01}
                      capColor={isFeedback ? 'red' : 'dark'}
                      size="xs"
                      darkPanel
                      formatValue={(v) => `${Math.round(v * 100)}%`}
                      onChange={(val) => updateMonmix(tIdx as 0 | 1 | 2 | 3, { gain: val })}
                      onTouchChange={(touched) =>
                        onAutomationTouch?.(`monmix:${trackNum}:gain`, touched)
                      }
                    />

                    <RotaryKnob
                      label="PAN"
                      value={mon.pan}
                      min={-1}
                      max={1}
                      defaultValue={tIdx % 2 === 0 ? -0.6 : 0.6}
                      step={0.05}
                      capColor="dark"
                      size="xs"
                      centerDetent
                      darkPanel
                      formatValue={(v) =>
                        Math.abs(v) < 0.04
                          ? 'C'
                          : v < 0
                          ? `A${Math.round(Math.abs(v) * 10)}`
                          : `B${Math.round(v * 10)}`
                      }
                      onChange={(val) => updateMonmix(tIdx as 0 | 1 | 2 | 3, { pan: val })}
                      onTouchChange={(touched) =>
                        onAutomationTouch?.(`monmix:${trackNum}:pan`, touched)
                      }
                    />

                    {/* Direct Pre-MONMIX Tape Out / Import Track Audio */}
                    <label
                      className="case-drawn-btn w-full text-center py-0.5 text-[7.5px] font-mono cursor-pointer mt-0.5"
                      title={`Importar WAV/MP3 directo en Pista ${trackNum} (TAPE OUT ${trackNum} Pre-MONMIX)`}
                    >
                      Imp P{trackNum}
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={handleTrackFileInput(tIdx as 0 | 1 | 2 | 3)}
                      />
                    </label>
                  </div>
                );
              })}
            </div>
          </div>

          {/* LOWER LEFT & CENTER: Input Controls + Fader A | Dual LED Bridge | Fader B + EQ & REC TRACK */}
          <div className="grid grid-cols-1 md:grid-cols-[1.15fr_0.9fr] gap-2 flex-1">
            {/* Left Sub-block: Channel A & B Input Selectors + Twin Faders + Center Dual LED Meter */}
            <div className="flex flex-col gap-2">
              <div className="grid grid-cols-2 gap-1.5">
                {renderChannelControlsHeader(0)}
                {renderChannelControlsHeader(1)}
              </div>

              <div
                style={{ borderColor: 'var(--case-border)', backgroundColor: 'var(--case-panel-2)' }}
                className="rounded-[4px] border p-2 grid grid-cols-[1fr_74px_1fr] items-center gap-1 flex-1"
              >
                {/* Fader Canal A */}
                <div className="flex flex-col items-center">
                  <LinearFader
                    label="CH A"
                    value={chA.fader}
                    defaultValue={0.7}
                    compact
                    onChange={(val) => updateChannelExt(0, { fader: val })}
                    onTouchChange={(touched) => onAutomationTouch?.('ch:1:fader', touched)}
                  />
                </div>

                {/* Central Vertical Dual -20..+6 dB Peak LED Meter Bridge */}
                <div
                  data-testid="x15-dual-led-meter"
                  style={{ backgroundColor: 'var(--case-well)', borderColor: 'var(--case-border)' }}
                  className="h-[138px] rounded-[3px] border p-1.5 flex flex-col justify-between"
                  title="Medidor LED dual de picos (-20 a +6 dB) de Canales A y B"
                >
                  <div className="flex items-center justify-between text-[7.5px] font-mono font-bold px-0.5">
                    <span style={{ color: meterClipA ? 'var(--case-danger)' : 'var(--case-accent)' }}>
                      A
                    </span>
                    <span style={{ color: 'var(--case-well-muted)' }}>dB</span>
                    <span style={{ color: meterClipB ? 'var(--case-danger)' : 'var(--case-accent)' }}>
                      B
                    </span>
                  </div>

                  <div className="flex-1 flex flex-col justify-between gap-[2px] py-0.5">
                    {X15_LED_SEGMENTS.map((seg) => {
                      const litA = ledLevelA >= seg.threshold || ledPeakA >= seg.threshold;
                      const litB = ledLevelB >= seg.threshold || ledPeakB >= seg.threshold;
                      return (
                        <div
                          key={seg.id}
                          className="grid grid-cols-[10px_1fr_10px] items-center gap-1 flex-1"
                        >
                          <span
                            data-testid={`x15-led-a-${seg.id}`}
                            data-lit={litA ? 'true' : 'false'}
                            style={{
                              backgroundColor: litA ? seg.color : seg.dim,
                              boxShadow: litA ? `0 0 5px ${seg.color}` : undefined,
                            }}
                            className="block h-full rounded-[1px]"
                          />
                          <span
                            style={{
                              color:
                                seg.id === '+6' || seg.id === '+3' || seg.id === '0'
                                  ? 'var(--case-accent)'
                                  : 'var(--case-well-muted)',
                            }}
                            className="text-[7px] font-mono font-bold text-center leading-none tabular-nums"
                          >
                            {seg.label}
                          </span>
                          <span
                            data-testid={`x15-led-b-${seg.id}`}
                            data-lit={litB ? 'true' : 'false'}
                            style={{
                              backgroundColor: litB ? seg.color : seg.dim,
                              boxShadow: litB ? `0 0 5px ${seg.color}` : undefined,
                            }}
                            className="block h-full rounded-[1px]"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Fader Canal B */}
                <div className="flex flex-col items-center">
                  <LinearFader
                    label="CH B"
                    value={chB.fader}
                    defaultValue={0.7}
                    compact
                    onChange={(val) => updateChannelExt(1, { fader: val })}
                    onTouchChange={(touched) => onAutomationTouch?.('ch:2:fader', touched)}
                  />
                </div>
              </div>
            </div>

            {/* Right Sub-block of Mixer: TREBLE (10 kHz) / BASS (100 Hz) + REC TRACK A (1|SAFE|3) & B (2|SAFE|4) */}
            <div
              style={{ borderColor: 'var(--case-border)', backgroundColor: 'var(--case-panel-2)' }}
              className="rounded-[4px] border p-2 flex flex-col justify-between gap-2"
            >
              <div className="grid grid-cols-2 gap-2">
                {([0, 1] as const).map((idx) => {
                  const xCh = idx === 0 ? chA : chB;
                  const chLetter = idx === 0 ? 'A' : 'B';
                  const validTracks: readonly [X15RecAssign, X15RecAssign, X15RecAssign] =
                    idx === 0 ? [1, 'safe', 3] : [2, 'safe', 4];

                  return (
                    <div
                      key={chLetter}
                      className="flex flex-col items-center gap-2 border-r last:border-r-0 border-white/10 pr-1 last:pr-0"
                    >
                      <span
                        style={{ color: 'var(--case-accent)' }}
                        className="text-[9.5px] font-display font-extrabold tracking-wider"
                      >
                        EQ & REC {chLetter}
                      </span>

                      <RotaryKnob
                        label="TREBLE"
                        value={xCh.trebleDb}
                        min={-12}
                        max={12}
                        defaultValue={0}
                        step={0.5}
                        capColor="amber"
                        size="sm"
                        centerDetent
                        darkPanel
                        formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                        onChange={(val) => updateChannelExt(idx, { trebleDb: val })}
                        onTouchChange={(touched) =>
                          onAutomationTouch?.(`ch:${idx + 1}:eqMidHighGainDb`, touched)
                        }
                      />

                      <RotaryKnob
                        label="BASS"
                        value={xCh.bassDb}
                        min={-12}
                        max={12}
                        defaultValue={0}
                        step={0.5}
                        capColor="amber"
                        size="sm"
                        centerDetent
                        darkPanel
                        formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}dB`}
                        onChange={(val) => updateChannelExt(idx, { bassDb: val })}
                        onTouchChange={(touched) =>
                          onAutomationTouch?.(`ch:${idx + 1}:eqLowMidGainDb`, touched)
                        }
                      />

                      <div className="w-full flex flex-col items-center gap-1 pt-1 border-t border-white/10">
                        <span
                          style={{ color: 'var(--case-accent)' }}
                          className="text-[8px] font-display font-bold tracking-wider"
                        >
                          REC TRACK {chLetter}
                        </span>
                        <div
                          role="group"
                          aria-label={`REC TRACK Canal ${chLetter}`}
                          className="case-well grid grid-cols-3 gap-0.5 p-0.5 w-full rounded-[3px]"
                        >
                          {validTracks.map((opt) => {
                            const active = xCh.recAssign === opt;
                            const isSafe = opt === 'safe';
                            return (
                              <button
                                key={String(opt)}
                                type="button"
                                data-testid={`x15-rec-${chLetter}-${opt}`}
                                aria-pressed={active}
                                onClick={() => updateChannelExt(idx, { recAssign: opt })}
                                style={
                                  active
                                    ? {
                                        backgroundColor: isSafe
                                          ? '#454957'
                                          : 'var(--case-danger)',
                                        color: '#ffffff',
                                      }
                                    : { color: 'var(--case-well-muted)' }
                                }
                                className="py-1 text-[8px] font-mono font-bold rounded-[2px] cursor-pointer"
                              >
                                {isSafe ? 'SAFE' : opt}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* POWER & REC Indicators + LINE OUT Summary */}
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/10 text-[8.5px] font-mono">
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1">
                    <span
                      style={{
                        backgroundColor: '#56c246',
                        boxShadow: '0 0 6px rgba(86, 194, 70, 0.8)',
                      }}
                      className="inline-block w-2 h-2 rounded-full border border-black"
                    />
                    <span style={{ color: 'var(--case-ink-muted)' }}>POWER</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <span
                      style={{
                        backgroundColor: isRecActive || isRecReady ? '#ef3324' : '#3a1412',
                        boxShadow:
                          isRecActive || isRecReady ? '0 0 7px rgba(239, 51, 36, 0.9)' : undefined,
                      }}
                      className={`inline-block w-2 h-2 rounded-full border border-black ${
                        isRecReady ? 'case-led-blink' : ''
                      }`}
                    />
                    <span
                      style={{
                        color:
                          isRecActive || isRecReady
                            ? 'var(--case-danger)'
                            : 'var(--case-ink-muted)',
                      }}
                    >
                      REC
                    </span>
                  </div>
                </div>
                <span style={{ color: 'var(--case-ink-muted)' }} className="tabular-nums">
                  LINE OUT L/R:{' '}
                  {((liveLineOut[0]?.peak ?? 0) * 100).toFixed(0)} /{' '}
                  {((liveLineOut[1]?.peak ?? 0) * 100).toFixed(0)}%
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT HALF: Louver Grille + 3-Digit Counter + Translucent Red Acrylic Cassette Door + Pitch + Phones + Piano Keys */}
        <div
          style={{ borderColor: 'var(--case-border)' }}
          className="case-panel rounded-[4px] p-2 flex flex-col gap-2"
        >
          {/* Louver Grille & Counter Bar */}
          <div className="grid grid-cols-[1fr_auto] items-center gap-2">
            <div className="x15-louver-grille h-7 rounded-[2px] px-2 flex items-center justify-between">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[8px] font-mono bg-black/55 px-1 rounded"
              >
                {activeProfile.shortName} · {cassette.lengthCode} (70 µs)
              </span>
              <button
                type="button"
                onClick={onOpenCassetteDialog}
                className="case-drawn-btn px-1.5 py-0.5 text-[8px] font-mono cursor-pointer"
              >
                Cassettes
              </button>
            </div>

            <div className="flex items-center gap-1">
              <div
                data-testid="x15-tape-counter"
                style={{ backgroundColor: '#090a0c', borderColor: '#2d3039' }}
                className="px-2 py-1 rounded-[2px] border font-mono text-[13px] font-bold tracking-[0.18em] tabular-nums text-[#f0ece2]"
              >
                {counterText}
              </div>
              <button
                type="button"
                onClick={onResetCounter}
                className="case-drawn-btn px-1.5 py-1 text-[8px] font-mono cursor-pointer"
                title="Poner contador mecánico a 000"
              >
                RESET
              </button>
            </div>
          </div>

          {/* Translucent Red Acrylic Cassette Door */}
          <div
            data-testid="x15-red-cassette-door"
            className="x15-cassette-red-door rounded-[4px] p-2 flex flex-col gap-1.5 relative overflow-hidden"
          >
            <svg
              viewBox="0 0 280 120"
              className="w-full h-[112px] block"
              aria-label="Ventana acrílica roja de cassette Fostex X-15"
            >
              <rect
                x="14"
                y="10"
                width="252"
                height="100"
                rx="6"
                fill="rgba(16, 12, 13, 0.88)"
                stroke="rgba(255, 190, 175, 0.25)"
                strokeWidth="1.2"
              />
              {/* Label */}
              <rect
                x="34"
                y="18"
                width="212"
                height="24"
                rx="2"
                fill="rgba(235, 224, 210, 0.9)"
              />
              <text
                x="42"
                y="33"
                fill="#1b1413"
                fontSize="8.5"
                fontFamily="monospace"
                fontWeight="bold"
              >
                {cassette.shellState.label.slice(0, 20)} · {cassette.lengthCode} · CrO₂ 70µs
              </text>

              {/* Tape Window Cutout */}
              <rect
                x="34"
                y="45"
                width="212"
                height="48"
                rx="4"
                fill="#0b0808"
                stroke="#3a1c19"
                strokeWidth="1"
              />

              {/* Supply Pack + Rotating Hub */}
              <circle
                cx="72"
                cy="60"
                r={supplyPackPx}
                fill="#221514"
                stroke="#412422"
                strokeWidth="1"
              />
              <g ref={leftSpoolRef}>
                <circle cx="72" cy="60" r="14" fill="#d8ccc2" stroke="#181212" strokeWidth="1.5" />
                <circle cx="72" cy="60" r="7" fill="#181212" />
                {HUB_TEETH.map((deg) => (
                  <rect
                    key={deg}
                    x="70.7"
                    y="47.5"
                    width="2.6"
                    height="5.5"
                    fill="#181212"
                    transform={`rotate(${deg} 72 60)`}
                  />
                ))}
              </g>

              {/* Take-up Pack + Rotating Hub */}
              <circle
                cx="208"
                cy="60"
                r={takeUpPackPx}
                fill="#221514"
                stroke="#412422"
                strokeWidth="1"
              />
              <g ref={rightSpoolRef}>
                <circle cx="208" cy="60" r="14" fill="#d8ccc2" stroke="#181212" strokeWidth="1.5" />
                <circle cx="208" cy="60" r="7" fill="#181212" />
                {HUB_TEETH.map((deg) => (
                  <rect
                    key={deg}
                    x="206.7"
                    y="47.5"
                    width="2.6"
                    height="5.5"
                    fill="#181212"
                    transform={`rotate(${deg} 208 60)`}
                  />
                ))}
              </g>

              {/* Bottom Head Bridge Silhouette */}
              <polygon
                points="46,110 234,110 226,95 54,95"
                fill="#171111"
                stroke="rgba(255, 160, 140, 0.25)"
              />
              <text
                x="140"
                y="105"
                textAnchor="middle"
                fill="rgba(255, 224, 214, 0.78)"
                fontSize="7"
                fontFamily="monospace"
              >
                1⅞ ips · 3180/70 µs · ±0.10% W&amp;F
              </text>
            </svg>
          </div>

          {/* Fostex X-15 Brand Strip */}
          <div className="x15-orange-badge rounded-[2px] px-2.5 py-0.5 flex items-center justify-between text-[9px] font-display font-extrabold tracking-wider">
            <span>DOLBY B NR</span>
            <span>X-15 MULTITRACKER</span>
            <span>FOSTEX</span>
          </div>

          {/* Independent PHONES LEVEL + PITCH ±15% */}
          <div
            style={{ borderColor: 'var(--case-border)', backgroundColor: 'var(--case-panel-2)' }}
            className="rounded-[4px] border p-2 grid grid-cols-[auto_1fr] items-center gap-3"
          >
            <RotaryKnob
              label="PHONES"
              value={extension.phonesLevel}
              min={0}
              max={1}
              defaultValue={0}
              step={0.01}
              capColor="dark"
              size="sm"
              darkPanel
              formatValue={(v) => `${Math.round(v * 100)}%`}
              onChange={onSetPhonesLevel}
              onTouchChange={(touched) => onAutomationTouch?.('master:phonesLevel', touched)}
            />

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[8.5px] font-mono">
                <span style={{ color: 'var(--case-accent)' }} className="font-bold">
                  PITCH (±15 %)
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="tabular-nums font-bold">
                    {liveTransport.pitchFraction >= 0 ? '+' : ''}
                    {(liveTransport.pitchFraction * 100).toFixed(1)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => onSetPitch(0)}
                    className="case-drawn-btn px-1 py-0 text-[7.5px] cursor-pointer"
                  >
                    0%
                  </button>
                </div>
              </div>
              <input
                type="range"
                aria-label="Control de Pitch ±15%"
                data-testid="x15-pitch-slider"
                min={-0.15}
                max={0.15}
                step={0.005}
                value={liveTransport.pitchFraction}
                onChange={(e) => onSetPitch(Number(e.target.value))}
                className="case-range w-full cursor-pointer"
              />
              <div
                style={{ color: 'var(--case-ink-muted)' }}
                className="flex items-center justify-between text-[7.5px] font-mono"
              >
                <span>-15%</span>
                <span>1⅞ ips (4,75 cm/s)</span>
                <span>+15%</span>
              </div>
            </div>
          </div>

          {/* Mechanical Piano Keys: RECORD (wide) + PLAY / REWIND / FFWD / STOP / PAUSE */}
          <div className="grid grid-cols-[1.35fr_repeat(5,1fr)] gap-1 pt-0.5">
            <button
              type="button"
              data-testid="transport-record-btn"
              aria-pressed={isRecActive || isRecReady}
              onClick={onRecord}
              onContextMenu={(e) => {
                e.preventDefault();
                onRecordReady();
              }}
              className={`x15-piano-key py-2.5 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer ${
                isRecActive || isRecReady ? 'x15-piano-key-pressed' : ''
              }`}
              title="Iniciar grabación en las pistas seleccionadas (clic derecho: armar Record Ready)"
            >
              <span
                style={{
                  backgroundColor: isRecActive || isRecReady ? '#ff3a29' : '#581914',
                  boxShadow: isRecActive ? '0 0 6px #ff3a29' : undefined,
                }}
                className="w-2.5 h-1 rounded-full"
              />
              <span
                style={{ color: 'var(--case-accent)' }}
                className="text-[8.5px] font-display font-extrabold tracking-wider"
              >
                RECORD
              </span>
            </button>

            <button
              type="button"
              data-testid="transport-play-btn"
              aria-pressed={isPlayActive}
              onClick={onPlay}
              className={`x15-piano-key py-2.5 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer ${
                isPlayActive ? 'x15-piano-key-pressed' : ''
              }`}
            >
              <span
                style={{
                  backgroundColor: isPlayActive ? '#6ec44b' : '#23331e',
                  boxShadow: isPlayActive ? '0 0 5px #6ec44b' : undefined,
                }}
                className="w-2 h-1 rounded-full"
              />
              <span className="text-[8px] font-display font-bold">PLAY</span>
            </button>

            <button
              type="button"
              data-testid="transport-rew-btn"
              aria-pressed={isRewActive}
              onClick={onRewind}
              className={`x15-piano-key py-2.5 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer ${
                isRewActive ? 'x15-piano-key-pressed' : ''
              }`}
            >
              <span
                style={{ backgroundColor: isRewActive ? '#f1962b' : '#2a2a30' }}
                className="w-2 h-1 rounded-full"
              />
              <span className="text-[8px] font-display font-bold">REW</span>
            </button>

            <button
              type="button"
              data-testid="transport-ff-btn"
              aria-pressed={isFfActive}
              onClick={onFastForward}
              className={`x15-piano-key py-2.5 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer ${
                isFfActive ? 'x15-piano-key-pressed' : ''
              }`}
            >
              <span
                style={{ backgroundColor: isFfActive ? '#f1962b' : '#2a2a30' }}
                className="w-2 h-1 rounded-full"
              />
              <span className="text-[8px] font-display font-bold">FFWD</span>
            </button>

            <button
              type="button"
              data-testid="transport-stop-btn"
              aria-pressed={isStopActive}
              onClick={onStop}
              className={`x15-piano-key py-2.5 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer ${
                isStopActive ? 'x15-piano-key-pressed' : ''
              }`}
            >
              <span
                style={{ backgroundColor: isStopActive ? '#d4cfc4' : '#2a2a30' }}
                className="w-2 h-1 rounded-full"
              />
              <span className="text-[8px] font-display font-bold">STOP</span>
            </button>

            <button
              type="button"
              data-testid="transport-pause-btn"
              aria-pressed={isPauseActive}
              onClick={onPause}
              className={`x15-piano-key py-2.5 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer ${
                isPauseActive ? 'x15-piano-key-pressed' : ''
              }`}
            >
              <span
                style={{ backgroundColor: isPauseActive ? '#f1962b' : '#2a2a30' }}
                className="w-2 h-1 rounded-full"
              />
              <span className="text-[8px] font-display font-bold">PAUSE</span>
            </button>
          </div>

          {recordingError && (
            <div
              role="alert"
              style={{
                backgroundColor: 'rgba(226, 56, 40, 0.16)',
                borderColor: 'var(--case-danger)',
                color: '#ffd7d2',
              }}
              className="px-2 py-1 rounded-[3px] border text-[9px] font-mono"
            >
              {recordingError}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Full-Width Tape Timeline & Track Activity Scrubber */}
      <div className="px-2 pb-2">
        <TapeTimelinePanel
          cassette={cassette}
          transport={liveTransport}
          subscribeLiveTelemetry={subscribeLiveTelemetry}
          tracks={tracks}
          signalActivity={signalActivity}
          loop={loop}
          loopError={loopError}
          nominalSpeedMetersPerSec={0.047625}
          counterDigits={3}
          onSeekMeters={onSeekMeters}
          onSetLoopIn={onSetLoopIn}
          onSetLoopOut={onSetLoopOut}
          onClearLoop={onClearLoop}
          onToggleLoop={onToggleLoop}
          variant="clarion"
        />
      </div>
    </div>
  );
};
