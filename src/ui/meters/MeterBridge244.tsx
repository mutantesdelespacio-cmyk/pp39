import React, { useEffect, useState } from 'react';
import {
  ChannelMeterStageId,
  ChannelTripleMeterTelemetry,
  formatMeterDb,
  StageMeterTelemetry,
  vuRatioToRmsDbfs,
  vuRatioToVuDb,
  zeroVuRelativePeakToDbfs,
} from '../../dsp/metering/ChannelMeter';
import { KernelTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import {
  FostexMeterMode,
  RecordingMode,
  TrackRecordState,
} from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  ChannelMixerState,
  TransportStateName,
} from '../../session/Session';
import { VuMeter, vuLinearToBarFraction } from './VuMeter';

interface MeterBridge244Props {
  telemetry: KernelTelemetrySnapshot;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  dbxEnabled: boolean;
  recordingMode: RecordingMode;
  micConnected: boolean;
  connectedDeviceSummary?: string | null;
  availablePhysicalInputs: number;
  hasTestSynthChannel?: boolean;
  audioInputError?: string | null;
  hardwareConfig?: PortastudioHardwareConfig;
  channels?: readonly ChannelMixerState[];
  transportState?: TransportStateName;
  dbxTracks12Enabled?: boolean;
  dbxTracks34Enabled?: boolean;
  dbxTrack4SyncBypass?: boolean;
  fostexMeterMode?: FostexMeterMode;
  trackRecStates?: readonly TrackRecordState[];
  dolbyCServiceBypass?: boolean;
  onToggleDbx: (enabled: boolean) => void;
  onChangeDbxSwitches?: (patch: {
    tracks12?: boolean;
    tracks34?: boolean;
    track4SyncBypass?: boolean;
  }) => void;
  onChangeFostexMeterMode?: (mode: FostexMeterMode) => void;
  onChangeFostexTrackRecordState?: (
    trackIndex: 0 | 1 | 2 | 3,
    state: TrackRecordState
  ) => void;
  onChangeRecordingMode: (mode: RecordingMode) => void;
  onConnectMicrophone: () => void;
  onDismissAudioInputError?: () => void;
  onTriggerSynthNote: (freqHz: number) => void;
}

type BridgeMeterStageId = Exclude<ChannelMeterStageId, 'input'>;
type BridgeMeterFocus = 'auto' | BridgeMeterStageId;

const SYNTH_NOTES = [
  { label: 'C3', freq: 130.81 },
  { label: 'E3', freq: 164.81 },
  { label: 'G3', freq: 196.0 },
  { label: 'A3', freq: 220.0 },
  { label: 'C4', freq: 261.63 },
  { label: 'D4', freq: 293.66 },
  { label: 'E4', freq: 329.63 },
  { label: 'G4', freq: 392.0 },
];

const ZERO_VU_FRAC = vuLinearToBarFraction(1.0); // ~0.708
const PLUS_3VU_FRAC = vuLinearToBarFraction(1.41254); // ~0.910

const STAGE_META: ReadonlyArray<{
  id: BridgeMeterStageId;
  shortLabel: string;
  fullLabel: string;
  badge: string;
  description: string;
}> = [
  {
    id: 'record',
    shortLabel: 'RECORD',
    fullLabel: 'RECORD LEVEL',
    badge: 'REC',
    description: 'Señal efectiva inmediatamente antes de escritura en cinta (Preamp + EQ + Routing + Bus/Master + NR + Etapa Cinta)',
  },
  {
    id: 'tapePlayback',
    shortLabel: 'TAPE PB',
    fullLabel: 'TAPE PLAYBACK',
    badge: 'PB',
    description: 'Lectura real desde cinta + cabezal + de-énfasis + decodificación NR hacia el mixer',
  },
];

interface StageBarRowProps {
  shortLabel: string;
  fullLabel: string;
  description: string;
  meter: StageMeterTelemetry;
  selected: boolean;
  onSelect: () => void;
}

const StageBarRow: React.FC<StageBarRowProps> = React.memo(({
  shortLabel,
  fullLabel,
  description,
  meter,
  selected,
  onSelect,
}) => {
  const instFrac = vuLinearToBarFraction(meter.instant);
  const vuFrac = vuLinearToBarFraction(meter.vu);
  const peakFrac = vuLinearToBarFraction(meter.peak);
  const vuDb = vuRatioToVuDb(meter.vu);
  const peakDbfs = zeroVuRelativePeakToDbfs(meter.peak);
  const instDbfs = vuRatioToRmsDbfs(meter.instant);

  return (
    <button
      type="button"
      onClick={onSelect}
      title={`${fullLabel} — ${description}\nInst: ${formatMeterDb(instDbfs)} dBFS · VU: ${formatMeterDb(vuDb)} VU · Pico: ${formatMeterDb(peakDbfs)} dBFS${meter.clip ? ' · CLIP ACTIVO' : ''}`}
      aria-label={`${fullLabel}: ${formatMeterDb(vuDb)} VU, pico ${formatMeterDb(peakDbfs)} dBFS${meter.clip ? ', clipping' : ''}`}
      style={{
        borderColor: selected ? 'var(--case-accent)' : 'var(--case-border-muted)',
        backgroundColor: selected ? 'rgba(224, 122, 31, 0.14)' : 'rgba(0, 0, 0, 0.22)',
      }}
      className="w-full flex items-center gap-1 px-1 py-[1.5px] rounded-[2px] border text-left cursor-pointer hover:brightness-110 transition-colors"
    >
      <span
        style={{
          color: selected ? 'var(--case-accent)' : 'var(--case-ink-muted)',
        }}
        className="w-[37px] text-[6.5px] shrink-0 font-display font-bold tracking-wider whitespace-nowrap leading-none"
      >
        {shortLabel}
      </span>

      {/* Mini escala analógica retroiluminada: relleno = Instantáneo, cursor negro = VU (~300ms), pip rojo = Peak */}
      <div
        className="relative flex-1 h-[7px] rounded-[1.5px] vu-glass overflow-hidden"
      >
        {/* Zona roja sobre 0 VU */}
        <div
          style={{
            left: `${(ZERO_VU_FRAC * 100).toFixed(1)}%`,
            right: 0,
            backgroundColor: 'rgba(191, 38, 27, 0.2)',
          }}
          className="absolute inset-y-0 pointer-events-none"
        />
        {/* Marca 0 VU */}
        <div
          style={{
            left: `${(ZERO_VU_FRAC * 100).toFixed(1)}%`,
            backgroundColor: 'var(--case-vu-red)',
          }}
          className="absolute inset-y-0 w-[1px] opacity-65 pointer-events-none"
        />
        {/* Marca +3 VU */}
        <div
          style={{
            left: `${(PLUS_3VU_FRAC * 100).toFixed(1)}%`,
            backgroundColor: 'var(--case-vu-red)',
          }}
          className="absolute inset-y-0 w-[1px] opacity-40 pointer-events-none"
        />
        {/* Nivel instantáneo (barra rápida) */}
        <div
          style={{
            width: `${(instFrac * 100).toFixed(1)}%`,
            backgroundColor:
              meter.clip || meter.instant > 1.4125
                ? 'var(--case-vu-red)'
                : meter.instant > 1.0
                ? 'var(--case-accent)'
                : 'rgba(30, 25, 18, 0.42)',
          }}
          className="absolute inset-y-0 left-0 pointer-events-none"
        />
        {/* Nivel promedio VU ~300 ms (aguja vertical) */}
        {vuFrac > 0.004 && (
          <div
            style={{
              left: `calc(${(vuFrac * 100).toFixed(1)}% - 1px)`,
              backgroundColor: 'var(--case-vu-ink)',
            }}
            className="absolute inset-y-0 w-[1.8px] pointer-events-none"
          />
        )}
        {/* Pico máximo (pip rojo retenido) */}
        {peakFrac > 0.004 && (
          <div
            style={{
              left: `calc(${(Math.min(0.985, peakFrac) * 100).toFixed(1)}% - 1px)`,
              backgroundColor: 'var(--case-vu-red)',
            }}
            className="absolute inset-y-0 w-[1.5px] pointer-events-none"
          />
        )}
      </div>

      <span
        style={{
          color: meter.clip
            ? 'var(--case-danger)'
            : meter.vu >= 1.0
            ? 'var(--case-accent)'
            : 'var(--case-ink)',
        }}
        className="w-[26px] text-[6.5px] shrink-0 text-right font-mono font-bold tabular-nums leading-none"
      >
        {formatMeterDb(vuDb)}
      </span>

      <span
        aria-label={meter.clip ? `${fullLabel} clipping activo` : `${fullLabel} sin clipping`}
        style={{
          backgroundColor: meter.clip ? 'var(--case-danger)' : 'transparent',
          borderColor: 'var(--case-danger)',
        }}
        className="w-[5px] h-[5px] rounded-full border shrink-0"
      />
    </button>
  );
});

export function resolveAutoStageForChannel(
  chIdx: number,
  triple: ChannelTripleMeterTelemetry,
  channelState?: ChannelMixerState,
  transportState?: TransportStateName,
  isArmedTrack = false
): { stageId: BridgeMeterStageId; badge: string; meter: StageMeterTelemetry } {
  const isRecordingState =
    transportState === 'RECORD' ||
    transportState === 'RECORD_READY' ||
    transportState === 'RECORD_PAUSE';
  if (isRecordingState && (isArmedTrack || triple.record.peak > 1e-5 || triple.record.clip)) {
    return { stageId: 'record', badge: 'REC', meter: triple.record };
  }
  if (
    triple.tapePlayback.peak > 1e-5 ||
    triple.tapePlayback.clip ||
    (!isArmedTrack && channelState?.inputSelect === 'tape')
  ) {
    return { stageId: 'tapePlayback', badge: 'PB', meter: triple.tapePlayback };
  }
  void chIdx;
  return { stageId: 'record', badge: 'REC', meter: triple.record };
}

export const MeterBridge244: React.FC<MeterBridge244Props> = React.memo(({
  telemetry,
  subscribeLiveTelemetry,
  dbxEnabled,
  recordingMode,
  micConnected,
  connectedDeviceSummary,
  availablePhysicalInputs,
  hasTestSynthChannel = false,
  audioInputError = null,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  channels,
  transportState,
  dbxTracks12Enabled = true,
  dbxTracks34Enabled = true,
  dbxTrack4SyncBypass = false,
  fostexMeterMode = 'recorder',
  trackRecStates = ['safe', 'safe', 'safe', 'safe'] as readonly TrackRecordState[],
  dolbyCServiceBypass = false,
  onToggleDbx,
  onChangeDbxSwitches,
  onChangeFostexMeterMode,
  onChangeFostexTrackRecordState,
  onChangeRecordingMode,
  onConnectMicrophone,
  onDismissAudioInputError,
  onTriggerSynthNote,
}) => {
  const [liveTelemetry, setLiveTelemetry] = useState<KernelTelemetrySnapshot>(telemetry);
  const [liveTransportState, setLiveTransportState] = useState<TransportStateName | undefined>(transportState);
  const [meterFocus, setMeterFocus] = useState<BridgeMeterFocus>('auto');
  const [expandedTriVu, setExpandedTriVu] = useState(false);

  useEffect(() => {
    setLiveTelemetry(telemetry);
  }, [telemetry]);

  useEffect(() => {
    setLiveTransportState(transportState);
  }, [transportState]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      setLiveTelemetry(live.telemetry);
      setLiveTransportState(live.transport.state);
    });
  }, [subscribeLiveTelemetry]);

  const activeTelemetry = liveTelemetry;
  const isFostex250 = Boolean(hardwareConfig.controls.hasRecorderMixerMeterSwitch);
  const isDolbyC = hardwareConfig.noiseReduction.system === 'dolby-c';
  const showDbxSwitch =
    hardwareConfig.controls.hasDbxSwitch &&
    hardwareConfig.noiseReduction.system === 'dbx-type-ii';
  const showRearDbxSwitches =
    showDbxSwitch && Boolean(hardwareConfig.controls.hasRearDbxSwitches);
  const showTrack4SyncBypass =
    showRearDbxSwitches && Boolean(hardwareConfig.controls.hasRearTrack4DbxSyncBypass);
  const isDolbyB = hardwareConfig.noiseReduction.system === 'dolby-b';
  const showFourChRec = hardwareConfig.controls.hasFourChannelRecMode;
  const trackLabelPrefix = hardwareConfig.controls.channelCount > 4 ? 'TRK' : 'CH';
  const overloadParam = hardwareConfig.preamp.overloadLedAboveNominalDb;
  const hasOverloadLed = hardwareConfig.preamp.hasOverloadLed !== false;
  const overloadStatusText =
    overloadParam.certainty === 'VERIFIED' ? 'verif.' : 'aprox.';

  return (
    <div
      style={{ borderColor: 'var(--case-border)' }}
      className="machine-bridge rounded-[4px] border-[1.5px] px-2 py-[3px] flex flex-col gap-[3px]"
    >
      {/* Meter Stage Selector & Calibration Reference Header */}
      <div
        style={{ borderColor: 'var(--case-border-muted)' }}
        className="flex flex-wrap items-center justify-between gap-1 pb-0.5 border-b"
      >
        <div className="flex items-center gap-1 flex-wrap">
          {isFostex250 ? (
            <>
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[7.5px] font-display font-bold tracking-wider uppercase whitespace-nowrap"
              >
                4 VU METERS:
              </span>
              <div className="case-well flex items-center gap-0.5 p-[1.5px]">
                {(
                  [
                    { id: 'recorder', label: 'RECORDER (T1–4)' },
                    { id: 'mixer', label: 'MIXER (BUS 1–4)' },
                  ] as const
                ).map((opt) => {
                  const active = fostexMeterMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`fostex-meter-mode-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => onChangeFostexMeterMode?.(opt.id)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                            }
                          : { color: 'var(--case-well-muted)' }
                      }
                      className="px-1.5 py-0 text-[7.5px] font-display font-bold rounded-[2px] whitespace-nowrap cursor-pointer"
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[7.5px] font-display font-bold tracking-wider uppercase whitespace-nowrap"
              >
                VU CANAL:
              </span>
              <div className="case-well flex items-center gap-0.5 p-[1.5px]">
                {(
                  [
                    { id: 'auto', label: 'AUTO' },
                    { id: 'record', label: 'RECORD' },
                    { id: 'tapePlayback', label: 'TAPE PB' },
                  ] as const
                ).map((opt) => {
                  const active = meterFocus === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setMeterFocus(opt.id)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                            }
                          : { color: 'var(--case-well-muted)' }
                      }
                      className="px-1.5 py-0 text-[7.5px] font-display font-bold rounded-[2px] whitespace-nowrap cursor-pointer"
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                aria-expanded={expandedTriVu}
                onClick={() => setExpandedTriVu((v) => !v)}
                style={
                  expandedTriVu
                    ? {
                        backgroundColor: 'var(--case-btn-bg)',
                        color: 'var(--case-accent)',
                        borderColor: 'var(--case-accent)',
                      }
                    : undefined
                }
                className="case-drawn-btn px-1.5 py-0 text-[7.5px] font-mono font-bold whitespace-nowrap cursor-pointer"
                title="Expandir los 8 medidores de aguja completos (RECORD y TAPE PLAYBACK por canal)"
              >
                {expandedTriVu ? 'Vista Compacta' : '8 VU + dBFS'}
              </button>
            </>
          )}
        </div>

        <span
          style={{ color: 'var(--case-ink-muted)' }}
          className="text-[7px] font-mono tabular-nums whitespace-nowrap"
          title="0 VU equivale a -20,0 dBFS pico digital interno (-23,0 dBFS RMS senoidal, aproximación configurable). Barra = instantáneo · Aguja = VU 300ms · Rojo = Peak dBFS."
        >
          {isFostex250
            ? fostexMeterMode === 'mixer'
              ? 'MIXER: VU 1–2 Mezcla L/R · VU 3–4 Buses 3–4'
              : 'RECORDER: Pistas 1–4 (-10 dBV nom. / +15 dBV máx.)'
            : hasOverloadLed
            ? `0 VU = -20 dBFS pico (aprox.) · OL +${overloadParam.value} dB (${overloadStatusText})`
            : `0 VU = -20 dBFS pico (aprox.) · Máx ${hardwareConfig.preamp.maxInputVolts.value} V RMS (sin LED OL)`}
        </span>
      </div>

      {/* 4 Channel/Track VU Columns (+ 2 Master VU Meters on TASCAM/TEAC; Fostex 250 has 4 VU meters total) */}
      <div
        style={{ borderColor: 'var(--case-border-muted)' }}
        className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-1 pb-[3px] border-b"
      >
        <div className="flex-1 grid grid-cols-2 sm:grid-cols-4 gap-1 min-w-0">
          {(() => {
            const armedIndices = channels
              ? hardwareConfig.recording.resolveRouting(
                  recordingMode,
                  channels,
                  availablePhysicalInputs
                ).armedTrackIndices
              : [];
            return activeTelemetry.channelMeters.map((triple, idx) => {
              const chState = channels?.[idx];
              const trRecState: TrackRecordState = trackRecStates[idx] ?? 'safe';
              const isArmedTrack = isFostex250
                ? trRecState !== 'safe'
                : armedIndices.includes(idx as 0 | 1 | 2 | 3);

              const busMeter = activeTelemetry.busMeters?.[idx] ?? triple.record;
              const selectedStage = isFostex250
                ? fostexMeterMode === 'mixer'
                  ? {
                      stageId: 'record' as BridgeMeterStageId,
                      badge: idx === 0 ? 'B1/L' : idx === 1 ? 'B2/R' : `B${idx + 1}`,
                      meter: busMeter,
                    }
                  : trRecState === 'record' || trRecState === 'record-ready'
                  ? {
                      stageId: 'record' as BridgeMeterStageId,
                      badge: trRecState === 'record' ? 'REC' : 'RDY',
                      meter: triple.record,
                    }
                  : {
                      stageId: 'tapePlayback' as BridgeMeterStageId,
                      badge: 'PB',
                      meter: triple.tapePlayback,
                    }
                : meterFocus === 'auto'
                ? resolveAutoStageForChannel(
                    idx,
                    triple,
                    chState,
                    liveTransportState,
                    isArmedTrack
                  )
                : {
                    stageId: meterFocus,
                    badge:
                      STAGE_META.find((m) => m.id === meterFocus)?.badge ?? 'REC',
                    meter: triple[meterFocus],
                  };
              const activeMeter = selectedStage.meter;
              const activePeakDbfs = zeroVuRelativePeakToDbfs(activeMeter.peak);
              const isOver3VuOrClip = activeMeter.clip || activeMeter.peak > 1.41254;
              const vuTitleLabel = isFostex250
                ? fostexMeterMode === 'mixer'
                  ? idx === 0
                    ? 'BUS 1 (MIX L)'
                    : idx === 1
                    ? 'BUS 2 (MIX R)'
                    : `BUS ${idx + 1}`
                  : `PISTA ${idx + 1} · ${selectedStage.badge}`
                : `${trackLabelPrefix} ${idx + 1} · ${selectedStage.badge}`;

              return (
                <div
                  key={idx}
                  className="flex flex-col items-center gap-[1.5px] min-w-0"
                >
                  <VuMeter
                    label={vuTitleLabel}
                    stageTag={selectedStage.badge}
                    level={activeMeter.vu}
                    peakLevel={activeMeter.peak}
                    peak={isOver3VuOrClip}
                    compact={!isFostex250}
                    wide={isFostex250}
                  />

                  <span
                    style={{
                      color: activeMeter.clip
                        ? 'var(--case-danger)'
                        : 'var(--case-ink-muted)',
                    }}
                    className="w-full max-w-full truncate text-center text-[6px] font-mono tabular-nums whitespace-nowrap leading-none"
                    title={`PK ${formatMeterDb(activePeakDbfs)} dBFS · ${formatMeterDb(vuRatioToVuDb(activeMeter.vu))} VU`}
                  >
                    PK {formatMeterDb(activePeakDbfs)} · {formatMeterDb(vuRatioToVuDb(activeMeter.vu))} VU
                  </span>

                  {isFostex250 ? (
                    <div
                      style={{
                        borderColor: 'var(--case-border-muted)',
                        backgroundColor: 'rgba(0,0,0,0.22)',
                      }}
                      className="w-full rounded-[3px] border px-1 py-[2px] flex flex-col gap-[2px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          style={{ color: 'var(--case-ink-muted)' }}
                          className="text-[6.5px] font-display font-bold tracking-wider"
                        >
                          PISTA {idx + 1}
                        </span>
                        <div className="flex items-center gap-1">
                          <span
                            data-testid={`fostex-track-${idx + 1}-rec-led`}
                            aria-label={
                              trRecState === 'record'
                                ? `Pista ${idx + 1} grabando (LED fijo)`
                                : trRecState === 'record-ready'
                                ? `Pista ${idx + 1} preparada (LED parpadeando)`
                                : `Pista ${idx + 1} protegida (LED apagado)`
                            }
                            style={{
                              backgroundColor:
                                trRecState === 'record'
                                  ? 'var(--case-danger)'
                                  : trRecState === 'record-ready'
                                  ? 'var(--case-accent)'
                                  : 'transparent',
                              borderColor:
                                trRecState === 'record-ready'
                                  ? 'var(--case-accent)'
                                  : 'var(--case-danger)',
                            }}
                            className={`w-2 h-2 rounded-full border-[1.5px] ${
                              trRecState === 'record-ready' ? 'case-led-blink' : ''
                            }`}
                          />
                          <span
                            style={{
                              color:
                                trRecState === 'record'
                                  ? 'var(--case-danger)'
                                  : trRecState === 'record-ready'
                                  ? 'var(--case-accent)'
                                  : 'var(--case-ink-muted)',
                            }}
                            className="text-[6.5px] font-mono font-bold"
                          >
                            {trRecState === 'record'
                              ? 'REC'
                              : trRecState === 'record-ready'
                              ? 'READY'
                              : 'SAFE'}
                          </span>
                        </div>
                      </div>
                      <div className="grid grid-cols-3 gap-[1px]">
                        {(
                          [
                            { id: 'safe', label: 'SAFE' },
                            { id: 'record-ready', label: 'RDY' },
                            { id: 'record', label: 'REC' },
                          ] as const
                        ).map((st) => {
                          const active = trRecState === st.id;
                          return (
                            <button
                              key={st.id}
                              type="button"
                              data-testid={`fostex-track-${idx + 1}-state-${st.id}`}
                              aria-pressed={active}
                              onClick={() =>
                                onChangeFostexTrackRecordState?.(idx as 0 | 1 | 2 | 3, st.id)
                              }
                              style={
                                active
                                  ? st.id === 'record'
                                    ? {
                                        backgroundColor: 'var(--case-danger)',
                                        color: 'var(--case-danger-ink)',
                                      }
                                    : st.id === 'record-ready'
                                    ? {
                                        backgroundColor: 'var(--case-accent)',
                                        color: 'var(--case-accent-ink)',
                                      }
                                    : {
                                        backgroundColor: 'var(--case-btn-bg)',
                                        color: 'var(--case-btn-ink)',
                                      }
                                  : { color: 'var(--case-well-muted)' }
                              }
                              className="py-[1px] text-[6.5px] font-mono font-bold rounded-[2px] cursor-pointer leading-none"
                            >
                              {st.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="w-full flex flex-col gap-[1px]">
                      {STAGE_META.map((meta) => (
                        <StageBarRow
                          key={meta.id}
                          shortLabel={meta.shortLabel}
                          fullLabel={`CH ${idx + 1} ${meta.fullLabel}`}
                          description={meta.description}
                          meter={triple[meta.id]}
                          selected={selectedStage.stageId === meta.id}
                          onSelect={() =>
                            setMeterFocus((prev) => (prev === meta.id ? 'auto' : meta.id))
                          }
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            });
          })()}
        </div>

        {!isFostex250 && (
          <div
            style={{ borderColor: 'var(--case-border-muted)' }}
            className="flex flex-col items-center gap-0.5 pl-1.5 border-l shrink-0"
          >
            <div className="flex items-center gap-1">
              <VuMeter
                label="MASTER L"
                level={activeTelemetry.masterMeters[0].vu}
                peakLevel={activeTelemetry.masterMeters[0].peak}
                peak={
                  activeTelemetry.busOverloadL ||
                  activeTelemetry.masterMeters[0].clip ||
                  activeTelemetry.masterMeters[0].peak > 1.41254
                }
                compact
                showNumericReadout
              />
              <VuMeter
                label="MASTER R"
                level={activeTelemetry.masterMeters[1].vu}
                peakLevel={activeTelemetry.masterMeters[1].peak}
                peak={
                  activeTelemetry.busOverloadR ||
                  activeTelemetry.masterMeters[1].clip ||
                  activeTelemetry.masterMeters[1].peak > 1.41254
                }
                compact
                showNumericReadout
              />
            </div>
            <div
              style={{ color: 'var(--case-ink-muted)' }}
              className="text-[6.5px] font-mono leading-tight text-center max-w-[172px]"
            >
              Barra: Inst · Aguja: VU 300ms · Rojo: Pico dBFS
            </div>
          </div>
        )}
      </div>

      {/* Expandable 12-Meter Analog Needle Matrix + Detailed Inst / VU / Peak dBFS Readout */}
      {expandedTriVu && (
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="case-panel-soft p-1.5 flex flex-col gap-1 border-b"
        >
          {STAGE_META.map((stageMeta) => (
            <div key={stageMeta.id} className="flex flex-col gap-0.5">
              <div className="flex items-center justify-between gap-2">
                <span
                  style={{ color: 'var(--case-accent)' }}
                  className="text-[7.5px] font-display font-bold tracking-wider uppercase"
                >
                  {stageMeta.fullLabel}
                </span>
                <span
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[6.5px] font-mono truncate"
                >
                  {stageMeta.description}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1">
                {activeTelemetry.channelMeters.map((triple, idx) => {
                  const m = triple[stageMeta.id];
                  const instDbfs = vuRatioToRmsDbfs(m.instant);
                  const vuDb = vuRatioToVuDb(m.vu);
                  const peakDbfs = zeroVuRelativePeakToDbfs(m.peak);
                  return (
                    <div
                      key={idx}
                      style={{ borderColor: 'var(--case-border-muted)' }}
                      className="flex flex-col items-center p-1 rounded-[3px] border bg-black/20"
                    >
                      <VuMeter
                        label={`CH ${idx + 1} · ${stageMeta.badge}`}
                        stageTag={stageMeta.badge}
                        level={m.vu}
                        peakLevel={m.peak}
                        peak={m.clip || m.peak > 1.41254}
                        compact
                      />
                      <div
                        style={{ color: 'var(--case-ink-muted)' }}
                        className="w-full mt-0.5 grid grid-cols-3 text-[6.5px] font-mono tabular-nums text-center leading-tight"
                      >
                        <span title="Nivel instantáneo (RMS 2.5 ms)">
                          IN {formatMeterDb(instDbfs)}
                        </span>
                        <span
                          style={{ color: m.vu >= 1 ? 'var(--case-accent)' : undefined }}
                          title="Nivel promedio VU (~300 ms)"
                        >
                          VU {formatMeterDb(vuDb)}
                        </span>
                        <span
                          style={{ color: m.clip ? 'var(--case-danger)' : undefined }}
                          title="Pico máximo (dBFS)"
                        >
                          PK {formatMeterDb(peakDbfs)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Hardware Switches Bar: NR System, Recording Mode, BUS Overload LEDs */}
      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {showDbxSwitch ? (
            <div className="case-panel-soft flex flex-wrap items-center gap-1 px-1.5 py-0.5">
              <span
                style={{ color: 'var(--case-ink)' }}
                className="text-[9px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                DBX TYPE II
              </span>
              <button
                type="button"
                data-testid="dbx-master-btn"
                onClick={() => onToggleDbx(!dbxEnabled)}
                style={
                  dbxEnabled
                    ? {
                        backgroundColor: 'var(--case-ok)',
                        color: 'var(--case-ok-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : undefined
                }
                className={`px-1.5 py-0.25 text-[9px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  dbxEnabled ? '' : 'case-drawn-btn'
                }`}
              >
                {dbxEnabled ? 'ON (NR)' : 'BYPASS'}
              </button>
              {showRearDbxSwitches && onChangeDbxSwitches && (
                <>
                  <button
                    type="button"
                    data-testid="dbx-pair-12-btn"
                    aria-pressed={dbxTracks12Enabled}
                    onClick={() => onChangeDbxSwitches({ tracks12: !dbxTracks12Enabled })}
                    title="Conmutador trasero dbx II Pistas 1–2"
                    style={
                      dbxTracks12Enabled
                        ? {
                            backgroundColor: 'var(--case-accent-2)',
                            color: 'var(--case-accent-2-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`px-1 py-0 text-[7.5px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      dbxTracks12Enabled ? '' : 'case-drawn-btn'
                    }`}
                  >
                    1–2 {dbxTracks12Enabled ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    data-testid="dbx-pair-34-btn"
                    aria-pressed={dbxTracks34Enabled}
                    onClick={() => onChangeDbxSwitches({ tracks34: !dbxTracks34Enabled })}
                    title="Conmutador trasero dbx II Pistas 3–4"
                    style={
                      dbxTracks34Enabled
                        ? {
                            backgroundColor: 'var(--case-accent-2)',
                            color: 'var(--case-accent-2-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`px-1 py-0 text-[7.5px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      dbxTracks34Enabled ? '' : 'case-drawn-btn'
                    }`}
                  >
                    3–4 {dbxTracks34Enabled ? 'ON' : 'OFF'}
                  </button>
                  {showTrack4SyncBypass && (
                    <button
                      type="button"
                      data-testid="dbx-t4-sync-btn"
                      aria-pressed={dbxTrack4SyncBypass}
                      onClick={() =>
                        onChangeDbxSwitches({ track4SyncBypass: !dbxTrack4SyncBypass })
                      }
                      title="Bypass dbx en Pista 4 para código de sincronización (FSK/SMPTE)"
                      style={
                        dbxTrack4SyncBypass
                          ? {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className={`px-1 py-0 text-[7.5px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        dbxTrack4SyncBypass ? '' : 'case-drawn-btn'
                      }`}
                    >
                      P4 SYNC {dbxTrack4SyncBypass ? 'BYP' : 'NR'}
                    </button>
                  )}
                </>
              )}
            </div>
          ) : isDolbyC ? (
            <div
              className="case-panel-soft flex items-center gap-1.5 px-1.5 py-0.5"
              title="Dolby C Type II integrado permanente en FOXTEC 250: 4 encoders y 4 decoders independientes sin switch de bypass frontal (bypass solo en Auditoría/Servicio)"
            >
              <span
                style={{ color: 'var(--case-ink)' }}
                className="text-[9px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                DOLBY C TYPE II
              </span>
              <span
                style={{
                  backgroundColor: dolbyCServiceBypass ? 'var(--case-danger)' : 'var(--case-ok)',
                  color: dolbyCServiceBypass ? 'var(--case-danger-ink)' : 'var(--case-ok-ink)',
                  borderColor: 'var(--case-border)',
                }}
                className="px-1.5 py-0.25 text-[8.5px] font-mono font-bold rounded-[2px] border whitespace-nowrap shrink-0"
              >
                {dolbyCServiceBypass ? 'BYPASS SERVICIO' : '4 ENC / 4 DEC'}
              </span>
            </div>
          ) : isDolbyB ? (
            <div
              className="case-panel-soft flex items-center gap-1.5 px-1.5 py-0.5"
              title="Dolby Type B integrado permanente en CATE 144: 2 encoders (grabación L/R) y 4 decoders (reproducción 1–4)"
            >
              <span
                style={{ color: 'var(--case-ink)' }}
                className="text-[9px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                DOLBY B NR
              </span>
              <span
                style={{
                  backgroundColor: 'var(--case-ok)',
                  color: 'var(--case-ok-ink)',
                  borderColor: 'var(--case-border)',
                }}
                className="px-1.5 py-0.25 text-[9px] font-mono font-bold rounded-[2px] border whitespace-nowrap shrink-0"
              >
                FIJO (2 ENC / 4 DEC)
              </span>
            </div>
          ) : (
            <div className="case-panel-soft flex items-center gap-1.5 px-1.5 py-0.5">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9px] font-display font-bold tracking-wider whitespace-nowrap"
              >
                SIN NR INTEGRADO
              </span>
            </div>
          )}

          {/* SYNC / 4 CH REC Mode Switch (or 4-track simultaneous badge on Fostex 250) */}
          <div className="case-well flex items-center gap-0.5 p-0.5">
            {isFostex250 ? (
              <span
                style={{ color: 'var(--case-ink)' }}
                className="px-1.5 py-0.25 text-[8.5px] font-display font-bold rounded-[2px] whitespace-nowrap"
              >
                GRABACIÓN 1–4 PISTAS
              </span>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onChangeRecordingMode('sync')}
                  style={
                    recordingMode === 'sync'
                      ? {
                          backgroundColor: 'var(--case-btn-bg)',
                          color: 'var(--case-btn-ink)',
                        }
                      : { color: 'var(--case-well-muted)' }
                  }
                  className="px-1.5 py-0.25 text-[9px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {showFourChRec ? 'SYNC' : 'SYNC (MÁX 2 PISTAS)'}
                </button>
                {showFourChRec && (
                  <button
                    type="button"
                    onClick={() => onChangeRecordingMode('four-channel')}
                    title="4 CH REC: 1→1, 2→2, 3→3, 4→4 sin overdubbing; borra las 4 pistas"
                    style={
                      recordingMode === 'four-channel'
                        ? {
                            backgroundColor: 'var(--case-danger)',
                            color: 'var(--case-danger-ink)',
                          }
                        : { color: 'var(--case-well-muted)' }
                    }
                    className="px-1.5 py-0.25 text-[9px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    4 CH REC
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Bus Overload Indicators */}
        <div
          style={{ color: 'var(--case-ink-muted)' }}
          className="flex items-center gap-2 text-[9px] font-mono shrink-0"
        >
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span
              style={{
                backgroundColor: activeTelemetry.busOverloadL ? 'var(--case-danger)' : 'transparent',
                borderColor: 'var(--case-danger)',
              }}
              className="w-2.5 h-2.5 rounded-full border-[1.5px]"
            />
            BUS L OL
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span
              style={{
                backgroundColor: activeTelemetry.busOverloadR ? 'var(--case-danger)' : 'transparent',
                borderColor: 'var(--case-danger)',
              }}
              className="w-2.5 h-2.5 rounded-full border-[1.5px]"
            />
            BUS R OL
          </span>
        </div>
      </div>

      {/* Physical Audio Interface Connection + Optional Test Synth Keys */}
      <div
        style={{ borderColor: 'var(--case-border-muted)' }}
        className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-1.5 pt-0.5 border-t"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onConnectMicrophone}
            style={
              micConnected
                ? {
                    backgroundColor: 'var(--case-ok)',
                    color: 'var(--case-ok-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`${
              micConnected ? 'border-[1.5px] rounded-[3px]' : 'case-drawn-btn'
            } px-2 py-0.5 text-[9px] font-sans font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer max-w-[260px] truncate`}
            title={connectedDeviceSummary ?? 'Conectar o actualizar canales de la placa de audio'}
          >
            {micConnected
              ? connectedDeviceSummary ?? 'Placa Conectada'
              : 'Conectar / Detectar Placa'}
          </button>

          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[9px] font-mono whitespace-nowrap"
          >
            {availablePhysicalInputs}{' '}
            {availablePhysicalInputs === 1 ? 'entrada física' : 'entradas físicas'}
          </span>
        </div>

        {hasTestSynthChannel && (
          <div className="flex items-center gap-0.5 overflow-x-auto">
            {SYNTH_NOTES.map((n) => (
              <button
                key={n.label}
                type="button"
                onMouseDown={() => onTriggerSynthNote(n.freq)}
                className="case-drawn-btn px-1.5 py-0.25 text-[9px] font-mono font-bold cursor-pointer whitespace-nowrap"
              >
                {n.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {audioInputError && (
        <div
          role="alert"
          style={{
            backgroundColor: 'var(--case-danger)',
            color: 'var(--case-danger-ink)',
            borderColor: 'var(--case-border)',
          }}
          className="text-[9.5px] font-sans font-medium px-2 py-1 rounded-[3px] border flex items-start justify-between gap-2 leading-snug"
        >
          <span>{audioInputError}</span>
          {onDismissAudioInputError && (
            <button
              type="button"
              onClick={onDismissAudioInputError}
              aria-label="Cerrar aviso de placa"
              className="text-[10px] font-mono font-bold px-1 rounded hover:opacity-80 cursor-pointer shrink-0"
            >
              ✕
            </button>
          )}
        </div>
      )}
    </div>
  );
});
