// Bounded LRU for GPU resources, with one background preload and priority for user requests.
export class StepAssetCache {
  constructor(device, { particleCount, capacity, onFatal }) {
    this.device = device;
    this.particleCount = particleCount;
    this.capacity = capacity;
    this.assets = new Map();
    this.jobs = new Map();
    this.queue = [];
    this.active = new Map();
    this.pinned = new Set();
    this.nextId = 0;
    this.closed = false;
    this.onFatal = onFatal;
    this.worker = new Worker(new URL('./particle-worker.js?v=86', import.meta.url), { type: 'module' });
    this.worker.onmessage = event => this.finish(event.data);
    this.worker.onerror = event => this.fail(new Error(event.message || 'The image worker is unavailable'));
    this.worker.onmessageerror = () => this.fail(new Error('The image worker response could not be read'));
  }

  key(step) {
    return `${step.url}|${step.worldH}|${step.offsetY}|${JSON.stringify([step.clearRects, step.fringeRect])}`;
  }

  pin(steps) {
    this.pinned = new Set(steps.map(step => this.key(step)));
    for (const job of this.jobs.values()) {
      if (!this.pinned.has(job.key)) this.cancel(job);
    }
    this.evict();
    this.pump();
  }

  ensure(step, preload = false) {
    if (this.closed) return Promise.reject(new Error('The image cache is closed'));
    const key = this.key(step);
    const asset = this.assets.get(key);
    if (asset) {
      this.assets.delete(key);
      this.assets.set(key, asset);
      return Promise.resolve(asset);
    }
    let job = this.jobs.get(key);
    if (job) {
      if (!preload) job.preload = false;
      this.pump();
      return job.promise;
    }
    job = { id: ++this.nextId, key, step, preload };
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    this.jobs.set(key, job);
    this.queue.push(job);
    this.pump();
    return job.promise;
  }

  preload(steps) {
    const wanted = new Set(steps.map(step => this.key(step)));
    for (const job of this.jobs.values()) {
      if (job.preload && !wanted.has(job.key)) this.cancel(job);
    }
    for (const step of steps) this.ensure(step, true).catch(() => {});
  }

  cancel(job) {
    this.jobs.delete(job.key);
    this.queue = this.queue.filter(queued => queued !== job);
    if (this.active.delete(job.id)) {
      clearTimeout(job.timeout);
      this.worker.postMessage({ id: job.id, cancel: true });
    }
    job.reject(new DOMException('A newer view was requested', 'AbortError'));
  }

  pump() {
    if (this.closed) return;
    this.queue.sort((a, b) => Number(a.preload) - Number(b.preload));
    while (this.active.size < 2 && this.queue.length) {
      const job = this.queue[0];
      if (job.preload && [...this.active.values()].some(active => active.preload)) break;
      this.queue.shift();
      this.active.set(job.id, job);
      job.timeout = setTimeout(() => this.fail(new Error('Image processing timed out')), 20_000);
      this.worker.postMessage({
        id: job.id, count: this.particleCount,
        step: { ...job.step, url: new URL(job.step.url, import.meta.url).href },
      });
    }
  }

  finish(result) {
    const job = this.active.get(result.id);
    if (!job) { result.bitmap?.close(); return; }
    clearTimeout(job.timeout);
    this.active.delete(job.id);
    this.jobs.delete(job.key); // Failures must be retryable.
    try {
      if (result.error) throw new Error(result.error);
      const asset = this.upload(job.step, result);
      this.assets.set(job.key, asset);
      this.evict();
      job.resolve(asset);
    } catch (error) {
      job.reject(error);
    } finally {
      result.bitmap?.close();
      this.pump();
    }
  }

  upload(step, { bitmap, positions, colors, pSize }) {
    const device = this.device;
    const width = bitmap.width;
    const height = bitmap.height;
    if (width > device.limits.maxTextureDimension2D || height > device.limits.maxTextureDimension2D) {
      throw new Error('Image dimensions exceed the device limit');
    }
    let dataBuf;
    let colBuf;
    let tex;
    try {
      dataBuf = device.createBuffer({ size: positions.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      colBuf = device.createBuffer({ size: colors.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(dataBuf, 0, positions);
      device.queue.writeBuffer(colBuf, 0, colors);
      tex = device.createTexture({
        size: [width, height], format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: tex }, [width, height]);
      return {
        url: step.url, offsetY: step.offsetY,
        halfW: width * step.worldH / height * 0.5, halfH: step.worldH * 0.5,
        pSize, dataBuf, colBuf, tex,
        destroy() { dataBuf.destroy(); colBuf.destroy(); tex.destroy(); },
      };
    } catch (error) {
      dataBuf?.destroy();
      colBuf?.destroy();
      tex?.destroy();
      throw error;
    }
  }

  evict() {
    for (const [key, asset] of this.assets) {
      if (this.assets.size <= this.capacity) break;
      if (this.pinned.has(key)) continue;
      this.assets.delete(key);
      asset.destroy();
    }
  }

  fail(error) {
    if (this.closed) return;
    this.dispose(error);
    this.onFatal?.(error);
  }

  dispose(error = new Error('The image cache is closed')) {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    for (const job of this.jobs.values()) {
      clearTimeout(job.timeout);
      job.reject(error);
    }
    this.jobs.clear();
    this.active.clear();
    this.queue = [];
    for (const asset of this.assets.values()) asset.destroy();
    this.assets.clear();
  }
}
