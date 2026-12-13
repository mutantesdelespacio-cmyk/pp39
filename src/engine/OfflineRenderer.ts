import { Tascam244DspKernel } from '../dsp/tape/TapeCoreKernel';

export interface OfflineRenderRequest {
  kernel: Tascam244DspKernel;
  totalSamples: number;
  blockSize?: number; // Tested with 64, 128, 256, 512, 1024, etc.
  inputs?: readonly Float32Array[];
  useLineOut?: boolean;
}

export interface OfflineRenderResult {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

/**
 * Deterministic block-based offline renderer using the exact same DSP kernel
 * as real-time AudioWorklet execution. Supports arbitrary block sizes.
 */
export function renderKernelOffline(req: OfflineRenderRequest): OfflineRenderResult {
  const { kernel, totalSamples } = req;
  const blockSize = Math.max(16, req.blockSize ?? 128);
  const channelCount = Math.max(2, kernel.channelCount);

  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const inScratch: Float32Array[] = [];
  for (let ch = 0; ch < channelCount; ch++) {
    inScratch.push(new Float32Array(blockSize));
  }
  const outScratch: [Float32Array, Float32Array] = [
    new Float32Array(blockSize),
    new Float32Array(blockSize),
  ];
  const lineOutScratch: [Float32Array, Float32Array] | undefined = req.useLineOut
    ? [new Float32Array(blockSize), new Float32Array(blockSize)]
    : undefined;

  let cursor = 0;
  while (cursor < totalSamples) {
    const chunk = Math.min(blockSize, totalSamples - cursor);

    for (let ch = 0; ch < channelCount; ch++) {
      const src = req.inputs?.[ch];
      if (src) {
        for (let i = 0; i < chunk; i++) {
          inScratch[ch][i] = cursor + i < src.length ? src[cursor + i] : 0;
        }
      } else {
        inScratch[ch].fill(0, 0, chunk);
      }
    }

    kernel.processBlock({
      inputs: inScratch,
      outputs: outScratch,
      lineOut: lineOutScratch,
      blockSize: chunk,
    });

    const srcOutL = lineOutScratch ? lineOutScratch[0] : outScratch[0];
    const srcOutR = lineOutScratch ? lineOutScratch[1] : outScratch[1];
    left.set(srcOutL.subarray(0, chunk), cursor);
    right.set(srcOutR.subarray(0, chunk), cursor);
    cursor += chunk;
  }

  return {
    left,
    right,
    sampleRate: kernel.sampleRate,
  };
}
