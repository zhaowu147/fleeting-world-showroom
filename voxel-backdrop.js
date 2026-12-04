// Native WebGPU backdrop and morph renderer. Navigation and asset preparation live separately.
import { loadCatalog, createGallery, startFallbackGallery, VIEW_LOAD_ERROR } from './showroom-gallery.js?v=107';
import { StepAssetCache } from './step-assets.js?v=86';
import { createCoutureLoupe } from './couture-loupe.js?v=2';
import { exportLookbookPostcard } from './showroom-extras.js?v=2';

const SERIES_PALETTES = {
  'four-seasons': [
    'E8E0D5', 'AFB39C', 'B6BDC3', 'E0CDA3', // Spring Wind (c0..c3)
    'E2D8CF', 'C7BEAD', 'A4A391', 'B0B3B2', '8C7758', // Fading Meadow (c4..c8)
    'DDD8D4', 'BAB9BE', '8F9A9C', '757A76', '4B5652', // Silent Pines (c9..c13)
    'E3DCC9', '9DAA8C', 'A8B2B1', 'CEBE8A', // Mist After Rain (c14..c17)
  ],
  'breath-of-nature': [
    'FAEFEC', 'D5BAC3', 'BB9AA6', 'E6D2D5', // Petal Breath · Dusty Pink (c0..c3)
    'F4EEF7', 'E4D9EF', 'CDBBDD', 'B39EC9', '8E79A2', // Violet Haze · Pale Lavender (c4..c8)
    'EEF2F2', 'DCE7E9', 'C4D6DE', 'A8BFCB', '7A96A6', // Floating Light · Mist Blue (c9..c13)
    'F1F1E8', 'C9D0BD', 'DFE3D4', 'AEB89F', // Sage Haven · Soft Sage (c14..c17)
  ],
};

function paletteToRgb(hexList) {
  return hexList.map(hex => {
    const color = Number.parseInt(hex, 16);
    return [(color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255];
  });
}

const SERIES_PALETTE_RGB = Object.fromEntries(
  Object.entries(SERIES_PALETTES).map(([id, list]) => [id, paletteToRgb(list)]),
);

const mobileQuality = matchMedia('(pointer: coarse)').matches;
const QUALITY = mobileQuality
  ? { particleCount: 130_000, maxTiles: 110_000, pixels: 1_800_000, dpr: 1.5, capacity: 3 }
  : { particleCount: 260_000, maxTiles: 190_000, pixels: 3_200_000, dpr: 2, capacity: 4 };
const PARTICLE_COUNT = QUALITY.particleCount;

function hexToRgb(hex) {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const canvas = document.querySelector('#voxelBackdrop');
const backdrop = canvas.parentElement;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const maxTiles = QUALITY.maxTiles;

function wallCubeVertices() {
  const faces = [
    [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
    [[0, -1, 0], [0, 0, 1], [-1, 0, 0]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  ];
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  return new Float32Array(faces.flatMap(([normal, u, v]) =>
    corners.flatMap(([x, y]) => [
      ...normal.map((n, axis) => 0.5 * (n + x * u[axis] + y * v[axis])),
      ...normal,
    ]),
  ));
}

function mat4Perspective(fovYRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovYRad * 0.5);
  const nf = 1.0 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * nf, -1,
    0, 0, near * far * nf, 0,
  ]);
}

function mat4LookAt(eye, target, up) {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

async function startBackdrop(gallery) {
  const STORY = gallery.story;
  let device;
  let context;
  let assetCache;
  let observer;
  let loupe;
  let frame = null;
  let stopped = false;
  const events = new AbortController();

  function stop(error) {
    if (stopped) return;
    stopped = true;
    if (frame !== null) cancelAnimationFrame(frame);
    events.abort();
    loupe?.destroy();
    observer?.disconnect();
    assetCache?.dispose();
    context?.unconfigure();
    device?.destroy();
    canvas.hidden = true;
    backdrop.classList.remove('has-voxels');
    if (error) console.warn('3D background unavailable:', error.message);
    startFallbackGallery(gallery);
  }

  try {
    gallery.loading({ showMessage: true });
    if (!navigator.gpu) { stop(); return; }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) { stop(); return; }

    const [wallRes, morphRes] = await Promise.all([
      fetch(new URL('./voxel-backdrop.wgsl?v=34', import.meta.url), { signal: AbortSignal.timeout(12_000) }),
      fetch(new URL('./morph-stage.wgsl?v=11', import.meta.url), { signal: AbortSignal.timeout(12_000) }),
    ]);
    if (!wallRes.ok) throw new Error(`Backdrop shader HTTP ${wallRes.status}`);
    if (!morphRes.ok) throw new Error(`Morph shader HTTP ${morphRes.status}`);

    device = await adapter.requestDevice({
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 256 << 20),
        maxBufferSize: Math.min(adapter.limits.maxBufferSize, 256 << 20),
      },
    });

    device.addEventListener('uncapturederror', event => stop(event.error), { signal: events.signal });
    device.lost.then(info => stop(new Error(info.message || 'GPU device lost')));

    const [wallCode, morphCode] = await Promise.all([wallRes.text(), morphRes.text()]);
    const wallShader = device.createShaderModule({ code: wallCode });
    const morphShader = device.createShaderModule({ code: morphCode });
    const format = navigator.gpu.getPreferredCanvasFormat();

    const wallVerts = wallCubeVertices();
    const wallVertexLayout = [{
      arrayStride: 24,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
      ],
    }];

    const premulBlend = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };

    const [simulation, cubes, morphCompute, particleRender, photoRender] = await Promise.all([
      device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: wallShader, entryPoint: 'animateVoxels' },
      }),
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: wallShader, entryPoint: 'cubeVertex', buffers: wallVertexLayout },
        fragment: { module: wallShader, entryPoint: 'cubeFragment', targets: [{ format }] },
        primitive: { cullMode: 'none' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module: morphShader, entryPoint: 'updateMorph' },
      }),
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: morphShader, entryPoint: 'particleVertex' },
        fragment: { module: morphShader, entryPoint: 'particleFragment', targets: [{ format, blend: premulBlend }] },
        primitive: { cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: morphShader, entryPoint: 'photoVertex' },
        fragment: { module: morphShader, entryPoint: 'photoFragment', targets: [{ format, blend: premulBlend }] },
        primitive: { cullMode: 'none' },
      }),
    ]);

    if (stopped) return;
    context = canvas.getContext('webgpu');
    if (!context) throw new Error('WebGPU canvas unavailable');
    context.configure({ device, format, alphaMode: 'premultiplied' });

    const texSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });

    const controls = new Float32Array(100);
    const gridControls = new Uint32Array(controls.buffer, 16, 4);
    const pointerControls = controls.subarray(8, 12);
    const moodControls = controls.subarray(84, 88);
    const ripplesControls = controls.subarray(88, 96);
    const healPulseControls = controls.subarray(96, 100);
    ripplesControls.set([0.5, 0.5, -1, 0, 0.5, 0.5, -1, 0]);
    healPulseControls.set([0.5, 0.5, -1, 0]);
    const initialField = SERIES_PALETTE_RGB[STORY[0].col.series] ?? SERIES_PALETTE_RGB['four-seasons'];
    const fieldColors = initialField.map(rgb => [...rgb]);
    fieldColors.forEach((rgb, index) => {
      controls.set(rgb, 12 + index * 4);
    });

    const controlBuffer = device.createBuffer({
      size: controls.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const wallVertexBuffer = device.createBuffer({
      size: wallVerts.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(wallVertexBuffer, 0, wallVerts);

    // MorphUniforms: 16 + 4*11 = 60 floats = 240 bytes
    const morphUniforms = new Float32Array(60);
    const morphUniformBuffer = device.createBuffer({
      size: morphUniforms.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const outPosBuf = device.createBuffer({
      size: PARTICLE_COUNT * 16,
      usage: GPUBufferUsage.STORAGE,
    });
    const outColBuf = device.createBuffer({
      size: PARTICLE_COUNT * 16,
      usage: GPUBufferUsage.STORAGE,
    });

    const particleRenderBG = device.createBindGroup({
      layout: particleRender.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: morphUniformBuffer } },
        { binding: 7, resource: { buffer: outPosBuf } },
        { binding: 8, resource: { buffer: outColBuf } },
      ],
    });

    assetCache = new StepAssetCache(device, { ...QUALITY, onFatal: stop });

    function buildPairBindings(fromAsset, toAsset) {
      return {
        fromAsset,
        toAsset,
        computeBG: device.createBindGroup({
          layout: morphCompute.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: morphUniformBuffer } },
            { binding: 1, resource: { buffer: fromAsset.dataBuf } },
            { binding: 2, resource: { buffer: fromAsset.colBuf } },
            { binding: 3, resource: { buffer: toAsset.dataBuf } },
            { binding: 4, resource: { buffer: toAsset.colBuf } },
            { binding: 5, resource: { buffer: outPosBuf } },
            { binding: 6, resource: { buffer: outColBuf } },
          ],
        }),
        photoBG: device.createBindGroup({
          layout: photoRender.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: morphUniformBuffer } },
            { binding: 9, resource: fromAsset.tex.createView() },
            { binding: 10, resource: toAsset.tex.createView() },
            { binding: 11, resource: texSampler },
          ],
        }),
      };
    }

    let curStoryIdx = 0;
    let fromStoryIdx = 0;
    let navigationId = 0;
    let queuedRequest = null;
    assetCache.pin([STORY[0]]);
    const firstAsset = await assetCache.ensure(STORY[0]);
    if (stopped) return;
    let pair = buildPairBindings(firstAsset, firstAsset);
    const state = {
      phase: reducedMotion.matches ? 'idle' : 'intro',
      prog: reducedMotion.matches ? 1 : 0,
      mode: 0,
      spawn: 0,
      fromPhotoAlpha: 0,
      toPhotoAlpha: reducedMotion.matches ? 1 : 0,
      tau: 0,
    };

    const warmedUrls = new Set();
    let warmActive = false;

    function warmSeriesHttpCache() {
      if (warmActive || stopped || document.hidden) return;
      const activeSeries = STORY[curStoryIdx]?.col.series;
      const queue = [
        ...STORY.filter(s => s.col.series === activeSeries),
        ...STORY.filter(s => s.col.series !== activeSeries),
      ].map(s => new URL(s.url, import.meta.url).href).filter(u => !warmedUrls.has(u));
      if (!queue.length) return;
      warmActive = true;
      const runNext = () => {
        if (stopped || document.hidden || !queue.length) { warmActive = false; return; }
        const url = queue.shift();
        if (warmedUrls.has(url)) { runNext(); return; }
        warmedUrls.add(url);
        fetch(url, { priority: 'low', signal: events.signal })
          .then(res => res.ok ? res.arrayBuffer() : null)
          .catch(() => { warmedUrls.delete(url); })
          .finally(() => {
            if (stopped || !queue.length) { warmActive = false; return; }
            const next = () => runNext();
            if ('requestIdleCallback' in window) requestIdleCallback(next, { timeout: 1200 });
            else setTimeout(next, 120);
          });
      };
      if ('requestIdleCallback' in window) requestIdleCallback(runNext, { timeout: 1000 });
      else setTimeout(runNext, 250);
    }

    function preloadNearby() {
      const next = STORY[(curStoryIdx + 1) % STORY.length];
      const previous = STORY[(curStoryIdx + STORY.length - 1) % STORY.length];
      assetCache.preload([next, previous]);
      if (state.phase === 'idle') warmSeriesHttpCache();
    }

    function pinActive() {
      assetCache.pin([STORY[fromStoryIdx], STORY[curStoryIdx], STORY[gallery.requestedIndex]]);
    }

    function finishTransition() {
      state.phase = 'idle';
      state.prog = 1;
      state.mode = 0;
      state.spawn = 0;
      state.fromPhotoAlpha = 0;
      state.toPhotoAlpha = 1;
      fromStoryIdx = curStoryIdx;
      pair = buildPairBindings(pair.toAsset, pair.toAsset);
      pinActive();
      gallery.show();
      if (queuedRequest) {
        const request = queuedRequest;
        queuedRequest = null;
        goToStory(request.index, request.direction, request.revision);
      } else {
        preloadNearby();
      }
    }

    async function goToStory(index, direction = null, revision = ++navigationId) {
      if (stopped || revision !== navigationId) return;
      loupe?.close();
      gallery.show();
      // An interaction skips the opening completely, including its hidden navigation.
      if (state.phase === 'intro') finishTransition();
      if (state.phase === 'morphing' && !reducedMotion.matches) {
        queuedRequest = { index, direction, revision };
        return;
      }
      queuedRequest = null;
      if (index === curStoryIdx) {
        gallery.clearStatus();
        return;
      }
      const forward = direction !== null ? direction > 0
        : (index > curStoryIdx && !(curStoryIdx === 0 && index === STORY.length - 1))
          || (curStoryIdx === STORY.length - 1 && index === 0);
      pinActive();
      gallery.loading();
      try {
        const nextAsset = await assetCache.ensure(STORY[index]);
        if (stopped || revision !== navigationId) return;
        const crossCollection = STORY[curStoryIdx].cIdx !== STORY[index].cIdx;
        fromStoryIdx = curStoryIdx;
        curStoryIdx = index;
        pair = buildPairBindings(pair.toAsset, nextAsset);
        state.phase = 'morphing';
        state.prog = 0;
        state.mode = crossCollection ? 3 : (forward ? 1 : 2);
        state.spawn = 1;
        state.fromPhotoAlpha = 1;
        state.toPhotoAlpha = 1;
        gallery.commit(index);
        gallery.clearStatus();
        pinActive();
        if (reducedMotion.matches) finishTransition();
        schedule();
      } catch (error) {
        if (stopped || revision !== navigationId) return;
        console.warn('Look failed to load:', error);
        gallery.error(VIEW_LOAD_ERROR, () => goToStory(index, direction));
      }
    }

    const simulationLayout = simulation.getBindGroupLayout(0);
    const renderLayout = cubes.getBindGroupLayout(0);
    let mesh;

    function evalMinimalistTakeoff(uvX, uvY, aspect, cellHash) {
      if (uvY < 0.15 || uvY > 0.97 || uvX < 0.02 || uvX > 0.98) return null;
      const titleDist = Math.hypot((uvX - 0.5) * 2.4, (uvY - 0.92) * 6.2);
      if (titleDist < 0.95) return null;
      const stageDist = Math.hypot((uvX - 0.5) * aspect * 1.45, (uvY - 0.48) * 1.05);
      if (stageDist < 0.34 + cellHash * 0.08) return null;
      if (cellHash > 0.07) return null;
      return Math.max(0, Math.min(1, (uvY - 0.15) / 0.80 + (cellHash / 0.07 - 0.5) * 0.08));
    }

    function resizeGrid(columns, rows, viewColumns, viewRows) {
      if (mesh?.columns === columns && mesh.rows === rows) return;
      mesh?.buffer.destroy();
      mesh?.takeoffBuffer.destroy();
      const count = columns * rows;
      const buffer = device.createBuffer({ size: count * 32, usage: GPUBufferUsage.STORAGE });
      const aspect = viewColumns / Math.max(1, viewRows);
      const takeoffData = new Float32Array(count);

      const cells = [];
      for (let r = 1; r < rows - 1; r++) {
        const uvY = (r + 0.5 - rows * 0.5) / viewRows + 0.5;
        for (let c = 1; c < columns - 1; c++) {
          const uvX = (c + 0.5 - columns * 0.5) / viewColumns + 0.5;
          const h = Math.sin(c * 12.9898 + r * 78.233) * 43758.5453;
          const cellHash = h - Math.floor(h);
          const ord = evalMinimalistTakeoff(uvX, uvY, aspect, cellHash);
          if (ord !== null) cells.push({ idx: r * columns + c, ord });
        }
      }
      cells.sort((a, b) => a.ord - b.ord);
      for (let k = 0; k < cells.length; k++) {
        takeoffData[cells[k].idx] = 2.4 + (k / Math.max(1, cells.length - 1)) * 5.2;
      }

      const takeoffBuffer = device.createBuffer({
        size: takeoffData.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(takeoffBuffer, 0, takeoffData);

      mesh = {
        columns, rows, count, buffer, takeoffBuffer,
        simulationBindings: device.createBindGroup({
          layout: simulationLayout,
          entries: [
            { binding: 0, resource: { buffer: controlBuffer } },
            { binding: 1, resource: { buffer } },
            { binding: 3, resource: { buffer: takeoffBuffer } },
          ],
        }),
        renderBindings: device.createBindGroup({
          layout: renderLayout,
          entries: [
            { binding: 0, resource: { buffer: controlBuffer } },
            { binding: 2, resource: { buffer } },
          ],
        }),
      };
    }

    const interactiveEl = target => target instanceof Element &&
      !!target.closest('button, a, input, textarea, select, [contenteditable], [role="dialog"]');
    const pointer = { x: 0.5, y: 0.2, targetX: 0.5, targetY: 0.2, energy: 0, targetEnergy: 0 };
    const moodRgb = hexToRgb(STORY[0].col.tints[1]);
    let moodStrength = 0.34;
    let swatchMoodRgb = null;
    let camDistCur = 2.74;
    let tiltScaleCur = 1;

    // Wall click ripples (2 overlapping slots) + quick socket refill pulse during opening
    const ripples = [
      { x: 0.5, y: 0.5, birth: -10, strength: 0 },
      { x: 0.5, y: 0.5, birth: -10, strength: 0 },
    ];
    const healPulse = { x: 0.5, y: 0.5, trigger: -1, active: 0 };
    let nextRippleSlot = 0;
    let latestRippleSlot = 0;
    let clickTrack = null;

    // Idle Silk Breeze particle brush on settled garment
    const brush = { x: 0, y: 0, targetX: 0, targetY: 0, vx: 0, vy: 0, energy: 0, targetEnergy: 0, hasPrev: false };
    let lastStageRect = null;
    let pendingSnapshot = null;

    function projectToCss(m, wx, wy, clientW, clientH) {
      const cx = m[0] * wx + m[4] * wy + m[12];
      const cy = m[1] * wx + m[5] * wy + m[13];
      const cw = m[3] * wx + m[7] * wy + m[15];
      return [((cx / cw) * 0.5 + 0.5) * clientW, (0.5 - (cy / cw) * 0.5) * clientH];
    }

    gallery.setMoodListener(hex => {
      swatchMoodRgb = hex ? hexToRgb(hex) : null;
      schedule();
    });

    gallery.setPreloadListener(idx => {
      if (stopped || !STORY[idx]) return;
      assetCache.preload([STORY[idx]]);
    });

    gallery.setSnapshotHandler((step, stepLabel) => new Promise((resolve, reject) => {
      pendingSnapshot = { step, stepLabel, resolve, reject };
      schedule();
    }));

    loupe = createCoutureLoupe(
      gallery,
      () => (state.phase === 'idle' && lastStageRect ? { ...lastStageRect, step: STORY[curStoryIdx] } : null),
      {
        onActiveChange(active) {
          if (active) {
            brush.energy = 0;
            brush.targetEnergy = 0;
            clickTrack = null;
          }
          schedule();
        },
      },
    );

    function onPointerDown(e) {
      if (reducedMotion.matches || !e.isPrimary) return;
      if (e.pointerType !== 'touch' && e.button !== 0) return;
      if (interactiveEl(e.target)) return;
      clickTrack = { id: e.pointerId, x: e.clientX, y: e.clientY, time: performance.now(), touch: e.pointerType === 'touch' };
    }

    function onPointerUp(e) {
      if (!clickTrack || e.pointerId !== clickTrack.id) return;
      const track = clickTrack;
      clickTrack = null;
      if (loupe?.isActive()) return;
      const dtMs = performance.now() - track.time;
      const dist = Math.hypot(e.clientX - track.x, e.clientY - track.y);
      const maxTime = track.touch ? 260 : 220;
      const maxDist = track.touch ? 14 : 10;
      if (dtMs < maxTime && dist < maxDist) {
        const w = window.innerWidth || 1;
        const h = window.innerHeight || 1;
        const uvX = Math.min(1, Math.max(0, e.clientX / w));
        const uvY = Math.min(1, Math.max(0, 1 - e.clientY / h));
        const slot = ripples[nextRippleSlot];
        slot.x = uvX;
        slot.y = uvY;
        slot.birth = elapsed;
        slot.strength = 1;
        latestRippleSlot = nextRippleSlot;
        nextRippleSlot = (nextRippleSlot + 1) % ripples.length;
        // Clicking while opening sockets are still vacant quickly heals them outward behind the ripple
        if (elapsed > 2.2 && elapsed < 16.0 && !healPulse.active) {
          healPulse.x = uvX;
          healPulse.y = uvY;
          healPulse.trigger = elapsed;
          healPulse.active = 1;
        }
        schedule();
      }
    }

    function onPointerMove(e) {
      if (reducedMotion.matches || e.pointerType === 'touch') return;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      pointer.targetX = Math.min(1, Math.max(0, e.clientX / w));
      pointer.targetY = Math.min(1, Math.max(0, 1 - e.clientY / h));
      pointer.targetEnergy = 1;

      if (state.phase === 'idle' && lastStageRect && !loupe?.isActive() && !interactiveEl(e.target)) {
        const r = lastStageRect;
        const ta = pair.toAsset;
        const u = (e.clientX - r.left) / Math.max(1, r.width);
        const v = (e.clientY - r.top) / Math.max(1, r.height);
        if (u >= -0.05 && u <= 1.05 && v >= -0.05 && v <= 1.05) {
          const wx = (u * 2 - 1) * ta.halfW;
          const wy = (1 - v * 2) * ta.halfH + ta.offsetY;
          if (brush.hasPrev) {
            const dx = wx - brush.targetX;
            const dy = wy - brush.targetY;
            const speed = Math.hypot(dx, dy);
            brush.vx = Math.max(-1.6, Math.min(1.6, brush.vx * 0.55 + dx * 18));
            brush.vy = Math.max(-1.6, Math.min(1.6, brush.vy * 0.55 + dy * 18));
            if (speed > 0.0012) {
              brush.targetEnergy = Math.min(1, Math.max(brush.targetEnergy, 0.42 + speed * 14));
            }
          } else {
            brush.x = wx;
            brush.y = wy;
            brush.hasPrev = true;
          }
          brush.targetX = wx;
          brush.targetY = wy;
        } else {
          brush.hasPrev = false;
        }
      } else {
        brush.hasPrev = false;
      }
      schedule();
    }
    function onPointerLeave() {
      pointer.targetEnergy = 0;
      brush.targetEnergy = 0;
      brush.hasPrev = false;
      clickTrack = null;
    }
    let depthTexture;
    const openingTime = performance.now();
    let clock = openingTime;
    let elapsed = 0;

    function onMotionChange(event) {
      if (event.matches) finishTransition();
      schedule();
    }

    function isVisible() {
      return !document.hidden && !document.body.classList.contains('is-home');
    }
    function schedule() {
      if (frame === null && !stopped && isVisible()) frame = requestAnimationFrame(draw);
    }

    function draw(now) {
      try { drawFrame(now); } catch (error) { stop(error); }
    }

    function drawFrame(now) {
      frame = null;
      if (stopped || !isVisible()) return;
      const dt = elapsed === 0
        ? Math.min(0.75, (now - openingTime) / 1000)
        : Math.min(0.05, Math.max(0, now - clock) / 1000);
      elapsed += dt;
      clock = now;

      const motion = Number(!reducedMotion.matches);
      if (!motion && state.phase !== 'idle') finishTransition();
      const follow = 1 - Math.exp(-dt * 6.5);
      pointer.x += (pointer.targetX - pointer.x) * follow;
      pointer.y += (pointer.targetY - pointer.y) * follow;
      pointer.energy += (pointer.targetEnergy - pointer.energy) * (1 - Math.exp(-dt * 3.2));
      pointer.targetEnergy *= Math.exp(-dt * 1.4);

      state.tau += dt * 1.6 * motion;
      if (state.phase === 'intro') {
        const tIntro = Math.max(0, elapsed - 2.2);
        state.spawn = Math.min(1, tIntro / 1.0);
        state.prog = Math.min(1, Math.max(0, tIntro - 0.4) / 4.4);
        state.fromPhotoAlpha = 0.0;
        if (state.prog >= 0.93) {
          state.toPhotoAlpha = Math.min(1, state.toPhotoAlpha + dt * 2.0);
          if (state.prog >= 1 && state.toPhotoAlpha >= 1) {
            finishTransition();
          }
        }
      } else if (state.phase === 'morphing') {
        // Snappier silky wave on narrow/mobile screens; unhurried couture pace on desktop
        const compact = canvas.clientWidth <= 820;
        const dur = state.mode === 3 ? (compact ? 1.65 : 2.05) : (compact ? 1.40 : 1.75);
        state.prog = Math.min(1, state.prog + dt / dur);
        if (state.prog >= 1.0) {
          finishTransition();
        }
      }

      const { clientWidth, clientHeight } = canvas;
      if (clientWidth === 0 || clientHeight === 0) return;
      const ratio = Math.min(devicePixelRatio, QUALITY.dpr, Math.sqrt(QUALITY.pixels / (clientWidth * clientHeight)));
      const width = Math.max(1, Math.round(clientWidth * ratio));
      const height = Math.max(1, Math.round(clientHeight * ratio));
      if (!depthTexture || width !== canvas.width || height !== canvas.height) {
        canvas.width = width;
        canvas.height = height;
        depthTexture?.destroy();
        depthTexture = device.createTexture({
          size: [width, height],
          format: 'depth24plus',
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
      }

      const targetCssTile = Math.max(2.3, Math.sqrt(clientWidth * clientHeight / maxTiles));
      const pixelTile = Math.max(4, Math.round(targetCssTile * ratio));
      const viewColumns = width / pixelTile;
      const viewRows = height / pixelTile;
      resizeGrid(Math.ceil(viewColumns) + 2, Math.ceil(viewRows) + 2, viewColumns, viewRows);

      const col = STORY[curStoryIdx].col;
      const targetField = SERIES_PALETTE_RGB[col.series] ?? SERIES_PALETTE_RGB['four-seasons'];
      const fieldFollow = motion ? 1 - Math.exp(-dt * 2.0) : 1;
      for (let i = 0; i < fieldColors.length; i++) {
        const cur = fieldColors[i];
        const dst = targetField[i];
        cur[0] += (dst[0] - cur[0]) * fieldFollow;
        cur[1] += (dst[1] - cur[1]) * fieldFollow;
        cur[2] += (dst[2] - cur[2]) * fieldFollow;
        controls.set(cur, 12 + i * 4);
      }
      const t0 = hexToRgb(col.tints[0]);
      const t1 = hexToRgb(col.tints[1]);
      const t2 = hexToRgb(col.tints[2]);
      const targetMood = swatchMoodRgb || t1;
      const targetMoodStrength = swatchMoodRgb ? 0.62 : 0.34;
      const moodFollow = motion ? 1 - Math.exp(-dt * (swatchMoodRgb ? 4.2 : 2.2)) : 1;
      moodRgb[0] += (targetMood[0] - moodRgb[0]) * moodFollow;
      moodRgb[1] += (targetMood[1] - moodRgb[1]) * moodFollow;
      moodRgb[2] += (targetMood[2] - moodRgb[2]) * moodFollow;
      moodStrength += (targetMoodStrength - moodStrength) * moodFollow;

      const aspect = clientWidth / clientHeight;
      controls.set([viewColumns, viewRows, elapsed, motion]);
      gridControls.set([mesh.columns, mesh.rows, 0, 0]);
      pointerControls.set([pointer.x, pointer.y, pointer.energy, aspect]);
      moodControls.set([moodRgb[0], moodRgb[1], moodRgb[2], moodStrength]);
      for (let ri = 0; ri < ripples.length; ri++) {
        const rp = ripples[ri];
        const age = elapsed - rp.birth;
        if (rp.strength > 0 && age >= 0 && age < 2.35) {
          ripplesControls.set([rp.x, rp.y, age, rp.strength], ri * 4);
        } else {
          rp.strength = 0;
          ripplesControls.set([0.5, 0.5, -1, 0], ri * 4);
        }
      }
      healPulseControls.set([healPulse.x, healPulse.y, healPulse.trigger, healPulse.active]);
      device.queue.writeBuffer(controlBuffer, 0, controls);

      const fa = pair.fromAsset;
      const ta = pair.toAsset;
      // Interpolate camera framing continuously across the morph so the incoming look lands at full scale with zero post-morph zoom-in
      const morphEase = state.phase === 'morphing'
        ? state.prog * state.prog * (3 - 2 * state.prog)
        : 1;
      const activeHalfW = fa.halfW + (ta.halfW - fa.halfW) * morphEase;
      const fovRad = (34 * Math.PI) / 180;
      const neededDistW = (activeHalfW * 1.18) / (Math.tan(fovRad * 0.5) * Math.max(0.35, aspect));
      const targetCamDist = aspect < 0.85
        ? Math.max(3.35, Math.min(7.2, neededDistW))
        : Math.max(2.74, Math.min(3.4, neededDistW));
      camDistCur = motion ? camDistCur + (targetCamDist - camDistCur) * (1 - Math.exp(-dt * 8.5)) : targetCamDist;

      const isBoard = STORY[curStoryIdx].id === 'board';
      const targetTilt = isBoard ? 0 : 1;
      tiltScaleCur = motion ? tiltScaleCur + (targetTilt - tiltScaleCur) * (1 - Math.exp(-dt * 6.0)) : targetTilt;
      if (Math.abs(tiltScaleCur - targetTilt) < 0.001) tiltScaleCur = targetTilt;

      const hoverYaw = (pointer.x - 0.5) * 0.085 * motion * tiltScaleCur;
      const hoverPitch = (pointer.y - 0.5) * 0.036 * motion * tiltScaleCur;
      const eye = [
        Math.sin(hoverYaw) * Math.cos(hoverPitch) * camDistCur,
        Math.sin(hoverPitch) * camDistCur,
        Math.cos(hoverYaw) * Math.cos(hoverPitch) * camDistCur,
      ];
      const lookY = aspect < 0.85 ? -0.065 : -0.025;
      const proj = mat4Perspective(fovRad, aspect, 0.05, 20.0);
      const view = mat4LookAt(eye, [0, lookY, 0], [0, 1, 0]);
      const viewProj = mat4Multiply(proj, view);

      const camRight = [view[0], view[4], view[8], 0];
      const camUp = [view[1], view[5], view[9], 0];

      // Only living figures gently breathe; craft boards stay rock-solid so straight card edges never shimmer
      const breathY = motion ? Math.sin(elapsed * 1.05) * 0.0035 * state.toPhotoAlpha * tiltScaleCur : 0;

      // Project settled garment/board quad to CSS pixels for Couture Loupe & Silk Breeze hit testing
      const [leftPx, topPx] = projectToCss(viewProj, -ta.halfW, ta.halfH + ta.offsetY + breathY, clientWidth, clientHeight);
      const [rightPx, bottomPx] = projectToCss(viewProj, ta.halfW, -ta.halfH + ta.offsetY + breathY, clientWidth, clientHeight);
      lastStageRect = {
        left: Math.min(leftPx, rightPx),
        top: Math.min(topPx, bottomPx),
        width: Math.abs(rightPx - leftPx),
        height: Math.abs(bottomPx - topPx),
      };

      // Update idle Silk Breeze particle brush decay
      const brushAllowed = motion && state.phase === 'idle' && !loupe?.isActive();
      if (!brushAllowed) {
        brush.energy = 0;
        brush.targetEnergy = 0;
      } else {
        const bFollow = 1 - Math.exp(-dt * 14);
        brush.x += (brush.targetX - brush.x) * bFollow;
        brush.y += (brush.targetY - brush.y) * bFollow;
        brush.energy += (brush.targetEnergy - brush.energy) * (1 - Math.exp(-dt * 12));
        brush.targetEnergy *= Math.exp(-dt * 4.8);
        brush.vx *= Math.exp(-dt * 7.5);
        brush.vy *= Math.exp(-dt * 7.5);
        if (brush.energy < 0.004 && brush.targetEnergy < 0.004) brush.energy = 0;
      }

      // Project latest active wall ripple into z=0 garment world space so the shockwave vibrates figure particles in sync
      let rippleWorldX = 0;
      let rippleWorldY = 0;
      let rippleWorldRadius = 0;
      let rippleGarmentEnergy = 0;
      const activeRp = ripples[latestRippleSlot];
      if (brushAllowed && activeRp && activeRp.strength > 0) {
        const rpAge = elapsed - activeRp.birth;
        if (rpAge >= 0 && rpAge < 2.2) {
          const halfVisH = Math.tan(fovRad * 0.5) * camDistCur;
          const halfVisW = halfVisH * aspect;
          rippleWorldX = (activeRp.x * 2 - 1) * halfVisW;
          rippleWorldY = (activeRp.y * 2 - 1) * halfVisH + lookY;
          rippleWorldRadius = rpAge * 0.58 * (2 * halfVisH);
          const fadeIn = Math.min(1, rpAge / 0.07);
          const fadeOut = Math.max(0, 1 - Math.max(0, rpAge - 0.25) / 1.75);
          rippleGarmentEnergy = fadeIn * fadeOut * fadeOut * 0.58;
        }
      }

      const brushActive = brushAllowed && (brush.energy > 0.005 || rippleGarmentEnergy > 0.005);
      const effectiveMode = brushActive ? 4 : state.mode;
      const brushRadius = Math.min(0.24, Math.max(0.16, Math.min(ta.halfW, ta.halfH) * 0.42));

      morphUniforms.set(viewProj, 0);
      morphUniforms.set(camRight, 16);
      morphUniforms.set(camUp, 20);
      morphUniforms.set([state.prog, state.tau, effectiveMode, state.spawn], 24);
      morphUniforms.set([fa.halfW, fa.halfH, fa.offsetY + breathY, state.fromPhotoAlpha], 28);
      morphUniforms.set([ta.halfW, ta.halfH, ta.offsetY + breathY, state.toPhotoAlpha], 32);
      morphUniforms.set([t0[0], t0[1], t0[2], Math.max(fa.pSize, ta.pSize)], 36);
      morphUniforms.set([t1[0], t1[1], t1[2], motion], 40);
      morphUniforms.set([t2[0], t2[1], t2[2], state.mode === 1 ? 1 : -1], 44);
      morphUniforms.set([brush.x, brush.y, brushAllowed && brush.energy > 0.005 ? brush.energy : 0, brushRadius], 48);
      morphUniforms.set([brush.vx, brush.vy, 0, 0], 52);
      morphUniforms.set([rippleWorldX, rippleWorldY, rippleWorldRadius, rippleGarmentEnergy], 56);
      device.queue.writeBuffer(morphUniformBuffer, 0, morphUniforms);

      const encoder = device.createCommandEncoder();

      const wallUpdate = encoder.beginComputePass();
      wallUpdate.setPipeline(simulation);
      wallUpdate.setBindGroup(0, mesh.simulationBindings);
      wallUpdate.dispatchWorkgroups(Math.ceil(mesh.count / 64));
      wallUpdate.end();

      const needsParticles = (state.phase !== 'idle' && state.spawn > 0.001) || brushActive;
      if (needsParticles) {
        const mUpdate = encoder.beginComputePass();
        mUpdate.setPipeline(morphCompute);
        mUpdate.setBindGroup(0, pair.computeBG);
        mUpdate.dispatchWorkgroups(Math.ceil(PARTICLE_COUNT / 256));
        mUpdate.end();
      }

      const colorView = context.getCurrentTexture().createView();
      const depthView = depthTexture.createView();

      const wallPass = encoder.beginRenderPass({
        colorAttachments: [{
          view: colorView,
          clearValue: [0, 0, 0, 0],
          loadOp: 'clear',
          storeOp: 'store',
        }],
        depthStencilAttachment: {
          view: depthView,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'discard',
        },
      });
      wallPass.setPipeline(cubes);
      wallPass.setBindGroup(0, mesh.renderBindings);
      wallPass.setVertexBuffer(0, wallVertexBuffer);
      wallPass.draw(wallVerts.length / 6, mesh.count);
      wallPass.end();

      const stagePass = encoder.beginRenderPass({
        colorAttachments: [{
          view: colorView,
          loadOp: 'load',
          storeOp: 'store',
        }],
      });
      if (state.fromPhotoAlpha > 0.005 || state.toPhotoAlpha > 0.005) {
        stagePass.setPipeline(photoRender);
        stagePass.setBindGroup(0, pair.photoBG);
        stagePass.draw(6, 2);
      }
      if (needsParticles) {
        stagePass.setPipeline(particleRender);
        stagePass.setBindGroup(0, particleRenderBG);
        stagePass.draw(6, PARTICLE_COUNT);
      }
      stagePass.end();

      device.queue.submit([encoder.finish()]);
      if (pendingSnapshot) {
        const snap = pendingSnapshot;
        pendingSnapshot = null;
        exportLookbookPostcard({ sourceCanvas: canvas, step: snap.step, stepLabel: snap.stepLabel })
          .then(snap.resolve, snap.reject);
      }
      backdrop.classList.add('has-voxels');
      if (!reducedMotion.matches) schedule();
    }

    observer = new MutationObserver(schedule);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const options = { signal: events.signal, passive: true };
    window.addEventListener('resize', schedule, options);
    window.addEventListener('pointerdown', onPointerDown, options);
    window.addEventListener('pointerup', onPointerUp, options);
    window.addEventListener('pointermove', onPointerMove, options);
    window.addEventListener('pointerleave', onPointerLeave, options);
    document.addEventListener('visibilitychange', schedule, options);
    reducedMotion.addEventListener('change', onMotionChange, options);
    gallery.clearStatus();
    if (reducedMotion.matches) gallery.show();
    gallery.setNavigator(goToStory);
    preloadNearby();
    schedule();
  } catch (error) {
    stop(error);
  }
}

async function start() {
  try {
    const gallery = createGallery(await loadCatalog());
    await startBackdrop(gallery);
  } catch (error) {
    console.warn('Catalog failed to load:', error);
    const status = document.querySelector('#galleryStatus');
    status.hidden = false;
    document.querySelector('#galleryStatusText').textContent = 'The showroom catalog could not load. Try again.';
    const retry = document.querySelector('#retryStepBtn');
    retry.hidden = false;
    retry.onclick = () => location.reload();
  }
}

start();
