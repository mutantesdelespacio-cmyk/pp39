import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import {
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  TrackSignalActivityTuple,
} from '../../cassette/TapeActivity';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import type { LoopRangeState, TransportSnapshot } from '../../session/Session';
import type { TrackState } from '../../session/Track';

export interface TapeTimelinePanelProps {
  cassette?: CassetteState | null;
  transport: TransportSnapshot;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  tracks?: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  nominalSpeedMetersPerSec: number;
  counterDigits?: 3 | 4;
  counterTextOverride?: string;
  onSeekMeters?: (targetMeters: number) => void;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
  onToggleLoop?: () => void;
  /** 'default' matches CassetteBay244 (.case-panel); 'clarion' / 'yamaha' style as recessed dark bay */
  variant?: 'default' | 'clarion' | 'yamaha';
}

const FALLBACK_TRACKS: readonly Pick<TrackState, 'id' | 'recordings'>[] = [
  { id: 1, recordings: [] },
  { id: 2, recordings: [] },
  { id: 3, recordings: [] },
  { id: 4, recordings: [] },
];

export function formatTimelineMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const TapeTimelinePanel: React.FC<TapeTimelinePanelProps> = React.memo(
  ({
    cassette = null,
    transport,
    subscribeLiveTelemetry,
    tracks,
    signalActivity = EMPTY_TRACK_SIGNAL_ACTIVITY,
    loop = { enabled: false, inMeters: null, outMeters: null },
    loopError = null,
    nominalSpeedMetersPerSec,
    counterDigits = 3,
    counterTextOverride,
    onSeekMeters,
    onSetLoopIn,
    onSetLoopOut,
    onClearLoop,
    onToggleLoop,
    variant = 'default',
  }) => {
    const timelineTrackRef = useRef<HTMLDivElement>(null);
    const draggingPointerIdRef = useRef<number | null>(null);
    const draggingLoopHandleRef = useRef<'in' | 'out' | null>(null);
    const lastDragSeekTimeRef = useRef<number>(0);

    const [liveTransport, setLiveTransport] = useState<TransportSnapshot>(transport);
    const [scrubMeters, setScrubMeters] = useState<number | null>(null);

    useEffect(() => {
      setLiveTransport(transport);
    }, [transport]);

    useEffect(() => {
      if (!subscribeLiveTelemetry) return;
      return subscribeLiveTelemetry((live) => {
        setLiveTransport(live.transport);
      });
    }, [subscribeLiveTelemetry]);

    const resolvedTracks = tracks && tracks.length > 0 ? tracks : FALLBACK_TRACKS;

    const maxRecordedMeters = useMemo(() => {
      let maxEnd = 0;
      for (const segs of signalActivity) {
        for (const seg of segs) {
          if (seg.endMeters > maxEnd) maxEnd = seg.endMeters;
        }
      }
      for (const tr of resolvedTracks) {
        for (const reg of tr.recordings) {
          if (reg.endPosition > maxEnd) maxEnd = reg.endPosition;
        }
      }
      return maxEnd;
    }, [signalActivity, resolvedTracks]);

    const [timelineRangeMode, setTimelineRangeMode] = useState<'recording' | 'tape'>(() =>
      maxRecordedMeters > 0 ? 'recording' : 'tape'
    );

    const totalTapeMeters = Math.max(1, cassette?.totalLengthMeters ?? 85.725);
    const cassetteCode = cassette?.lengthCode ?? 'C-60';
    const safeSpeedMps = Math.max(0.001, nominalSpeedMetersPerSec);

    const displayedMeters = scrubMeters !== null ? scrubMeters : liveTransport.positionMeters;
    const relMeters = displayedMeters - liveTransport.zeroReferenceMeters;
    const counterModulus = counterDigits === 4 ? 10000 : 1000;
    const rawCounts = Math.round((relMeters / safeSpeedMps) * 2.5);
    const absCounts = Math.abs(rawCounts) % counterModulus;
    const computedCounterText = `${rawCounts < 0 ? '-' : ''}${String(absCounts).padStart(counterDigits, '0')}`;
    const counterText = counterTextOverride ?? computedCounterText;

    const effectiveSpanMeters = useMemo(() => {
      if (timelineRangeMode === 'tape' || maxRecordedMeters <= 0) {
        return totalTapeMeters;
      }
      const minWindowMeters = safeSpeedMps * 15;
      return Math.min(
        totalTapeMeters,
        Math.max(maxRecordedMeters * 1.15, liveTransport.positionMeters * 1.05, minWindowMeters)
      );
    }, [
      timelineRangeMode,
      maxRecordedMeters,
      totalTapeMeters,
      safeSpeedMps,
      liveTransport.positionMeters,
    ]);

    const timelinePlayheadPct = Math.max(
      0,
      Math.min(100, (displayedMeters / Math.max(0.01, effectiveSpanMeters)) * 100)
    );
    const zeroRefPct = Math.max(
      0,
      Math.min(100, (liveTransport.zeroReferenceMeters / Math.max(0.01, effectiveSpanMeters)) * 100)
    );

    const elapsedSeconds = displayedMeters / safeSpeedMps;
    const spanSeconds = effectiveSpanMeters / safeSpeedMps;

    const clientXToMeters = useCallback(
      (clientX: number): number => {
        const el = timelineTrackRef.current;
        if (!el) return displayedMeters;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0) return displayedMeters;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return Math.max(0, Math.min(totalTapeMeters, ratio * effectiveSpanMeters));
      },
      [displayedMeters, effectiveSpanMeters, totalTapeMeters]
    );

    const handleTimelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      draggingPointerIdRef.current = e.pointerId;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      const targetMeters = clientXToMeters(e.clientX);
      setScrubMeters(targetMeters);
      lastDragSeekTimeRef.current = performance.now();
      onSeekMeters?.(targetMeters);
    };

    const handleTimelinePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (draggingPointerIdRef.current !== e.pointerId) return;
      const targetMeters = clientXToMeters(e.clientX);
      setScrubMeters(targetMeters);
      const now = performance.now();
      if (now - lastDragSeekTimeRef.current >= 32) {
        lastDragSeekTimeRef.current = now;
        onSeekMeters?.(targetMeters);
      }
    };

    const handleTimelinePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      if (draggingPointerIdRef.current !== e.pointerId) return;
      draggingPointerIdRef.current = null;
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const finalMeters = clientXToMeters(e.clientX);
      setScrubMeters(null);
      onSeekMeters?.(finalMeters);
    };

    const loopInPct =
      loop.inMeters !== null
        ? Math.max(0, Math.min(100, (loop.inMeters / Math.max(0.01, effectiveSpanMeters)) * 100))
        : null;
    const loopOutPct =
      loop.outMeters !== null
        ? Math.max(0, Math.min(100, (loop.outMeters / Math.max(0.01, effectiveSpanMeters)) * 100))
        : null;
    const hasValidLoopRange =
      loop.inMeters !== null && loop.outMeters !== null && loop.outMeters > loop.inMeters;
    const loopStepMeters = 0.5 * safeSpeedMps;

    const handleLoopHandlePointerDown =
      (kind: 'in' | 'out') => (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        draggingLoopHandleRef.current = kind;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      };

    const handleLoopHandlePointerMove =
      (kind: 'in' | 'out') => (e: React.PointerEvent<HTMLDivElement>) => {
        if (draggingLoopHandleRef.current !== kind) return;
        e.stopPropagation();
        const rawMeters = Math.min(
          maxRecordedMeters > 0 ? maxRecordedMeters : totalTapeMeters,
          clientXToMeters(e.clientX)
        );
        if (kind === 'in') {
          const clamped =
            loop.outMeters !== null
              ? Math.min(rawMeters, Math.max(0, loop.outMeters - 0.005))
              : rawMeters;
          onSetLoopIn?.(Math.max(0, clamped));
        } else {
          const clamped =
            loop.inMeters !== null ? Math.max(rawMeters, loop.inMeters + 0.005) : rawMeters;
          onSetLoopOut?.(clamped);
        }
      };

    const handleLoopHandlePointerEnd =
      (kind: 'in' | 'out') => (e: React.PointerEvent<HTMLDivElement>) => {
        if (draggingLoopHandleRef.current !== kind) return;
        e.stopPropagation();
        draggingLoopHandleRef.current = null;
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      };

    const handleTimelineKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      const stepSeconds = e.shiftKey ? 5 : 1;
      const stepMeters = stepSeconds * safeSpeedMps;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        onSeekMeters?.(Math.min(effectiveSpanMeters, liveTransport.positionMeters + stepMeters));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onSeekMeters?.(Math.max(0, liveTransport.positionMeters - stepMeters));
      } else if (e.key === 'Home') {
        e.preventDefault();
        onSeekMeters?.(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        onSeekMeters?.(effectiveSpanMeters);
      }
    };

    const isRecOrReady =
      liveTransport.state === 'RECORD' ||
      liveTransport.state === 'RECORD_READY' ||
      liveTransport.state === 'RECORD_PAUSE';

    const containerClass =
      variant === 'clarion'
        ? 'clarion-dark-bay rounded-[2px] px-2 py-1 flex flex-col gap-1'
        : variant === 'yamaha'
        ? 'yamaha-dark-bay rounded-[2px] px-2 py-1 flex flex-col gap-1'
        : 'case-panel px-2 py-0.5 flex flex-col gap-0.5';

    // When rendered inside a light faceplate (e.g., Clarion XD-5500 champagne aluminum),
    // dark-bay variants override --case-ink / --case-ink-muted / --case-btn-* so text and buttons
    // retain crisp studio-grade contrast on the dark bay surface.
    const wrapperStyle: React.CSSProperties | undefined =
      variant !== 'default'
        ? ({
            '--case-ink': '#f1f4f8',
            '--case-ink-muted': '#9ea7b6',
            '--case-timeline-neutral': '#181c23',
            '--case-btn-bg': '#242830',
            '--case-btn-ink': '#f1f4f8',
            '--case-btn-hover': '#313743',
            '--case-btn-border': '#13161b',
          } as React.CSSProperties)
        : undefined;

    return (
      <div
        data-testid="tape-timeline-panel"
        style={wrapperStyle}
        className={containerClass}
      >
        <div
          style={{ color: 'var(--case-ink-muted)' }}
          className="flex flex-wrap items-center justify-between gap-2 text-[9px] font-mono tabular-nums"
        >
          <div className="flex items-center gap-2">
            <span
              style={{ color: 'var(--case-ink)' }}
              className="font-display font-bold tracking-wider"
            >
              LÍNEA DE TIEMPO
            </span>
            <span style={{ color: 'var(--case-accent)' }} className="font-bold">
              {formatTimelineMmSs(elapsedSeconds)} / {formatTimelineMmSs(spanSeconds)}
            </span>
            <span>
              ({displayedMeters.toFixed(2)} m / {effectiveSpanMeters.toFixed(1)} m)
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden sm:inline">
              CABEZAL:{' '}
              {liveTransport.headEngagement > 0.9
                ? 'ACOPLADO'
                : liveTransport.headEngagement > 0.3
                ? 'PAUSA'
                : 'RETIRADO'}
            </span>
            <div className="case-well flex items-center p-0.5">
              <button
                type="button"
                disabled={maxRecordedMeters <= 0}
                onClick={() => setTimelineRangeMode('recording')}
                style={
                  timelineRangeMode === 'recording' && maxRecordedMeters > 0
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                      }
                    : {
                        color:
                          maxRecordedMeters <= 0
                            ? 'var(--case-btn-disabled-ink)'
                            : 'var(--case-well-muted)',
                      }
                }
                className={`px-1.5 py-0.25 text-[8.5px] font-mono font-semibold rounded-[1px] transition-colors whitespace-nowrap ${
                  maxRecordedMeters <= 0 ? 'cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                Grabación
              </button>
              <button
                type="button"
                onClick={() => setTimelineRangeMode('tape')}
                style={
                  timelineRangeMode === 'tape' || maxRecordedMeters <= 0
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                      }
                    : { color: 'var(--case-well-muted)' }
                }
                className="px-1.5 py-0.25 text-[8.5px] font-mono font-semibold rounded-[1px] transition-colors whitespace-nowrap cursor-pointer"
              >
                Cinta ({cassetteCode})
              </button>
            </div>
          </div>
        </div>

        {/* Compact Loop IN / OUT Bar */}
        {(onSetLoopIn || onSetLoopOut || onToggleLoop) && (
          <div
            style={{ color: 'var(--case-ink-muted)', borderColor: 'var(--case-border-muted)' }}
            className="flex flex-wrap items-center justify-between gap-1 pt-0.5 border-t text-[8px] font-mono tabular-nums"
          >
            <div className="flex flex-wrap items-center gap-1">
              {onToggleLoop ? (
                <button
                  type="button"
                  data-testid="transport-loop-btn"
                  aria-pressed={loop.enabled}
                  onClick={onToggleLoop}
                  disabled={isRecOrReady}
                  title={
                    isRecOrReady
                      ? 'LOOP solo disponible en modo reproducción'
                      : loop.enabled
                      ? 'Desactivar LOOP de reproducción (volver a reproducción normal)'
                      : 'Activar bucle de reproducción entre IN y OUT'
                  }
                  style={
                    loop.enabled
                      ? {
                          backgroundColor: 'var(--case-ok)',
                          color: 'var(--case-ok-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : isRecOrReady
                      ? {
                          backgroundColor: 'var(--case-btn-disabled-bg)',
                          color: 'var(--case-btn-disabled-ink)',
                          borderColor: 'var(--case-border-muted)',
                        }
                      : undefined
                  }
                  className={`px-1.5 py-0 text-[8px] font-mono font-bold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap inline-flex items-center gap-1 leading-tight ${
                    loop.enabled
                      ? 'cursor-pointer'
                      : isRecOrReady
                      ? 'cursor-not-allowed'
                      : 'case-drawn-btn cursor-pointer'
                  }`}
                >
                  <span
                    className={`inline-block w-1.5 h-1.5 rounded-full ${
                      loop.enabled ? 'bg-current' : 'bg-current opacity-35'
                    }`}
                  />
                  {loop.enabled ? 'LOOP ON' : 'LOOP'}
                </button>
              ) : (
                <span
                  style={
                    loop.enabled
                      ? { backgroundColor: 'var(--case-ok)', color: 'var(--case-ok-ink)' }
                      : undefined
                  }
                  className={`px-1 py-0 rounded-[2px] font-bold tracking-wider ${
                    loop.enabled ? '' : 'opacity-75'
                  }`}
                >
                  {loop.enabled ? 'LOOP ON' : 'BUCLE'}
                </span>
              )}

              {(onSetLoopIn || onSetLoopOut) && (
                <>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      data-testid="timeline-set-in-btn"
                      disabled={maxRecordedMeters <= 0}
                      onClick={() => onSetLoopIn?.(displayedMeters)}
                      title="Fijar punto IN del bucle en la posición actual"
                      className={`px-1 py-0 rounded-[2px] font-bold whitespace-nowrap ${
                        maxRecordedMeters <= 0
                          ? 'opacity-45 cursor-not-allowed case-drawn-btn'
                          : 'case-drawn-btn cursor-pointer'
                      }`}
                    >
                      IN{' '}
                      {loop.inMeters !== null
                        ? formatTimelineMmSs(loop.inMeters / safeSpeedMps)
                        : '--:--'}
                    </button>
                    {loop.inMeters !== null && (
                      <>
                        <button
                          type="button"
                          aria-label="Retrasar punto IN"
                          onClick={() =>
                            onSetLoopIn?.(Math.max(0, loop.inMeters! - loopStepMeters))
                          }
                          className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                        >
                          ◀
                        </button>
                        <button
                          type="button"
                          aria-label="Adelantar punto IN"
                          onClick={() => onSetLoopIn?.(loop.inMeters! + loopStepMeters)}
                          className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                        >
                          ▶
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      data-testid="timeline-set-out-btn"
                      disabled={maxRecordedMeters <= 0}
                      onClick={() => onSetLoopOut?.(displayedMeters)}
                      title="Fijar punto OUT del bucle en la posición actual"
                      className={`px-1 py-0 rounded-[2px] font-bold whitespace-nowrap ${
                        maxRecordedMeters <= 0
                          ? 'opacity-45 cursor-not-allowed case-drawn-btn'
                          : 'case-drawn-btn cursor-pointer'
                      }`}
                    >
                      OUT{' '}
                      {loop.outMeters !== null
                        ? formatTimelineMmSs(loop.outMeters / safeSpeedMps)
                        : '--:--'}
                    </button>
                    {loop.outMeters !== null && (
                      <>
                        <button
                          type="button"
                          aria-label="Retrasar punto OUT"
                          onClick={() =>
                            onSetLoopOut?.(Math.max(0, loop.outMeters! - loopStepMeters))
                          }
                          className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                        >
                          ◀
                        </button>
                        <button
                          type="button"
                          aria-label="Adelantar punto OUT"
                          onClick={() => onSetLoopOut?.(loop.outMeters! + loopStepMeters)}
                          className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                        >
                          ▶
                        </button>
                      </>
                    )}
                  </div>

                  {(loop.inMeters !== null || loop.outMeters !== null) && onClearLoop && (
                    <button
                      type="button"
                      data-testid="timeline-clear-loop-btn"
                      onClick={onClearLoop}
                      title="Limpiar puntos IN y OUT"
                      className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                    >
                      ✕
                    </button>
                  )}
                </>
              )}
            </div>

            {hasValidLoopRange && (
              <span
                style={{ color: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)' }}
                className="font-semibold whitespace-nowrap"
              >
                {((loop.outMeters! - loop.inMeters!) / safeSpeedMps).toFixed(1)}s
              </span>
            )}
          </div>
        )}

        {/* Interactive Track Scrubber */}
        <div
          ref={timelineTrackRef}
          role="slider"
          tabIndex={0}
          aria-label="Línea de tiempo navegable de la cinta"
          aria-valuemin={0}
          aria-valuemax={Number(effectiveSpanMeters.toFixed(2))}
          aria-valuenow={Number(displayedMeters.toFixed(2))}
          aria-valuetext={`${formatTimelineMmSs(elapsedSeconds)} · Contador ${counterText}`}
          onPointerDown={handleTimelinePointerDown}
          onPointerMove={handleTimelinePointerMove}
          onPointerUp={handleTimelinePointerEnd}
          onPointerCancel={handleTimelinePointerEnd}
          onKeyDown={handleTimelineKeyDown}
          title="Haz clic o arrastra para navegar por la cinta"
          style={{
            backgroundColor: 'var(--case-well)',
            borderColor: 'var(--case-border)',
          }}
          className="relative flex flex-col gap-[2px] p-0.5 rounded-[3px] border-[1.5px] cursor-ew-resize select-none touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--case-accent)]"
        >
          <div
            style={{ backgroundColor: 'var(--case-border-muted)' }}
            className="pointer-events-none absolute inset-y-0 left-1/4 w-px opacity-50"
          />
          <div
            style={{ backgroundColor: 'var(--case-border-muted)' }}
            className="pointer-events-none absolute inset-y-0 left-1/2 w-px opacity-50"
          />
          <div
            style={{ backgroundColor: 'var(--case-border-muted)' }}
            className="pointer-events-none absolute inset-y-0 left-3/4 w-px opacity-50"
          />

          {hasValidLoopRange && loopInPct !== null && loopOutPct !== null && (
            <div
              data-testid="timeline-loop-region"
              data-loop-enabled={loop.enabled ? 'true' : 'false'}
              style={{
                left: `${loopInPct}%`,
                width: `${Math.max(0.4, loopOutPct - loopInPct)}%`,
                backgroundColor: loop.enabled
                  ? 'rgba(74, 222, 128, 0.22)'
                  : 'rgba(245, 158, 11, 0.14)',
                borderColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)',
              }}
              className={`pointer-events-none absolute inset-y-0 border-x z-[12] ${
                loop.enabled ? 'border-solid' : 'border-dashed opacity-75'
              }`}
            />
          )}

          {liveTransport.zeroReferenceMeters > 0 && zeroRefPct > 0 && zeroRefPct <= 100 && (
            <div
              style={{ left: `${zeroRefPct}%`, backgroundColor: 'var(--case-accent-2)' }}
              className="pointer-events-none absolute inset-y-0 w-px opacity-80"
            />
          )}

          {liveTransport.memoryMeters !== undefined && liveTransport.memoryMeters !== null && (
            <div
              data-testid="timeline-memory-marker"
              style={{
                left: `${Math.max(
                  0,
                  Math.min(
                    100,
                    (liveTransport.memoryMeters / Math.max(0.01, effectiveSpanMeters)) * 100
                  )
                )}%`,
                backgroundColor: 'var(--case-accent)',
              }}
              className="pointer-events-none absolute inset-y-0 w-[1.5px] opacity-90 z-[14]"
            />
          )}

          {resolvedTracks.map((tr, trIdx) => {
            const segs = signalActivity[trIdx] ?? [];
            return (
              <div
                key={tr.id}
                data-testid={`timeline-track-${tr.id}`}
                data-active-segments={segs.length}
                style={{ backgroundColor: 'var(--case-timeline-neutral, var(--case-panel-2))' }}
                className="relative h-1.5 w-full rounded-[1px] overflow-hidden"
              >
                <span
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="pointer-events-none absolute left-0.5 top-1/2 -translate-y-1/2 text-[6.5px] font-mono font-bold leading-none z-10"
                >
                  {tr.id}
                </span>
                {segs.map((seg, sIdx) => {
                  const leftPct = (seg.startMeters / Math.max(0.01, effectiveSpanMeters)) * 100;
                  if (leftPct > 100) return null;
                  const rawWidthPct =
                    ((seg.endMeters - seg.startMeters) / Math.max(0.01, effectiveSpanMeters)) *
                    100;
                  const minWidthPct = timelineRangeMode === 'tape' ? 0.28 : 0.14;
                  const widthPct = Math.min(100 - leftPct, Math.max(minWidthPct, rawWidthPct));
                  return (
                    <div
                      key={`${tr.id}-${sIdx}-${seg.startMeters.toFixed(4)}`}
                      data-testid={`timeline-track-${tr.id}-seg`}
                      style={{
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        backgroundColor:
                          seg.generation > 1 ? 'var(--case-accent)' : 'var(--case-ok)',
                      }}
                      className="absolute top-0 bottom-0 opacity-95"
                    />
                  );
                })}
              </div>
            );
          })}

          {loopInPct !== null && (
            <div
              data-testid="timeline-loop-in-handle"
              title="Arrastrá para mover el punto IN"
              onPointerDown={handleLoopHandlePointerDown('in')}
              onPointerMove={handleLoopHandlePointerMove('in')}
              onPointerUp={handleLoopHandlePointerEnd('in')}
              onPointerCancel={handleLoopHandlePointerEnd('in')}
              style={{ left: `${loopInPct}%` }}
              className="absolute top-0 bottom-0 -translate-x-1/2 w-2.5 flex flex-col items-center cursor-ew-resize z-[18]"
            >
              <div
                style={{
                  backgroundColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)',
                  color: '#000',
                }}
                className="px-0.5 text-[6px] font-mono font-bold rounded-[1px] leading-none"
              >
                I
              </div>
              <div
                style={{ backgroundColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)' }}
                className="flex-1 w-[1.5px]"
              />
            </div>
          )}

          {loopOutPct !== null && (
            <div
              data-testid="timeline-loop-out-handle"
              title="Arrastrá para mover el punto OUT"
              onPointerDown={handleLoopHandlePointerDown('out')}
              onPointerMove={handleLoopHandlePointerMove('out')}
              onPointerUp={handleLoopHandlePointerEnd('out')}
              onPointerCancel={handleLoopHandlePointerEnd('out')}
              style={{ left: `${loopOutPct}%` }}
              className="absolute top-0 bottom-0 -translate-x-1/2 w-2.5 flex flex-col items-center cursor-ew-resize z-[18]"
            >
              <div
                style={{
                  backgroundColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)',
                  color: '#000',
                }}
                className="px-0.5 text-[6px] font-mono font-bold rounded-[1px] leading-none"
              >
                O
              </div>
              <div
                style={{ backgroundColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)' }}
                className="flex-1 w-[1.5px]"
              />
            </div>
          )}

          {/* Interactive Playhead */}
          <div
            data-testid="timeline-playhead"
            style={{ left: `${timelinePlayheadPct}%` }}
            className="pointer-events-none absolute top-0 bottom-0 -translate-x-1/2 flex flex-col items-center z-20"
          >
            <div
              style={{
                backgroundColor: 'var(--case-danger)',
                borderColor: 'var(--case-border)',
              }}
              className="w-2.5 h-1.5 border rounded-t-[1px]"
            />
            <div style={{ backgroundColor: 'var(--case-danger)' }} className="flex-1 w-[2px]" />
          </div>
        </div>

        {loopError && (
          <div
            data-testid="timeline-loop-error"
            style={{
              backgroundColor: 'var(--case-danger)',
              color: 'var(--case-danger-ink)',
              borderColor: 'var(--case-border)',
            }}
            className="text-[8.5px] font-mono px-1.5 py-0.25 rounded-[2px] border"
          >
            {loopError}
          </div>
        )}
      </div>
    );
  }
);
