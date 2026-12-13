import React, { useEffect, useState } from 'react';
import {
  createIdleMasterSpectrum,
  masterSpectrumEqual,
  SPECTRUM_BAND_COUNT,
  SPECTRUM_BAND_DEFS,
} from '../../dsp/metering/SpectrumAnalyzer';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';

export interface MasterOutputSpectrumMeterProps {
  initialSpectrum?: ReadonlyArray<number>;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
}

const DEFAULT_IDLE_SPECTRUM = createIdleMasterSpectrum();
const AXIS_LABELS_EVERY_TWO = new Set([0, 2, 4, 6, 8, 10, 12, 15]);

export const MasterOutputSpectrumMeter: React.FC<MasterOutputSpectrumMeterProps> = React.memo(({
  initialSpectrum = DEFAULT_IDLE_SPECTRUM,
  subscribeLiveTelemetry,
}) => {
  const [bands, setBands] = useState<ReadonlyArray<number>>(() =>
    initialSpectrum.length === SPECTRUM_BAND_COUNT ? [...initialSpectrum] : DEFAULT_IDLE_SPECTRUM
  );

  useEffect(() => {
    const next =
      initialSpectrum.length === SPECTRUM_BAND_COUNT ? initialSpectrum : DEFAULT_IDLE_SPECTRUM;
    setBands((prev) => (masterSpectrumEqual(prev, next) ? prev : [...next]));
  }, [initialSpectrum]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      const next = live.telemetry.masterSpectrum;
      if (!next || next.length !== SPECTRUM_BAND_COUNT) return;
      setBands((prev) => (masterSpectrumEqual(prev, next) ? prev : [...next]));
    });
  }, [subscribeLiveTelemetry]);

  let peakIdx = -1;
  let peakLevel = 0;
  for (let i = 0; i < SPECTRUM_BAND_COUNT; i++) {
    const v = bands[i] ?? 0;
    if (v > peakLevel) {
      peakLevel = v;
      peakIdx = i;
    }
  }
  const peakBand = peakIdx >= 0 && peakLevel > 0.03 ? SPECTRUM_BAND_DEFS[peakIdx] : null;

  return (
    <div
      data-testid="master-post-fader-spectrum"
      aria-label="Analizador de espectro por barras post master fader (45 Hz a 16 kHz)"
      className="case-well rounded-[3px] border px-1.5 py-1 flex flex-col gap-[2px] w-full"
      style={{ borderColor: 'var(--case-border)' }}
    >
      <div className="flex items-center justify-between gap-1 leading-none">
        <span
          style={{ color: 'var(--case-well-muted)' }}
          className="text-[6px] font-display font-bold tracking-[0.08em] uppercase"
        >
          ESPECTRO POST-MASTER
        </span>
        <span
          data-testid="master-spectrum-peak-label"
          style={{ color: peakBand ? 'var(--case-accent)' : 'var(--case-well-muted)' }}
          className="text-[6.5px] font-mono tabular-nums font-bold"
        >
          {peakBand ? `PICO ${peakBand.label} Hz` : '45 Hz – 16 kHz'}
        </span>
      </div>

      {/* Área de 16 barras de espectro */}
      <div className="relative h-[36px] grid grid-cols-[repeat(16,minmax(0,1fr))] gap-[2px] items-end pt-[2px]">
        {/* Líneas guía horizontales de referencia dBFS (-18 / -36 dBFS aprox.) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-[33%] border-t border-dashed border-white/10"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-[66%] border-t border-dashed border-white/10"
        />

        {SPECTRUM_BAND_DEFS.map((band, idx) => {
          const raw = bands[idx] ?? 0;
          const level = Math.max(0, Math.min(1, Number.isFinite(raw) ? raw : 0));
          const pct = level > 0.005 ? Math.max(6, Math.round(level * 100)) : 0;
          return (
            <div
              key={band.id}
              data-testid={`spectrum-bar-${band.id}`}
              data-level={level.toFixed(3)}
              title={`${band.label} Hz: ${level > 0.005 ? `${Math.round((level - 1) * 54)} dBFS` : '-∞'}`}
              className="relative h-full w-full rounded-t-[1px] bg-white/[0.04] flex items-end overflow-hidden"
            >
              {pct > 0 && (
                <div
                  style={{
                    height: `${pct}%`,
                    backgroundImage:
                      'linear-gradient(to top, var(--case-ok) 0%, var(--case-ok) 62%, var(--case-accent) 62%, var(--case-accent) 88%, var(--case-danger) 88%, var(--case-danger) 100%)',
                    backgroundSize: '100% 34px',
                    backgroundPosition: 'bottom',
                  }}
                  className="w-full rounded-t-[1px] transition-[height] duration-75 relative"
                >
                  <span
                    className="block w-full h-[1.5px] bg-white/75"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Escala inferior de frecuencias */}
      <div className="grid grid-cols-[repeat(16,minmax(0,1fr))] gap-[2px] leading-none">
        {SPECTRUM_BAND_DEFS.map((band, idx) => (
          <span
            key={band.id}
            style={{
              color:
                peakBand?.id === band.id ? 'var(--case-well-ink)' : 'var(--case-well-muted)',
            }}
            className="text-[5px] font-mono text-center whitespace-nowrap overflow-visible"
          >
            {AXIS_LABELS_EVERY_TWO.has(idx) ? band.label : ''}
          </span>
        ))}
      </div>
    </div>
  );
});
