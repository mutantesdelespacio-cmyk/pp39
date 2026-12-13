import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { EqFostex250 } from '../../dsp/equalizers/EqFostex250';
import { EqFostexX15, FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG } from '../../dsp/equalizers/EqFostexX15';
import { PreampFostexX15, FOSTEX_X15_PREAMP_HARDWARE_CONFIG } from '../../dsp/preamps/PreampFostexX15';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import { FOSTEX_250_HARDWARE_CONFIG } from '../../machines/fostex250/Fostex250Config';
import {
  FOSTEX_X15_CASSETTE_FORMAT,
  FOSTEX_X15_CONFIG,
  FOSTEX_X15_HARDWARE_CONFIG,
} from '../../machines/fostexX15/FostexX15Config';
import {
  detectFostexX15PingPongFeedback,
  resolveFostexX15ExtensionRouting,
} from '../../machines/fostexX15/FostexX15Routing';
import { FostexX15System } from '../../machines/fostexX15/FostexX15System';
import { createDefaultFostexX15SystemSessionExtension } from '../../session/MachineSessionExtensions';

function measureRms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / n);
}

function measureToneRms(
  processFn: (x: number) => number,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE,
  amp = NOMINAL_0VU_INTERNAL
): number {
  const totalSamples = Math.floor(sampleRate * 0.16);
  const settle = Math.floor(sampleRate * 0.08);
  let sq = 0;
  let count = 0;
  for (let i = 0; i < totalSamples; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    const y = processFn(x);
    if (i >= settle) {
      sq += y * y;
      count++;
    }
  }
  return Math.sqrt(sq / Math.max(1, count));
}

function estimateZeroCrossingFrequency(buf: Float32Array, sampleRate = PROJECT_SAMPLE_RATE): number {
  let crossings = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = 1; i < buf.length; i++) {
    if (buf[i - 1] <= 0 && buf[i] > 0) {
      if (firstIdx < 0) firstIdx = i;
      lastIdx = i;
      crossings++;
    }
  }
  if (crossings <= 1 || lastIdx <= firstIdx) return 0;
  const cycles = crossings - 1;
  const durationSec = (lastIdx - firstIdx) / sampleRate;
  return cycles / durationSec;
}

describe('Fostex X-15 Multitracker (1983) — Hardware Config & DSP Auténtico', () => {
  it('1. Se diferencia completamente del Fostex 250 en velocidad, pistas simultáneas, EQ, Dolby B, pitch, cabezales y topología documentada', () => {
    expect(FOSTEX_X15_HARDWARE_CONFIG.identity.machineId).toBe('fostex-x15');
    expect(FOSTEX_X15_HARDWARE_CONFIG.identity.releaseYear).toBe(1983);
    expect(FOSTEX_X15_HARDWARE_CONFIG.tapeSpeed.nominalSpeedIps).toBeCloseTo(1.875, 4);
    expect(FOSTEX_X15_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec).toBeCloseTo(0.047625, 6);
    expect(FOSTEX_250_HARDWARE_CONFIG.tapeSpeed.nominalSpeedIps).toBeCloseTo(3.75, 4);

    // 2 entradas (A/B), máximo 2 pistas grabando simultáneamente
    expect(FOSTEX_X15_HARDWARE_CONFIG.controls.channelCount).toBe(2);
    expect(FOSTEX_X15_HARDWARE_CONFIG.capabilities.maxSimultaneousRecordings.sync).toBe(2);
    expect(FOSTEX_250_HARDWARE_CONFIG.controls.channelCount).toBe(4);
    expect(FOSTEX_250_HARDWARE_CONFIG.capabilities.maxSimultaneousRecordings.sync).toBe(4);

    // Dolby B (Sanyo LA2730) conmutable vs Dolby C en 250
    expect(FOSTEX_X15_HARDWARE_CONFIG.noiseReduction.system).toBe('dolby-b');
    expect(FOSTEX_X15_HARDWARE_CONFIG.noiseReduction.switchable).toBe(true);
    expect(FOSTEX_250_HARDWARE_CONFIG.noiseReduction.system).toBe('dolby-c');

    // Pitch ±15% y Wow & Flutter ±0.10% pico
    expect(FOSTEX_X15_HARDWARE_CONFIG.transport.pitchRangeFraction.value).toBeCloseTo(0.15, 4);
    expect(FOSTEX_X15_HARDWARE_CONFIG.transport.wowFlutterPeakDinPercent.value).toBeCloseTo(0.1, 4);

    // Cabezales 2-head + constante de cinta 3180/70 µs (independiente del EQ 100 Hz / 10 kHz)
    expect(FOSTEX_X15_HARDWARE_CONFIG.heads.tapeEqMicroseconds.value).toBe(70);
    expect(FOSTEX_X15_CONFIG.tapeEqualizationRecordUs.value).toContain('3180 / 70');

    // Sin atribuciones no demostradas de JFET ni Clase A en documentación de preamp
    const preampDoc = JSON.stringify(FOSTEX_X15_PREAMP_HARDWARE_CONFIG).toLowerCase();
    expect(preampDoc).not.toContain('jfet');
    expect(preampDoc).not.toContain('clase a');
    expect(preampDoc).not.toContain('class a');
  });

  it('2. PreampFostexX15 modela entradas MIC (-50/-60/-20 dBV, 50 kΩ) vs LINE (-20/+20 dBV, 20 kΩ) y bypass limpio en REMIX', () => {
    const pre = new PreampFostexX15(PROJECT_SAMPLE_RATE, FOSTEX_X15_PREAMP_HARDWARE_CONFIG);

    // En REMIX el previo queda completamente fuera de ruta
    pre.setInputMode('remix', true);
    expect(pre.processSample(0.1234)).toBe(0.1234);

    // En LINE: 0 dB trim nominal, headroom hasta +20 dBV
    pre.setInputMode('line', true);
    expect(pre.getTrimDb()).toBe(0);
    const lineOutRms = measureToneRms((x) => pre.processSample(x), 1000, PROJECT_SAMPLE_RATE, NOMINAL_0VU_INTERNAL);
    expect(lineOutRms).toBeGreaterThan(NOMINAL_0VU_INTERNAL * 0.65);

    // En MIC: ganancia nominal +30 dB (-50 dBV -> 0 VU) y máxima +40 dB (-60 dBV)
    pre.setInputMode('mic', true);
    expect(pre.getTrimDb()).toBe(30);
    const micOutRms = measureToneRms(
      (x) => pre.processSample(x),
      1000,
      PROJECT_SAMPLE_RATE,
      NOMINAL_0VU_INTERNAL * 0.03162 // -30 dB entrada -> amplifica ~+30 dB
    );
    expect(micOutRms).toBeGreaterThan(NOMINAL_0VU_INTERNAL * 0.55);
  });

  it('3. EqFostexX15 implementa BASS 100 Hz ±12 dB y TREBLE 10 kHz ±12 dB con respuesta plana en centro y distinta del Fostex 250', () => {
    expect(FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG.lowShelfCornerHz?.value).toBe(100);
    expect(FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG.highShelfCornerHz?.value).toBe(10000);
    expect(FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG.gainRangeDb.value).toBe(12);

    const eqX15 = new EqFostexX15(PROJECT_SAMPLE_RATE, FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG);
    // Centro (0 dB / 0 dB) es unitario plano
    eqX15.update(100, 0, 10000, 0, true);
    const flat100 = measureToneRms((x) => eqX15.processSample(x), 100);
    const flat10k = measureToneRms((x) => eqX15.processSample(x), 10000);
    const refRms = NOMINAL_0VU_INTERNAL / Math.sqrt(2);
    expect(Math.abs(20 * Math.log10(flat100 / refRms))).toBeLessThan(0.05);
    expect(Math.abs(20 * Math.log10(flat10k / refRms))).toBeLessThan(0.05);

    // Realce BASS +12 dB en 100 Hz y TREBLE +12 dB en 10 kHz
    eqX15.reset();
    eqX15.update(100, 12, 10000, 0, true);
    const boost100Db = 20 * Math.log10(measureToneRms((x) => eqX15.processSample(x), 100) / refRms);
    expect(boost100Db).toBeGreaterThan(8.5);
    expect(boost100Db).toBeLessThan(13.2);

    eqX15.reset();
    eqX15.update(100, 0, 10000, 12, true);
    const boost10kDb = 20 * Math.log10(measureToneRms((x) => eqX15.processSample(x), 10000) / refRms);
    expect(boost10kDb).toBeGreaterThan(8.5);
    expect(boost10kDb).toBeLessThan(13.2);

    // Comparación frente a EqFostex250 (shelf 300 Hz / pico 4 kHz): en 4 kHz el 250 realza fuertemente, el X-15 tiene su control TREBLE en 10 kHz
    const eq250 = new EqFostex250(PROJECT_SAMPLE_RATE, FOSTEX_250_HARDWARE_CONFIG.equalizer);
    eq250.update(300, 0, 4000, 12, true);
    eqX15.reset();
    eqX15.update(100, 0, 10000, 12, true);
    const x15At4kDb = 20 * Math.log10(measureToneRms((x) => eqX15.processSample(x), 4000) / refRms);
    const f250At4kDb = 20 * Math.log10(measureToneRms((x) => eq250.processSample(x), 4000) / refRms);
    expect(f250At4kDb).toBeGreaterThan(x15At4kDb + 3.0);
  });

  it('4. Valida ruteo 4×2 (A->1/3, B->2/4), TAPE OUT 1–4 pre-MONMIX, PHONES independiente y comportamiento 2-head sin simul-sync', () => {
    const tape = new SparseTapeMedium(85.725, 0.047625, PROJECT_SAMPLE_RATE);
    const transport = new TransportEngine(
      85.725,
      FOSTEX_X15_CONFIG.transport,
      FOSTEX_X15_CASSETTE_FORMAT,
      extractTransportControls(FOSTEX_X15_HARDWARE_CONFIG.controls)
    );
    const sys = new FostexX15System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium: tape,
      transport,
    });

    const ext = createDefaultFostexX15SystemSessionExtension();
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'line', fader: 0.75, recAssign: 1 };
    ext.channels[1] = { ...ext.channels[1], inputSelect: 'line', fader: 0.75, recAssign: 2 };
    expect(resolveFostexX15ExtensionRouting(ext, 2).armedTrackIndices).toEqual([0, 1]);

    // Grabar tonos en Pista 1 (Canal A) y Pista 2 (Canal B)
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.2);
    transport.pressRecord();

    const frameCount = 2048;
    const toneA = new Float32Array(frameCount);
    const toneB = new Float32Array(frameCount);
    for (let i = 0; i < frameCount; i++) {
      toneA[i] = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE);
      toneB[i] = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 660 * i) / PROJECT_SAMPLE_RATE);
    }

    for (let b = 0; b < 14; b++) {
      const out = sys.processBlock({ extInA: toneA, extInB: toneB }, frameCount);
      // 2-head: durante grabación activa de Pista 1 y Pista 2, la lectura off-tape de esas pistas está silenciada
      expect(measureRms(out.tapeOut[0])).toBe(0);
      expect(measureRms(out.tapeOut[1])).toBe(0);
    }

    // Rebobinar y reproducir primero ambos en SAFE para medir TAPE OUT pre-MONMIX vs PHONES
    transport.pressStop();
    ext.channels[0].recAssign = 'safe';
    ext.channels[1].recAssign = 'safe';
    ext.monmix[0].gain = 0; // MONMIX GAIN de Pista 1 cerrado a cero
    ext.monmix[1].gain = 0;
    ext.phonesLevel = 0; // PHONES cerrado a cero
    sys.applySessionExtension(ext, true);
    sys.reset();

    transport.seekToMeters(0.205);
    transport.pressPlay();

    // Avanzar estabilización del transporte y leer TAPE OUT pre-MONMIX
    let pbOut = sys.processBlock({ extInA: null, extInB: null }, frameCount);
    for (let b = 0; b < 5; b++) {
      pbOut = sys.processBlock({ extInA: null, extInB: null }, frameCount);
    }

    // TAPE OUT 1 y 2 siguen con señal plena aun cuando MONMIX GAIN = 0 (salidas pre-MONMIX)
    const tapeOut1Rms = measureRms(pbOut.tapeOut[0], 256);
    const tapeOut2Rms = measureRms(pbOut.tapeOut[1], 256);
    expect(tapeOut1Rms).toBeGreaterThan(0.01);
    expect(tapeOut2Rms).toBeGreaterThan(0.01);
    // Con MONMIX cerrado y canales sin señal externa, LINE OUT está en silencio
    expect(measureRms(pbOut.lineOutL, 256)).toBeLessThan(0.0005);

    // Abrir MONMIX Pista 1 hacia Canal A con PHONES = 0 -> LINE OUT suena, PHONES permanece silenciado
    ext.monmix[0].gain = 0.85;
    ext.monmix[0].pan = -1;
    ext.phonesLevel = 0;
    sys.applySessionExtension(ext, true);
    const outPhonesZero = sys.processBlock({ extInA: null, extInB: null }, frameCount);
    expect(measureRms(outPhonesZero.lineOutL, 256)).toBeGreaterThan(0.01);
    expect(measureRms(outPhonesZero.phonesL, 256)).toBe(0);

    // Subir PHONES -> PHONES suena proporcionalmente sin alterar LINE OUT
    ext.phonesLevel = 0.85;
    sys.applySessionExtension(ext, true);
    const outPhonesOpen = sys.processBlock({ extInA: null, extInB: null }, frameCount);
    expect(measureRms(outPhonesOpen.phonesL, 256)).toBeGreaterThan(0.01);

    // Con Track 1 re-armada en grabación activa (2-head sin simul-sync), Track 1 TAPE OUT se silencia mientras Track 2 TAPE OUT continúa reproduciendo
    transport.pressStop();
    ext.channels[0].recAssign = 1;
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.205);
    transport.pressRecord();
    let recMixOut = sys.processBlock({ extInA: null, extInB: null }, frameCount);
    for (let b = 0; b < 5; b++) {
      recMixOut = sys.processBlock({ extInA: null, extInB: null }, frameCount);
    }
    expect(measureRms(recMixOut.tapeOut[0])).toBe(0);
    expect(measureRms(recMixOut.tapeOut[1], 256)).toBeGreaterThan(0.01);
  });

  it('5. Pitch ±15% altera velocidad real y frecuencia de reproducción en 1⅞ ips', () => {
    const tape = new SparseTapeMedium(85.725, 0.047625, PROJECT_SAMPLE_RATE);
    const transport = new TransportEngine(
      85.725,
      FOSTEX_X15_CONFIG.transport,
      FOSTEX_X15_CASSETTE_FORMAT,
      extractTransportControls(FOSTEX_X15_HARDWARE_CONFIG.controls)
    );
    const sys = new FostexX15System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium: tape,
      transport,
    });

    const ext = createDefaultFostexX15SystemSessionExtension();
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'line', fader: 0.75, recAssign: 1 };
    sys.applySessionExtension(ext, true);

    transport.seekToMeters(0.1);
    transport.pressRecord();
    const nFrames = 2048;
    const tone400 = new Float32Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      tone400[i] = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 400 * i) / PROJECT_SAMPLE_RATE);
    }
    for (let b = 0; b < 14; b++) {
      sys.processBlock({ extInA: tone400, extInB: null }, nFrames);
    }

    // Reproducir a pitch +15%
    transport.pressStop();
    ext.channels[0].recAssign = 'safe';
    ext.pitchFraction = 0.15;
    sys.applySessionExtension(ext, true);
    transport.setPitch(0.15);
    sys.reset();

    transport.seekToMeters(0.105);
    transport.pressPlay();
    let pb = sys.processBlock({ extInA: null, extInB: null }, nFrames);
    for (let b = 0; b < 6; b++) {
      pb = sys.processBlock({ extInA: null, extInB: null }, nFrames);
    }
    const freqAtPlus15 = estimateZeroCrossingFrequency(pb.tapeOut[0], PROJECT_SAMPLE_RATE);
    expect(freqAtPlus15).toBeGreaterThan(445);
    expect(freqAtPlus15).toBeLessThan(475);
  });

  it('6. Reproduce la realimentación real de ping-pong si MONMIX GAIN de la pista destino queda abierto en REMIX, y ping-pong limpio cuando está en 0', () => {
    const ext = createDefaultFostexX15SystemSessionExtension();
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'remix', fader: 0.85, recAssign: 1 };
    ext.monmix[0] = { trackNumber: 1, gain: 0.85, pan: -1 }; // Destino Pista 1 abierto -> realimentación!
    ext.monmix[1] = { trackNumber: 2, gain: 0.8, pan: -1 };

    const fbDetected = detectFostexX15PingPongFeedback(ext);
    expect(fbDetected.active).toBe(true);
    expect(fbDetected.warningTracks).toEqual([1]);

    const tape = new SparseTapeMedium(85.725, 0.047625, PROJECT_SAMPLE_RATE);
    const transport = new TransportEngine(
      85.725,
      FOSTEX_X15_CONFIG.transport,
      FOSTEX_X15_CASSETTE_FORMAT,
      extractTransportControls(FOSTEX_X15_HARDWARE_CONFIG.controls)
    );
    const sys = new FostexX15System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium: tape,
      transport,
    });
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.1);
    transport.pressRecord();

    // Excitar Pista 2 en cinta para iniciar el lazo de monitorización y verificar acumulación de feedback
    const sr = PROJECT_SAMPLE_RATE;
    const impulse = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      impulse[i] = NOMINAL_0VU_INTERNAL * 0.5 * Math.sin((2 * Math.PI * 500 * i) / sr);
    }
    const baseSample = Math.floor(0.101 * (sr / 0.047625));
    for (let s = 0; s < 16384; s++) {
      tape.writeSample(1, baseSample + s, impulse[s % 128]);
    }

    let fbBlock = sys.processBlock({ extInA: null, extInB: null }, 1024);
    for (let b = 0; b < 8; b++) {
      fbBlock = sys.processBlock({ extInA: null, extInB: null }, 1024);
    }
    const feedbackEnergy = measureRms(fbBlock.recordMeters[0], 128);
    expect(feedbackEnergy).toBeGreaterThan(0.05);

    // Cerrar MONMIX GAIN de pista destino 1 a 0 -> sin advertencia de feedback
    ext.monmix[0].gain = 0;
    const cleanFb = detectFostexX15PingPongFeedback(ext);
    expect(cleanFb.active).toBe(false);
    expect(cleanFb.warningTracks).toEqual([]);
  });
});
