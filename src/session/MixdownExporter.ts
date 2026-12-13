import { resampleFloat32Sinc } from '../audio/AudioStandard';
import { encodeFlac, SupportedFlacBitDepth } from '../audio/flacEncoder';
import { encodeMp3, SupportedMp3Bitrate, SupportedMp3Mode } from '../audio/mp3Encoder';
import { encodePcmWav, SupportedWavBitDepth } from '../audio/wavEncoder';
import type { MachineId } from '../machines/Machine';
import type { UniversalRoutingGraphConfig } from '../routing/UniversalRoutingTypes';
import type { CaseAutomationState } from './CaseAutomation';
import type { MachineSessionExtensionMap } from './MachineSessionExtensions';
import type { MixerState } from './Session';

export type MixdownFormat = 'wav' | 'flac' | 'mp3';
export type MixdownSampleRate = 44100 | 48000 | 88200 | 96000;
export type MixdownCaptureSource = 'offline' | 'realtime';

export interface MixdownMetadata {
  projectName: string;
  mixName: string;
  artist: string;
  album: string;
  versionNumber: number;
  exportDateIso: string;
  comments: string;
}

export interface MixdownExportConfig {
  format: MixdownFormat;
  sampleRate: MixdownSampleRate;
  wavBitDepth: SupportedWavBitDepth;
  flacBitDepth: SupportedFlacBitDepth;
  flacCompressionLevel: number; // 0..8
  mp3Mode: SupportedMp3Mode;
  mp3BitrateKbps: SupportedMp3Bitrate;
  mp3VbrQuality: number; // 0..9
  dither: boolean;
  metadata: MixdownMetadata;
}

export interface MixdownAudioMetrics {
  peakLinear: number;
  peakDbfs: number;
  rmsDbfs: number;
  integratedLufs: number;
  clippedSamples: number;
  hasClipping: boolean;
  durationSeconds: number;
  sampleCount: number;
}

export interface MixdownExportReceipt {
  id: string;
  mixVersionId: string;
  filename: string;
  targetPath: string;
  storageLocation: 'directory-handle' | 'file-picker' | 'browser-download';
  format: MixdownFormat;
  sampleRate: MixdownSampleRate;
  bitDepth?: SupportedWavBitDepth | SupportedFlacBitDepth;
  flacCompressionLevel?: number;
  mp3Mode?: SupportedMp3Mode;
  mp3BitrateKbps?: SupportedMp3Bitrate;
  mp3VbrQuality?: number;
  ditherApplied: boolean;
  durationSeconds: number;
  fileSizeBytes: number;
  metrics: MixdownAudioMetrics;
  exportedAtIso: string;
  status: 'ok' | 'error';
  errorMessage?: string;
}

export interface MixdownStoragePreferences {
  defaultFolderLabel: string;
  lastFolderLabel: string;
  lastSubfolder: string;
  directoryHandle?: FileSystemDirectoryHandle | null;
  exportedFilesIndex: string[];
}

export interface MixdownVersionRecord {
  id: string;
  versionNumber: number;
  name: string;
  notes: string;
  createdAtIso: string;
  startedAtIso: string;
  endedAtIso: string;
  startMeters: number;
  endMeters: number;
  captureMode: MixdownCaptureSource;
  machineId: MachineId;
  sessionId: string;
  cassetteId: string;
  cassetteLabel: string;
  deviceUsed: string;
  sampleRate: number; // Canonical master rate (48000 Hz)
  bitDepth: 24;
  durationSeconds: number;
  leftChannel: Float32Array;
  rightChannel: Float32Array;
  metrics: MixdownAudioMetrics;
  warnings: string[];
  mixerSnapshot: MixerState;
  routingSnapshot?: UniversalRoutingGraphConfig;
  automationSnapshot?: CaseAutomationState;
  machineExtensionsSnapshot?: MachineSessionExtensionMap;
  auxReturnGain: number;
  auxLoopback: boolean;
  tailSecondsAdded?: number;
  externalLiveInputWarnings?: string[];
  exportConfig?: MixdownExportConfig;
  exports: MixdownExportReceipt[];
}

export const DEFAULT_MIXDOWN_STORAGE_PREFERENCES: MixdownStoragePreferences = {
  defaultFolderLabel: 'C.A.S.E. Mixdowns',
  lastFolderLabel: 'C.A.S.E. Mixdowns',
  lastSubfolder: '',
  directoryHandle: null,
  exportedFilesIndex: [],
};

export function createDefaultMixdownExportConfig(params?: {
  projectName?: string;
  mixName?: string;
  versionNumber?: number;
  cassetteLabel?: string;
}): MixdownExportConfig {
  return {
    format: 'wav',
    sampleRate: 48000,
    wavBitDepth: 24,
    flacBitDepth: 24,
    flacCompressionLevel: 5,
    mp3Mode: 'cbr',
    mp3BitrateKbps: 320,
    mp3VbrQuality: 2,
    dither: true,
    metadata: {
      projectName: params?.projectName || 'C.A.S.E. Session',
      mixName: params?.mixName || 'Mix Estéreo',
      artist: 'C.A.S.E. Studio',
      album: params?.cassetteLabel || 'Cassette Master',
      versionNumber: params?.versionNumber ?? 1,
      exportDateIso: new Date().toISOString(),
      comments: 'Mezcla generada con C.A.S.E. Analog Studio Emulator',
    },
  };
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * ITU-R BS.1770-4 K-weighting stage 1 (head-effect high-shelf +4 dB @ ~1.5 kHz)
 * and stage 2 (RLB high-pass @ ~38 Hz) computed for the given sample rate.
 */
function createKWeightingBiquads(sampleRate: number): [BiquadCoeffs, BiquadCoeffs] {
  const sr = Math.max(8000, sampleRate);
  // Stage 1: pre-filter high shelf (+3.9998 dB, Q = 0.707175, f0 = 1681.974 Hz)
  {
    const db = 3.999843853973347;
    const f0 = 1681.974450955533;
    const Q = 0.7071752369554196;
    const K = Math.tan((Math.PI * f0) / sr);
    const Vh = Math.pow(10, db / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    const stage1: BiquadCoeffs = {
      b0: (Vh + (Vb * K) / Q + K * K) / a0,
      b1: (2 * (K * K - Vh)) / a0,
      b2: (Vh - (Vb * K) / Q + K * K) / a0,
      a1: (2 * (K * K - 1)) / a0,
      a2: (1 - K / Q + K * K) / a0,
    };

    // Stage 2: RLB high-pass (f0 = 38.135 Hz, Q = 0.500327)
    const f1 = 38.13547087602444;
    const Q1 = 0.5003270373238773;
    const K1 = Math.tan((Math.PI * f1) / sr);
    const a0_2 = 1 + K1 / Q1 + K1 * K1;
    const stage2: BiquadCoeffs = {
      b0: 1 / a0_2,
      b1: -2 / a0_2,
      b2: 1 / a0_2,
      a1: (2 * (K1 * K1 - 1)) / a0_2,
      a2: (1 - K1 / Q1 + K1 * K1) / a0_2,
    };
    return [stage1, stage2];
  }
}

function applyBiquadInPlace(
  src: Float32Array,
  c1: BiquadCoeffs,
  c2: BiquadCoeffs,
  outSq: Float64Array
): void {
  let x1a = 0;
  let x2a = 0;
  let y1a = 0;
  let y2a = 0;
  let x1b = 0;
  let x2b = 0;
  let y1b = 0;
  let y2b = 0;
  for (let i = 0; i < src.length; i++) {
    const x = src[i];
    const yA = c1.b0 * x + c1.b1 * x1a + c1.b2 * x2a - c1.a1 * y1a - c1.a2 * y2a;
    x2a = x1a;
    x1a = x;
    y2a = y1a;
    y1a = yA;

    const yB = c2.b0 * yA + c2.b1 * x1b + c2.b2 * x2b - c2.a1 * y1b - c2.a2 * y2b;
    x2b = x1b;
    x1b = yA;
    y2b = y1b;
    y1b = yB;

    outSq[i] += yB * yB;
  }
}

/**
 * Computes Peak dBFS, RMS dBFS, clipping count, and ITU-R BS.1770-4 gated Integrated LUFS.
 */
export function measureStereoAudioMetrics(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): MixdownAudioMetrics {
  const n = Math.min(left.length, right.length);
  const durationSeconds = n / Math.max(1, sampleRate);
  if (n === 0) {
    return {
      peakLinear: 0,
      peakDbfs: -Infinity,
      rmsDbfs: -Infinity,
      integratedLufs: -70,
      clippedSamples: 0,
      hasClipping: false,
      durationSeconds: 0,
      sampleCount: 0,
    };
  }

  let peakLinear = 0;
  let sumSq = 0;
  let clippedSamples = 0;

  for (let i = 0; i < n; i++) {
    const aL = Math.abs(left[i]);
    const aR = Math.abs(right[i]);
    if (aL > peakLinear) peakLinear = aL;
    if (aR > peakLinear) peakLinear = aR;
    if (aL >= 0.9999) clippedSamples++;
    if (aR >= 0.9999) clippedSamples++;
    sumSq += left[i] * left[i] + right[i] * right[i];
  }

  const peakDbfs = peakLinear > 1e-10 ? 20 * Math.log10(peakLinear) : -120;
  const rms = Math.sqrt(sumSq / (2 * n));
  const rmsDbfs = rms > 1e-10 ? 20 * Math.log10(rms) : -120;

  // ITU-R BS.1770 K-weighted integrated loudness with 400ms blocks, 75% overlap (100ms step)
  const [c1, c2] = createKWeightingBiquads(sampleRate);
  const kSumSq = new Float64Array(n);
  applyBiquadInPlace(left, c1, c2, kSumSq);
  applyBiquadInPlace(right, c1, c2, kSumSq);

  const blockSamples = Math.max(1, Math.round(0.4 * sampleRate));
  const hopSamples = Math.max(1, Math.round(0.1 * sampleRate));
  const blockMeanPowers: number[] = [];

  if (n < blockSamples) {
    let total = 0;
    for (let i = 0; i < n; i++) total += kSumSq[i];
    blockMeanPowers.push(total / n);
  } else {
    // Prefix sums for O(N) block energy
    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      prefix[i + 1] = prefix[i] + kSumSq[i];
    }
    for (let start = 0; start + blockSamples <= n; start += hopSamples) {
      const energy = (prefix[start + blockSamples] - prefix[start]) / blockSamples;
      blockMeanPowers.push(energy);
    }
  }

  // Absolute gate (-70 LUFS)
  const absThreshold = Math.pow(10, (-70 + 0.691) / 10);
  const aboveAbs = blockMeanPowers.filter((z) => z > absThreshold);
  let integratedLufs = -70;
  if (aboveAbs.length > 0) {
    const absMean = aboveAbs.reduce((a, b) => a + b, 0) / aboveAbs.length;
    const relThresholdDb = -0.691 + 10 * Math.log10(absMean) - 10;
    const relThreshold = Math.pow(10, (relThresholdDb + 0.691) / 10);
    const aboveRel = aboveAbs.filter((z) => z > relThreshold);
    if (aboveRel.length > 0) {
      const finalMean = aboveRel.reduce((a, b) => a + b, 0) / aboveRel.length;
      integratedLufs = Math.max(-70, -0.691 + 10 * Math.log10(finalMean));
    }
  }

  return {
    peakLinear,
    peakDbfs: Number.isFinite(peakDbfs) ? peakDbfs : -120,
    rmsDbfs: Number.isFinite(rmsDbfs) ? rmsDbfs : -120,
    integratedLufs: Number.isFinite(integratedLufs) ? integratedLufs : -70,
    clippedSamples,
    hasClipping: clippedSamples > 0,
    durationSeconds,
    sampleCount: n,
  };
}

/**
 * Calculates the gain offset in dB required to level-match a mixdown version
 * against a reference integrated LUFS (clamped to safe [-18, +18] dB range).
 */
export function computeLevelMatchGainDb(
  versionLufs: number,
  referenceLufs: number
): number {
  if (!Number.isFinite(versionLufs) || !Number.isFinite(referenceLufs)) return 0;
  if (versionLufs <= -65 || referenceLufs <= -65) return 0;
  const delta = referenceLufs - versionLufs;
  return Math.max(-18, Math.min(18, delta));
}

export function sanitizeMixdownFilename(rawName: string, format: MixdownFormat): string {
  const base = rawName
    .trim()
    .replace(/\.(wav|flac|mp3)$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ');
  const safeBase = base.length > 0 ? base : 'case-mixdown';
  return `${safeBase}.${format}`;
}

export function sanitizeSubfolderPath(rawSubfolder: string): string {
  return rawSubfolder
    .split(/[/\\]+/)
    .map((part) => part.trim().replace(/[:*?"<>|]+/g, ''))
    .filter((part) => part.length > 0 && part !== '.' && part !== '..')
    .join('/');
}

export function formatMixdownPathPreview(
  prefs: MixdownStoragePreferences,
  subfolder: string,
  filenameBase: string,
  format: MixdownFormat
): string {
  const root = (prefs.lastFolderLabel || prefs.defaultFolderLabel || 'C.A.S.E. Mixdowns').trim();
  const cleanSub = sanitizeSubfolderPath(subfolder);
  const file = sanitizeMixdownFilename(filenameBase, format);
  return cleanSub ? `${root}/${cleanSub}/${file}` : `${root}/${file}`;
}

export function isFileSystemDirectoryPickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export function isFileSystemSavePickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function';
}

export function shouldApplyDitherForConfig(config: MixdownExportConfig): boolean {
  if (config.format === 'mp3') return false;
  if (config.format === 'wav') {
    if (config.wavBitDepth === 32) return false;
    return config.dither;
  }
  // FLAC 24-bit preserves the 24-bit PCM master resolution cleanly without unnecessary dither;
  // 16-bit FLAC applies TPDF dither when enabled.
  if (config.flacBitDepth === 24) return false;
  return config.dither;
}

export function formatFileSizeBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatMixdownDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

export async function pickMixdownDestinationDirectory(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  folderLabel?: string;
  handle?: FileSystemDirectoryHandle;
  error?: string;
}> {
  if (!isFileSystemDirectoryPickerSupported()) {
    return {
      ok: false,
      error:
        'Este navegador no expone selector nativo de carpetas; se usará descarga directa con la ruta y nombre configurados.',
    };
  }
  try {
    const picker = (window as unknown as {
      showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite' });
    return {
      ok: true,
      folderLabel: handle.name || 'Carpeta seleccionada',
      handle,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'No se pudo seleccionar la carpeta de destino.',
    };
  }
}

async function resolveNestedDirectory(
  root: FileSystemDirectoryHandle,
  subfolder: string,
  create: boolean
): Promise<FileSystemDirectoryHandle | null> {
  const parts = sanitizeSubfolderPath(subfolder)
    .split('/')
    .filter(Boolean);
  let dir = root;
  for (const part of parts) {
    try {
      dir = await dir.getDirectoryHandle(part, { create });
    } catch {
      return null;
    }
  }
  return dir;
}

export async function checkMixdownFileExists(
  prefs: MixdownStoragePreferences,
  subfolder: string,
  filenameBase: string,
  format: MixdownFormat
): Promise<boolean> {
  const targetPath = formatMixdownPathPreview(prefs, subfolder, filenameBase, format);
  if (prefs.directoryHandle) {
    try {
      const dir = await resolveNestedDirectory(prefs.directoryHandle, subfolder, false);
      if (dir) {
        const file = sanitizeMixdownFilename(filenameBase, format);
        await dir.getFileHandle(file, { create: false });
        return true;
      }
    } catch {
      // Not found on disk
    }
  }
  return prefs.exportedFilesIndex.includes(targetPath);
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }, 4000);
}

export interface ExportFromMasterOptions {
  mixVersionId: string;
  filenameBase: string;
  subfolder?: string;
  allowOverwrite?: boolean;
  triggerDownload?: boolean;
  useSaveFilePicker?: boolean;
}

/**
 * Encodes a cached 48 kHz float32 Master into WAV (16/24/32f), FLAC (16/24), or MP3 (CBR/VBR)
 * at the requested sample rate without ever re-rendering DSP or transcoding from lossy files.
 */
export async function encodeMasterAudioForExport(
  masterLeft: Float32Array,
  masterRight: Float32Array,
  masterSampleRate: number,
  config: MixdownExportConfig
): Promise<{
  bytes: Uint8Array;
  blob: Blob;
  mimeType: string;
  effectiveSampleRate: MixdownSampleRate;
  ditherApplied: boolean;
  metrics: MixdownAudioMetrics;
}> {
  const effectiveSampleRate: MixdownSampleRate =
    config.format === 'mp3' && config.sampleRate > 48000 ? 48000 : config.sampleRate;

  const targetLeft =
    Math.abs(effectiveSampleRate - masterSampleRate) >= 1
      ? resampleFloat32Sinc(masterLeft, masterSampleRate, effectiveSampleRate)
      : masterLeft;
  const targetRight =
    Math.abs(effectiveSampleRate - masterSampleRate) >= 1
      ? resampleFloat32Sinc(masterRight, masterSampleRate, effectiveSampleRate)
      : masterRight;

  const metrics = measureStereoAudioMetrics(targetLeft, targetRight, effectiveSampleRate);
  const meta = {
    ...config.metadata,
    exportDateIso: config.metadata.exportDateIso || new Date().toISOString(),
  };

  const ditherRequested = shouldApplyDitherForConfig(config);

  if (config.format === 'wav') {
    const ditherApplied = ditherRequested;
    const buf = encodePcmWav([targetLeft, targetRight], effectiveSampleRate, {
      bitDepth: config.wavBitDepth,
      dither: ditherApplied,
      metadata: meta,
    });
    const bytes = new Uint8Array(buf);
    const mimeType = 'audio/wav';
    return {
      bytes,
      blob: new Blob([bytes], { type: mimeType }),
      mimeType,
      effectiveSampleRate,
      ditherApplied,
      metrics,
    };
  }

  if (config.format === 'flac') {
    const ditherApplied = ditherRequested;
    const bytes = new Uint8Array(encodeFlac([targetLeft, targetRight], effectiveSampleRate, {
      bitDepth: config.flacBitDepth,
      compressionLevel: config.flacCompressionLevel,
      dither: ditherApplied,
      metadata: meta,
    }));
    const mimeType = 'audio/flac';
    return {
      bytes,
      blob: new Blob([bytes], { type: mimeType }),
      mimeType,
      effectiveSampleRate,
      ditherApplied,
      metrics,
    };
  }

  // MP3 (CBR / VBR with ID3v2.3)
  const bytes = new Uint8Array(await encodeMp3([targetLeft, targetRight], effectiveSampleRate, {
    mode: config.mp3Mode,
    bitrateKbps: config.mp3BitrateKbps,
    vbrQuality: config.mp3VbrQuality,
    metadata: meta,
  }));
  const mimeType = 'audio/mpeg';
  return {
    bytes,
    blob: new Blob([bytes], { type: mimeType }),
    mimeType,
    effectiveSampleRate,
    ditherApplied: false,
    metrics,
  };
}

export async function exportMixdownFromMaster(
  masterLeft: Float32Array,
  masterRight: Float32Array,
  masterSampleRate: number,
  config: MixdownExportConfig,
  storagePrefs: MixdownStoragePreferences,
  options: ExportFromMasterOptions
): Promise<{
  receipt: MixdownExportReceipt;
  blob: Blob | null;
  bytes: Uint8Array | null;
  updatedStoragePrefs: MixdownStoragePreferences;
  requiresOverwriteConfirm?: boolean;
}> {
  const subfolder = options.subfolder ?? storagePrefs.lastSubfolder ?? '';
  const filename = sanitizeMixdownFilename(options.filenameBase, config.format);
  const targetPath = formatMixdownPathPreview(storagePrefs, subfolder, options.filenameBase, config.format);
  const nowIso = new Date().toISOString();

  if (!options.allowOverwrite) {
    const exists = await checkMixdownFileExists(storagePrefs, subfolder, options.filenameBase, config.format);
    if (exists) {
      return {
        receipt: {
          id: `exp-over-${Date.now()}`,
          mixVersionId: options.mixVersionId,
          filename,
          targetPath,
          storageLocation: storagePrefs.directoryHandle ? 'directory-handle' : 'browser-download',
          format: config.format,
          sampleRate: config.format === 'mp3' && config.sampleRate > 48000 ? 48000 : config.sampleRate,
          bitDepth:
            config.format === 'wav'
              ? config.wavBitDepth
              : config.format === 'flac'
              ? config.flacBitDepth
              : undefined,
          ditherApplied: false,
          durationSeconds: masterLeft.length / Math.max(1, masterSampleRate),
          fileSizeBytes: 0,
          metrics: measureStereoAudioMetrics(masterLeft, masterRight, masterSampleRate),
          exportedAtIso: nowIso,
          status: 'error',
          errorMessage: `El archivo "${targetPath}" ya existe. Confirmá la sobrescritura o elegí otro nombre.`,
        },
        blob: null,
        bytes: null,
        updatedStoragePrefs: storagePrefs,
        requiresOverwriteConfirm: true,
      };
    }
  }

  try {
    const encoded = await encodeMasterAudioForExport(
      masterLeft,
      masterRight,
      masterSampleRate,
      config
    );

    let storageLocation: MixdownExportReceipt['storageLocation'] = 'browser-download';
    let resolvedTargetPath = targetPath;
    if (storagePrefs.directoryHandle) {
      const dir = await resolveNestedDirectory(storagePrefs.directoryHandle, subfolder, true);
      if (dir) {
        const fileHandle = await dir.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(new Uint8Array(encoded.bytes));
        await writable.close();
        storageLocation = 'directory-handle';
      } else if (options.triggerDownload !== false) {
        triggerBrowserDownload(encoded.blob, filename);
      }
    } else if (options.useSaveFilePicker && isFileSystemSavePickerSupported()) {
      const savePicker = (window as unknown as {
        showSaveFilePicker: (opts: {
          suggestedName: string;
          types?: Array<{ description: string; accept: Record<string, string[]> }>;
        }) => Promise<FileSystemFileHandle>;
      }).showSaveFilePicker;
      try {
        const fileHandle = await savePicker({
          suggestedName: filename,
          types: [
            {
              description: `${config.format.toUpperCase()} Audio`,
              accept: { [encoded.mimeType]: [`.${config.format}`] },
            },
          ],
        });
        const writable = await fileHandle.createWritable();
        await writable.write(new Uint8Array(encoded.bytes));
        await writable.close();
        storageLocation = 'file-picker';
        if (fileHandle.name) {
          resolvedTargetPath = formatMixdownPathPreview(
            storagePrefs,
            subfolder,
            fileHandle.name,
            config.format
          );
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw new Error('Exportación cancelada en el selector de archivos.');
        }
        if (options.triggerDownload !== false) {
          triggerBrowserDownload(encoded.blob, filename);
        }
      }
    } else if (options.triggerDownload !== false) {
      triggerBrowserDownload(encoded.blob, filename);
    }

    const nextIndex = storagePrefs.exportedFilesIndex.includes(resolvedTargetPath)
      ? storagePrefs.exportedFilesIndex
      : [...storagePrefs.exportedFilesIndex, resolvedTargetPath];

    const updatedStoragePrefs: MixdownStoragePreferences = {
      ...storagePrefs,
      lastSubfolder: sanitizeSubfolderPath(subfolder),
      exportedFilesIndex: nextIndex,
    };

    const receipt: MixdownExportReceipt = {
      id: `exp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      mixVersionId: options.mixVersionId,
      filename,
      targetPath: resolvedTargetPath,
      storageLocation,
      format: config.format,
      sampleRate: encoded.effectiveSampleRate,
      bitDepth:
        config.format === 'wav'
          ? config.wavBitDepth
          : config.format === 'flac'
          ? config.flacBitDepth
          : undefined,
      ...(config.format === 'flac'
        ? { flacCompressionLevel: config.flacCompressionLevel }
        : {}),
      ...(config.format === 'mp3'
        ? {
            mp3Mode: config.mp3Mode,
            ...(config.mp3Mode === 'cbr'
              ? { mp3BitrateKbps: config.mp3BitrateKbps }
              : { mp3VbrQuality: config.mp3VbrQuality }),
          }
        : {}),
      ditherApplied: encoded.ditherApplied,
      durationSeconds: encoded.metrics.durationSeconds,
      fileSizeBytes: encoded.bytes.byteLength,
      metrics: encoded.metrics,
      exportedAtIso: nowIso,
      status: 'ok',
    };

    return {
      receipt,
      blob: encoded.blob,
      bytes: encoded.bytes,
      updatedStoragePrefs,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error al codificar o guardar el mixdown.';
    return {
      receipt: {
        id: `exp-err-${Date.now()}`,
        mixVersionId: options.mixVersionId,
        filename,
        targetPath,
        storageLocation: storagePrefs.directoryHandle ? 'directory-handle' : 'browser-download',
        format: config.format,
        sampleRate: config.sampleRate,
        ditherApplied: false,
        durationSeconds: masterLeft.length / Math.max(1, masterSampleRate),
        fileSizeBytes: 0,
        metrics: measureStereoAudioMetrics(masterLeft, masterRight, masterSampleRate),
        exportedAtIso: nowIso,
        status: 'error',
        errorMessage: message,
      },
      blob: null,
      bytes: null,
      updatedStoragePrefs: storagePrefs,
    };
  }
}
