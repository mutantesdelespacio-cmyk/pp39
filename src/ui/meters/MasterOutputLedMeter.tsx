import React, { useEffect, useState } from 'react';
import {
  createIdleStageMeterTelemetry,
  formatMeterDb,
  StageMeterTelemetry,
} from '../../dsp/metering/ChannelMeter';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import { computeLedMeterState } from './ChannelInputLedMeter';

export type MasterLedMeterMode = 'pre' | 'post';

export interface MasterOutputLedMeterProps {
  initialMeters?: readonly [StageMeterTelemetry, StageMeterTelemetry];
  initialPreFaderMeters?: readonly [StageMeterTelemetry, StageMeterTelemetry];
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  defaultMode?: MasterLedMeterMode;
  mode?: MasterLedMeterMode;
  onModeChange?: (mode: MasterLedMeterMode) => void;
  darkPanel?: boolean;
}

const DEFAULT_IDLE_PAIR: readonly [StageMeterTelemetry, StageMeterTelemetry] = [
  createIdleStageMeterTelemetry(),
  createIdleStageMeterTelemetry(),
];

function meterPairsEqual(
  prev: readonly [StageMeterTelemetry, StageMeterTelemetry],
  next: readonly [StageMeterTelemetry, StageMeterTelemetry]
): boolean {
  return (
    prev[0].instant === next[0].instant &&
    prev[0].peak === next[0].peak &&
    prev[0].clip === next[0].clip &&
    prev[1].instant === next[1].instant &&
    prev[1].peak === next[1].peak &&
    prev[1].clip === next[1].clip
  );
}

export const MasterOutputLedMeter: React.FC<MasterOutputLedMeterProps> = React.memo(({
  initialMeters = DEFAULT_IDLE_PAIR,
  initialPreFaderMeters = DEFAULT_IDLE_PAIR,
  subscribeLiveTelemetry,
  defaultMode = 'post',
  mode: controlledMode,
  onModeChange,
  darkPanel = false,
}) => {
  const [internalMode, setInternalMode] = useState<MasterLedMeterMode>(defaultMode);
  const activeMode = controlledMode ?? internalMode;

  const [postMeters, setPostMeters] = useState<readonly [StageMeterTelemetry, StageMeterTelemetry]>(
    initialMeters
  );
  const [preMeters, setPreMeters] = useState<readonly [StageMeterTelemetry, StageMeterTelemetry]>(
    initialPreFaderMeters
  );

  useEffect(() => {
    setPostMeters(initialMeters);
  }, [
    initialMeters[0].instant,
    initialMeters[0].vu,
    initialMeters[0].peak,
    initialMeters[0].clip,
    initialMeters[1].instant,
    initialMeters[1].vu,
    initialMeters[1].peak,
    initialMeters[1].clip,
  ]);

  useEffect(() => {
    setPreMeters(initialPreFaderMeters);
  }, [
    initialPreFaderMeters[0].instant,
    initialPreFaderMeters[0].vu,
    initialPreFaderMeters[0].peak,
    initialPreFaderMeters[0].clip,
    initialPreFaderMeters[1].instant,
    initialPreFaderMeters[1].vu,
    initialPreFaderMeters[1].peak,
    initialPreFaderMeters[1].clip,
  ]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const nextPost = live.telemetry.masterMeters;
      if (nextPost) {
        setPostMeters((prev) =>
          meterPairsEqual(prev, nextPost) ? prev : [{ ...nextPost[0] }, { ...nextPost[1] }]
        );
      }
      const nextPre = live.telemetry.masterPreFaderMeters;
      if (nextPre) {
        setPreMeters((prev) =>
          meterPairsEqual(prev, nextPre) ? prev : [{ ...nextPre[0] }, { ...nextPre[1] }]
        );
      }
    });
  }, [subscribeLiveTelemetry]);

  const selectMode = (next: MasterLedMeterMode) => {
    if (controlledMode === undefined) {
      setInternalMode(next);
    }
    onModeChange?.(next);
  };

  const meters = activeMode === 'pre' ? preMeters : postMeters;
  const left = computeLedMeterState(meters[0]);
  const right = computeLedMeterState(meters[1]);
  const clipLit = left.clipLit || right.clipLit;
  const maxInstantDb = Math.max(left.instantDb, right.instantDb);
  const ariaValueNow = Number.isFinite(maxInstantDb)
    ? Math.max(-60, Math.min(0, Number(maxInstantDb.toFixed(1))))
    : -60;
  const readoutText = clipLit
    ? 'CLIP'
    : Number.isFinite(maxInstantDb) && maxInstantDb > -59.5
      ? formatMeterDb(maxInstantDb)
      : '-∞';

  const modeStageLabel = activeMode === 'pre' ? 'PRE-FADER' : 'POST-FADER';
  const inkColor = darkPanel ? '#f1f5f9' : 'var(--case-ink)';
  const mutedInkColor = darkPanel ? '#94a3b8' : 'var(--case-ink-muted)';

  return (
    <div
      role="meter"
      data-testid="master-post-fader-led-meter"
      data-meter-mode={activeMode}
      data-clip={clipLit ? 'true' : 'false'}
      aria-label={`Medidor LED estéreo ${activeMode === 'pre' ? 'pre-fader' : 'post-fader'} del bus Master L/R`}
      aria-valuemin={-60}
      aria-valuemax={0}
      aria-valuenow={ariaValueNow}
      title={`MASTER ${modeStageLabel} L/R\nL: ${formatMeterDb(left.instantDb)} dBFS (Pico ${formatMeterDb(left.peakDb)})${left.clipLit ? ' · CLIP' : ''}\nR: ${formatMeterDb(right.instantDb)} dBFS (Pico ${formatMeterDb(right.peakDb)})${right.clipLit ? ' · CLIP' : ''}`}
      className="flex flex-col items-center select-none shrink-0 w-[48px]"
    >
      <div
        style={{
          backgroundColor: 'var(--case-well)',
          borderColor: clipLit ? 'var(--case-danger)' : 'var(--case-border)',
        }}
        className="w-full h-[106px] rounded-[3px] border p-[2px] flex flex-col gap-[2px]"
      >
        {/* Cabecera mini L / R */}
        <div
          style={{ color: 'var(--case-well-muted)' }}
          className="flex items-center gap-[2px] text-[6px] font-mono font-bold leading-none px-[1px]"
        >
          <span className="w-[8px] text-center">L</span>
          <span className="w-[8px] text-center">R</span>
          <span className="flex-1 text-right text-[5px]">dB</span>
        </div>

        {/* Columnas LED L, R y escala calibrada */}
        <div className="flex-1 min-h-0 flex items-stretch gap-[2px]">
          <div
            data-testid="master-post-fader-led-l"
            className="w-[8px] flex flex-col justify-between gap-[1.5px] py-[0.5px]"
          >
            {left.segments.map((seg) => {
              const active = seg.lit || seg.peakHold;
              return (
                <span
                  key={seg.id}
                  data-led-id={seg.id}
                  data-lit={active ? 'true' : 'false'}
                  style={{
                    backgroundColor: active ? seg.litColor : seg.dimColor,
                    boxShadow: active ? `0 0 4px ${seg.litColor}` : undefined,
                    opacity: seg.peakHold && !seg.lit ? 0.85 : 1,
                  }}
                  className="block w-full flex-1 rounded-[1px] transition-colors duration-75"
                />
              );
            })}
          </div>

          <div
            data-testid="master-post-fader-led-r"
            className="w-[8px] flex flex-col justify-between gap-[1.5px] py-[0.5px]"
          >
            {right.segments.map((seg) => {
              const active = seg.lit || seg.peakHold;
              return (
                <span
                  key={seg.id}
                  data-led-id={seg.id}
                  data-lit={active ? 'true' : 'false'}
                  style={{
                    backgroundColor: active ? seg.litColor : seg.dimColor,
                    boxShadow: active ? `0 0 4px ${seg.litColor}` : undefined,
                    opacity: seg.peakHold && !seg.lit ? 0.85 : 1,
                  }}
                  className="block w-full flex-1 rounded-[1px] transition-colors duration-75"
                />
              );
            })}
          </div>

          <div className="flex-1 min-w-0 flex flex-col justify-between py-[0.5px]">
            {left.segments.map((seg, idx) => {
              const rSeg = right.segments[idx];
              const eitherActive = seg.lit || seg.peakHold || rSeg.lit || rSeg.peakHold;
              return (
                <span
                  key={seg.id}
                  style={{
                    color: seg.isClip
                      ? clipLit
                        ? 'var(--case-danger)'
                        : 'rgba(217, 54, 43, 0.85)'
                      : eitherActive
                        ? 'var(--case-well-ink)'
                        : 'var(--case-well-muted)',
                  }}
                  className={`block flex-1 text-[5.5px] font-mono leading-none flex items-center whitespace-nowrap ${
                    seg.isClip || seg.id === '-20' ? 'font-bold' : ''
                  }`}
                >
                  {seg.scaleLabel ?? ''}
                </span>
              );
            })}
          </div>
        </div>
      </div>

      {/* Selector PRE / POST fader + lectura y etiqueta */}
      <div className="flex flex-col items-center mt-0.5 w-full gap-[2px]">
        <span
          style={{
            color: clipLit ? 'var(--case-danger)' : mutedInkColor,
          }}
          className={`text-[8px] font-mono tabular-nums leading-none ${
            clipLit ? 'font-bold' : ''
          }`}
        >
          {readoutText}
        </span>
        <div
          role="group"
          aria-label="Selector PRE o POST fader del medidor Master"
          style={{
            backgroundColor: 'var(--case-well)',
            borderColor: 'var(--case-border)',
          }}
          className="grid grid-cols-2 w-full rounded-[2px] border overflow-hidden"
        >
          <button
            type="button"
            data-testid="master-led-meter-pre-btn"
            aria-pressed={activeMode === 'pre'}
            onClick={() => selectMode('pre')}
            title="Medir bus Master antes del fader Master (PRE)"
            style={
              activeMode === 'pre'
                ? {
                    backgroundColor: 'var(--case-accent)',
                    color: 'var(--case-accent-ink)',
                  }
                : { color: 'var(--case-well-muted)' }
            }
            className="py-[1.5px] text-[6.5px] font-mono font-bold leading-none text-center cursor-pointer transition-colors"
          >
            PRE
          </button>
          <button
            type="button"
            data-testid="master-led-meter-post-btn"
            aria-pressed={activeMode === 'post'}
            onClick={() => selectMode('post')}
            title="Medir salida Master después del fader Master (POST)"
            style={
              activeMode === 'post'
                ? {
                    backgroundColor: 'var(--case-accent)',
                    color: 'var(--case-accent-ink)',
                  }
                : { color: 'var(--case-well-muted)' }
            }
            className="py-[1.5px] text-[6.5px] font-mono font-bold leading-none text-center cursor-pointer transition-colors"
          >
            POST
          </button>
        </div>
        <span
          style={{ color: inkColor }}
          className="text-[7.5px] font-display font-bold tracking-[0.05em] uppercase leading-none whitespace-nowrap"
        >
          {activeMode === 'pre' ? 'PRE L/R' : 'POST L/R'}
        </span>
      </div>
    </div>
  );
});
