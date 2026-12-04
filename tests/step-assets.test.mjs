import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StepAssetCache } from '../step-assets.js';
import { validateCatalog } from '../showroom-gallery.js';
import { readFile } from 'node:fs/promises';

globalThis.GPUBufferUsage = { STORAGE: 1, COPY_DST: 2 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 };
globalThis.Worker = class {
  messages = [];
  postMessage(message) { this.messages.push(message); }
  terminate() {}
};
function createCache() {
  const resources = [];
  const allocate = () => {
    const resource = { destroyed: false, destroy() { this.destroyed = true; } };
    resources.push(resource);
    return resource;
  };
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createBuffer: allocate, createTexture: allocate,
    queue: { writeBuffer() {}, copyExternalImageToTexture() {} },
  };
  return new StepAssetCache(device, { particleCount: 10, capacity: 3 });
}
const step = index => ({ url: `./assets/showroom/${index}.webp`, worldH: 1.46, offsetY: 0 });
function complete(cache, id, error) {
  cache.finish({ id, error, bitmap: { width: 10, height: 10, close() {} },
    positions: new Float32Array(40), colors: new Uint32Array(10), pSize: 0.003 });
}

test('invalid catalog is rejected before a renderer can access missing colors or views', async () => {
  const catalog = JSON.parse(await readFile(new URL('../showroom-catalog.json', import.meta.url)));
  assert.equal(validateCatalog(catalog).length, 8);
  assert.deepEqual(catalog.series.map(({ id }) => catalog.collections.filter(look => look.series === id).length), [4, 4]);
  const invalidSeries = structuredClone(catalog);
  invalidSeries.collections[0].series = 'missing-series';
  assert.throws(() => validateCatalog(invalidSeries), /Invalid collection/);
  catalog.collections[0].tints = ['#123456'];
  assert.throws(() => validateCatalog(catalog), /Invalid look palette/);
});

test('resource failures can be retried; rejected promises are not cached', async () => {
  const cache = createCache();
  try {
    cache.pin([step(0)]);
    const failed = cache.ensure(step(0));
    complete(cache, 1, 'HTTP 503');
    await assert.rejects(failed, /503/);
    const retry = cache.ensure(step(0));
    complete(cache, 2);
    assert.equal((await retry).url, step(0).url);
  } finally { cache.dispose(); }
});

test('LRU evicts GPU allocations without destroying pinned transition assets', async () => {
  const cache = createCache();
  try {
    const assets = [];
    cache.pin([step(0), step(1)]);
    for (let i = 0; i < 4; i++) {
      const promise = cache.ensure(step(i));
      complete(cache, i + 1);
      assets.push(await promise);
    }
    assert.equal(cache.assets.size, 3);
    assert.equal(assets[0].tex.destroyed, false);
    assert.equal(assets[1].tex.destroyed, false);
    assert.equal(assets[2].tex.destroyed, true);
    assert.equal(assets[2].dataBuf.destroyed, true);
    assert.equal(assets[2].colBuf.destroyed, true);
  } finally { cache.dispose(); }
});

test('new selection cancels obsolete work and frees the worker slot immediately', async () => {
  const cache = createCache();
  try {
    cache.pin([step(0)]);
    const old = cache.ensure(step(0));
    cache.pin([step(1)]);
    await assert.rejects(old, { name: 'AbortError' });
    const latest = cache.ensure(step(1));
    assert.equal(cache.active.size, 1);
    assert.ok(cache.worker.messages.some(message => message.cancel && message.id === 1));
    complete(cache, 2);
    assert.equal((await latest).url, step(1).url);
  } finally { cache.dispose(); }
});
