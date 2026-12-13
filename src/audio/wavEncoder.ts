import { PROJECT_PCM_BIT_DEPTH } from './AudioStandard';

export type SupportedWavBitDepth = 16 | 24 | 32;

export interface WavMetadataOptions {
  projectName?: string;
  mixName?: string;
  artist?: string;
  album?: string;
  versionNumber?: number;
  exportDateIso?: string;
  comments?: string;
}

export interface EncodeWavOptions {
  bitDepth?: SupportedWavBitDepth;
  dither?: boolean;
  metadata?: WavMetadataOptions;
}

/**
 * Deterministic TPDF (Triangular Probability Density Function) dither generator
 * seeded per export so repeated master exports remain bit-reproducible while eliminating
 * quantization harmonic distortion when reducing float32 to 16-bit or 24-bit PCM.
 */
function createDitherPrng(seed = 0x5f3759df): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const u1 = state / 0x100000000;
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const u2 = state / 0x100000000;
    // Triangular distribution in (-1, +1)
    return u1 - u2;
  };
}

function encodeAscii(str: string, maxBytes?: number): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes.push(code >= 0x20 && code <= 0x7e ? code : code === 0x0a || code === 0x0d ? code : 0x3f);
    if (maxBytes !== undefined && bytes.length >= maxBytes) break;
  }
  return new Uint8Array(bytes);
}

function encodeUtf8(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function makeRiffChunk(id: string, payload: Uint8Array): Uint8Array {
  const pad = payload.length % 2 === 1 ? 1 : 0;
  const out = new Uint8Array(8 + payload.length + pad);
  for (let i = 0; i < 4; i++) {
    out[i] = id.charCodeAt(i) & 0xff;
  }
  const view = new DataView(out.buffer);
  view.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildBextChunk(meta: WavMetadataOptions, sampleRate: number, bitDepth: SupportedWavBitDepth): Uint8Array {
  // BWF 'bext' v1 structure is 602 bytes + CodingHistory ASCII
  const iso = meta.exportDateIso || new Date().toISOString();
  const dateStr = iso.slice(0, 10);
  const timeStr = iso.slice(11, 19) || '00:00:00';
  const desc = [meta.projectName, meta.mixName, meta.comments].filter(Boolean).join(' - ') || 'C.A.S.E. Mixdown';
  const codingHistory = `A=PCM,F=${Math.round(sampleRate)},W=${bitDepth},M=stereo,T=CASE\r\n`;
  const codingBytes = encodeAscii(codingHistory);
  const payload = new Uint8Array(602 + codingBytes.length);
  const view = new DataView(payload.buffer);

  payload.set(encodeAscii(desc, 255), 0); // Description [256]
  payload.set(encodeAscii(meta.artist || 'C.A.S.E. Studio', 31), 256); // Originator [32]
  payload.set(encodeAscii(`CASE-V${meta.versionNumber ?? 1}`, 31), 288); // OriginatorReference [32]
  payload.set(encodeAscii(dateStr, 10), 320); // OriginationDate [10]
  payload.set(encodeAscii(timeStr, 8), 330); // OriginationTime [8]
  view.setUint32(338, 0, true); // TimeReferenceLow
  view.setUint32(342, 0, true); // TimeReferenceHigh
  view.setUint16(346, 1, true); // BWF Version = 1
  payload.set(codingBytes, 602);
  return makeRiffChunk('bext', payload);
}

function buildIxmlChunk(meta: WavMetadataOptions): Uint8Array {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<BWFXML>` +
    `<IXML_VERSION>1.5</IXML_VERSION>` +
    `<PROJECT>${escapeXml(meta.projectName || 'C.A.S.E. Session')}</PROJECT>` +
    `<SCENE>${escapeXml(meta.mixName || 'Stereo Mixdown')}</SCENE>` +
    `<TAKE>${meta.versionNumber ?? 1}</TAKE>` +
    `<TAPE>${escapeXml(meta.album || 'Cassette Mix')}</TAPE>` +
    `<NOTE>${escapeXml(meta.comments || '')}</NOTE>` +
    `<USER>` +
    `<ARTIST>${escapeXml(meta.artist || '')}</ARTIST>` +
    `<EXPORT_DATE>${escapeXml(meta.exportDateIso || new Date().toISOString())}</EXPORT_DATE>` +
    `</USER>` +
    `</BWFXML>`;
  return makeRiffChunk('iXML', encodeUtf8(xml));
}

function buildListInfoChunk(meta: WavMetadataOptions): Uint8Array | null {
  const entries: Array<[string, string]> = [];
  if (meta.mixName) entries.push(['INAM', meta.mixName]);
  if (meta.artist) entries.push(['IART', meta.artist]);
  if (meta.album || meta.projectName) entries.push(['IPRD', meta.album || meta.projectName || '']);
  if (meta.comments) entries.push(['ICMT', meta.comments]);
  if (meta.exportDateIso) entries.push(['ICRD', meta.exportDateIso.slice(0, 10)]);
  entries.push(['ISFT', 'C.A.S.E. Analog Studio Emulator']);

  if (entries.length === 0) return null;
  const subChunks = entries.map(([id, text]) => makeRiffChunk(id, encodeUtf8(`${text}\0`)));
  const totalLen = 4 + subChunks.reduce((acc, c) => acc + c.length, 0);
  const payload = new Uint8Array(totalLen);
  payload[0] = 'I'.charCodeAt(0);
  payload[1] = 'N'.charCodeAt(0);
  payload[2] = 'F'.charCodeAt(0);
  payload[3] = 'O'.charCodeAt(0);
  let off = 4;
  for (const c of subChunks) {
    payload.set(c, off);
    off += c.length;
  }
  return makeRiffChunk('LIST', payload);
}

/**
 * Encodes multi-channel Float32Array audio directly (DOM-free) into a PCM or 32-bit float WAV ArrayBuffer.
 * Defaults to the project standard: 24-bit signed integer PCM.
 * Supports TPDF dithering for 16/24-bit quantization and optional BWF/iXML/INFO metadata chunks.
 */
export function encodePcmWav(
  channels: readonly Float32Array[],
  sampleRate: number,
  bitDepthOrOptions: SupportedWavBitDepth | EncodeWavOptions = PROJECT_PCM_BIT_DEPTH
): ArrayBuffer {
  const opts: EncodeWavOptions =
    typeof bitDepthOrOptions === 'number'
      ? { bitDepth: bitDepthOrOptions }
      : bitDepthOrOptions;
  const bitDepth: SupportedWavBitDepth = opts.bitDepth ?? PROJECT_PCM_BIT_DEPTH;
  // Never dither 32-bit float; enable TPDF dither by default when quantizing to integer PCM
  const applyDither = bitDepth !== 32 && (opts.dither ?? true);

  const numChannels = Math.max(1, Math.min(2, channels.length));
  const left = channels[0] ?? new Float32Array(0);
  const right = numChannels > 1 ? (channels[1] ?? left) : left;
  const numSamples = left.length;
  const bytesPerSample = bitDepth === 32 ? 4 : bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numSamples * blockAlign;
  const paddedDataSize = dataSize + (dataSize % 2 === 1 ? 1 : 0);
  const cleanRate = Math.round(sampleRate);

  const extraChunks: Uint8Array[] = [];
  if (opts.metadata) {
    extraChunks.push(buildBextChunk(opts.metadata, cleanRate, bitDepth));
    extraChunks.push(buildIxmlChunk(opts.metadata));
    const listInfo = buildListInfoChunk(opts.metadata);
    if (listInfo) extraChunks.push(listInfo);
  }
  const extraBytes = extraChunks.reduce((acc, c) => acc + c.length, 0);

  // RIFF header (12) + fmt chunk (24) + data header (8) + data + metadata chunks
  const arrayBuffer = new ArrayBuffer(44 + paddedDataSize + extraBytes);
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + paddedDataSize + extraBytes, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 3 = IEEE float, 1 = PCM linear
  view.setUint16(22, numChannels, true);
  view.setUint32(24, cleanRate, true);
  view.setUint32(28, cleanRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  const ditherL = applyDither ? createDitherPrng(0x5f3759df) : null;
  const ditherR = applyDither ? createDitherPrng(0x9e3779b9) : null;

  let offset = 44;
  if (bitDepth === 32) {
    for (let i = 0; i < numSamples; i++) {
      view.setFloat32(offset, left[i], true);
      offset += 4;
      if (numChannels > 1) {
        view.setFloat32(offset, right[i], true);
        offset += 4;
      }
    }
  } else if (bitDepth === 24) {
    const scalePos = 0x7fffff; // +8,388,607
    const scaleNeg = 0x800000; // -8,388,608
    for (let i = 0; i < numSamples; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const dL = ditherL ? ditherL() : 0;
      const li = Math.round((l < 0 ? l * scaleNeg : l * scalePos) + dL);
      const lSigned = Math.max(-0x800000, Math.min(0x7fffff, li));
      view.setUint8(offset, lSigned & 0xff);
      view.setUint8(offset + 1, (lSigned >> 8) & 0xff);
      view.setUint8(offset + 2, (lSigned >> 16) & 0xff);
      offset += 3;

      if (numChannels > 1) {
        const r = Math.max(-1, Math.min(1, right[i]));
        const dR = ditherR ? ditherR() : 0;
        const ri = Math.round((r < 0 ? r * scaleNeg : r * scalePos) + dR);
        const rSigned = Math.max(-0x800000, Math.min(0x7fffff, ri));
        view.setUint8(offset, rSigned & 0xff);
        view.setUint8(offset + 1, (rSigned >> 8) & 0xff);
        view.setUint8(offset + 2, (rSigned >> 16) & 0xff);
        offset += 3;
      }
    }
  } else {
    for (let i = 0; i < numSamples; i++) {
      const lSample = Math.max(-1, Math.min(1, left[i]));
      const dL = ditherL ? ditherL() : 0;
      const li = Math.round((lSample < 0 ? lSample * 0x8000 : lSample * 0x7fff) + dL);
      view.setInt16(offset, Math.max(-0x8000, Math.min(0x7fff, li)), true);
      offset += 2;

      if (numChannels > 1) {
        const rSample = Math.max(-1, Math.min(1, right[i]));
        const dR = ditherR ? ditherR() : 0;
        const ri = Math.round((rSample < 0 ? rSample * 0x8000 : rSample * 0x7fff) + dR);
        view.setInt16(offset, Math.max(-0x8000, Math.min(0x7fff, ri)), true);
        offset += 2;
      }
    }
  }

  let extraOff = 44 + paddedDataSize;
  for (const chunk of extraChunks) {
    bytes.set(chunk, extraOff);
    extraOff += chunk.length;
  }

  return arrayBuffer;
}

/**
 * Encodes an AudioBuffer into a standard 24-bit PCM WAV Blob (or 16-bit / 32-bit float).
 */
export function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  bitDepth: SupportedWavBitDepth = PROJECT_PCM_BIT_DEPTH
): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const channels: Float32Array[] = [buffer.getChannelData(0)];
  if (numChannels > 1) {
    channels.push(buffer.getChannelData(1));
  }
  const arrayBuffer = encodePcmWav(channels, buffer.sampleRate, bitDepth);
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}
