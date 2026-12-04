import { clearBoardBorders } from './board-mask.js?v=76';

// Decode and sample away from the UI thread. Transfers avoid copying multi-MiB arrays.
const requests = new Map();
self.onmessage = async ({ data: { id, step, count, cancel } }) => {
  if (cancel) {
    requests.get(id)?.abort();
    return;
  }
  const controller = new AbortController();
  requests.set(id, controller);
  const timeout = setTimeout(() => controller.abort(), 12_000);
  let bitmap;
  try {
    const response = await fetch(step.url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Image HTTP ${response.status}`);
    bitmap = await createImageBitmap(await response.blob(), {
      colorSpaceConversion: 'none', premultiplyAlpha: 'none',
    });
    controller.signal.throwIfAborted();
    const width = bitmap.width;
    const height = bitmap.height;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
    if (!context) throw new Error('The image could not be sampled');
    context.drawImage(bitmap, 0, 0);
    const hasBoardMask = step.clearRects || step.fringeRect;
    if (hasBoardMask) clearBoardBorders(context, step);
    const pixels = context.getImageData(0, 0, width, height).data;
    const foreground = new Uint32Array(width * height);
    let foregroundCount = 0;
    let yMin = height;
    let yMax = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixel = y * width + x;
        if (pixels[pixel * 4 + 3] > 10) {
          foreground[foregroundCount++] = pixel;
          yMin = Math.min(yMin, y);
          yMax = Math.max(yMax, y);
        }
      }
    }
    if (!foregroundCount) throw new Error('The image has no visible foreground');
    const positions = new Float32Array(count * 4);
    const colors = new Uint32Array(count);
    const unit = step.worldH / height;
    const ySpan = Math.max(1, yMax - yMin);
    let seed = 1234567;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < count; i++) {
      const sample = Math.min(foregroundCount - 1, Math.floor((i + random() * 0.99) * foregroundCount / count));
      const pixel = foreground[sample];
      const y = Math.floor(pixel / width);
      const x = pixel - y * width;
      const offset = pixel * 4;
      positions[i * 4] = (x + 0.5 - width * 0.5) * unit;
      positions[i * 4 + 1] = (height * 0.5 - y - 0.5) * unit;
      positions[i * 4 + 2] = (yMax - y) / ySpan;
      positions[i * 4 + 3] = random();
      colors[i] = pixels[offset] | (pixels[offset + 1] << 8) | (pixels[offset + 2] << 16) | (pixels[offset + 3] << 24);
    }
    const pSize = Math.max(0.0024, Math.min(0.0065, Math.sqrt(foregroundCount * unit * unit / count) * 1.85));
    if (hasBoardMask) {
      const masked = canvas.transferToImageBitmap();
      bitmap.close();
      bitmap = masked;
    }
    self.postMessage({ id, bitmap, positions, colors, pSize }, [bitmap, positions.buffer, colors.buffer]);
    bitmap = null;
  } catch (error) {
    self.postMessage({ id, error: error.message });
  } finally {
    clearTimeout(timeout);
    requests.delete(id);
    bitmap?.close();
  }
};
