import { clearBoardBorders } from './board-mask.js?v=76';
import { createCoutureLoupe } from './couture-loupe.js?v=2';
import { exportLookbookPostcard } from './showroom-extras.js?v=2';

// Shared catalog, navigation and fallback. Renderers only decide how a scene is drawn.
const STEP_LABELS = { front: 'Front', back: 'Back', board: 'Details' };
export const VIEW_LOAD_ERROR = 'This view could not load. Try again or choose another look.';
const COLOR = /^#[0-9a-f]{6}$/i;
const CATALOG_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isPixelRect = rect => Array.isArray(rect) && rect.length === 4 &&
  rect.every(value => Number.isSafeInteger(value) && value >= 0) && rect[2] > 0 && rect[3] > 0;

export function validateCatalog(catalog) {
  if (!Array.isArray(catalog.collections) || !catalog.collections.length) {
    throw new Error('The showroom catalog is empty');
  }
  const series = catalog.series ?? [];
  if (!Array.isArray(series) || series.some(item => !item || typeof item.id !== 'string' || !CATALOG_ID.test(item.id) ||
      typeof item.en !== 'string' || !item.en.trim())) {
    throw new Error('Invalid collection settings');
  }
  const seriesIds = new Set(series.map(item => item.id));
  if (seriesIds.size !== series.length) throw new Error('Duplicate collection ID');
  const ids = new Set();
  for (const col of catalog.collections) {
    if (typeof col.id !== 'string' || !CATALOG_ID.test(col.id) || ids.has(col.id)) {
      throw new Error('Invalid or duplicate look ID');
    }
    if ((series.length || col.series !== undefined) && !seriesIds.has(col.series)) {
      throw new Error(`Invalid collection: ${col.id}`);
    }
    for (const label of [col.railLabel, col.subtitle]) {
      if (label !== undefined && (typeof label !== 'string' || !label.trim())) {
        throw new Error(`Invalid display label: ${col.id}`);
      }
    }
    ids.add(col.id);
    if (![col.en, col.zh].every(s => typeof s === 'string' && s.trim()) || !COLOR.test(col.accent)) {
      throw new Error(`Invalid look name or accent: ${col.id}`);
    }
    if (!Array.isArray(col.swatches) || !col.swatches.length || !col.swatches.every(c => COLOR.test(c)) ||
        !Array.isArray(col.tints) || col.tints.length !== 3 || !col.tints.every(c => COLOR.test(c))) {
      throw new Error(`Invalid look palette: ${col.id}`);
    }
    const stepIds = new Set();
    if (!Array.isArray(col.steps) || !col.steps.length) throw new Error(`Missing views: ${col.id}`);
    for (const step of col.steps) {
      if (!STEP_LABELS[step.id] || stepIds.has(step.id) || typeof step.url !== 'string' ||
          !step.url.startsWith('./assets/showroom/') || step.url.includes('..') ||
          !Number.isFinite(step.worldH) || step.worldH <= 0 || !Number.isFinite(step.offsetY)) {
        throw new Error(`Invalid view settings: ${col.id}`);
      }
      const { clearRects, fringeRect } = step;
      if ((clearRects !== undefined && (step.id !== 'board' || !Array.isArray(clearRects) || !clearRects.every(isPixelRect))) ||
          (fringeRect !== undefined && (step.id !== 'board' || !isPixelRect(fringeRect)))) {
        throw new Error(`Invalid detail board mask: ${col.id}`);
      }
      stepIds.add(step.id);
    }
  }
  return catalog.collections;
}

export async function loadCatalog() {
  const response = await fetch(new URL('./showroom-catalog.json?v=draped-1', import.meta.url), {
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
  const catalog = await response.json();
  return { collections: validateCatalog(catalog), series: catalog.series ?? [] };
}

export function createGallery({ collections, series }) {
  const isMobileViewport = typeof window !== 'undefined' &&
    window.matchMedia?.('(max-width: 820px)').matches;
  const activeCollections = isMobileViewport
    ? collections.filter(col => col.series === 'breath-of-nature')
    : collections;
  const finalCollections = activeCollections.length ? activeCollections : collections;
  const finalSeries = isMobileViewport ? [] : series;

  const story = finalCollections.flatMap((col, cIdx) =>
    col.steps.map((step, sIdx) => ({ ...step, col, cIdx, sIdx })),
  );
  const rail = document.querySelector('#lookRail');
  const caption = document.querySelector('#lookCaption');
  const arrows = document.querySelector('#stageArrows');
  const stepDots = document.querySelector('#stageStepDots');
  const tools = document.querySelector('#stageTools');
  const snapshotBtn = document.querySelector('#snapshotBtn');
  const status = document.querySelector('#galleryStatus');
  const statusText = document.querySelector('#galleryStatusText');
  const retryButton = document.querySelector('#retryStepBtn');
  let navigator = null;
  let moodListener = null;
  let preloadListener = null;
  let snapshotHandler = null;
  let requestedIndex = 0;
  let displayedIndex = 0;
  let hasRequested = false;
  let lastDirection = null;
  let retry = null;
  let lastCollectionIdx = -1;
  let pinnedSwatch = null;
  let hoveredSwatch = null;
  let loupeActive = false;
  let toastTimer = null;
  let loadingTimer = null;

  function flashNotice(message) {
    if (!status || !statusText) return;
    if (toastTimer !== null) clearTimeout(toastTimer);
    status.hidden = false;
    retryButton.hidden = true;
    statusText.textContent = message;
    toastTimer = setTimeout(() => {
      toastTimer = null;
      if (!document.body.hasAttribute('aria-busy') && retryButton.hidden) {
        status.hidden = true;
        statusText.textContent = '';
      }
    }, 1600);
  }

  function emitMood() {
    const color = hoveredSwatch || pinnedSwatch || null;
    const bg = document.querySelector('.gallery-bg');
    if (bg) {
      if (color) {
        bg.style.setProperty('--swatch-mood', color);
        bg.classList.add('has-swatch-mood');
      } else {
        bg.style.removeProperty('--swatch-mood');
        bg.classList.remove('has-swatch-mood');
      }
    }
    moodListener?.(color);
  }

  function show() {
    for (const element of [rail, caption, arrows, tools]) element?.classList.add('is-visible');
  }
  function clearStatus() {
    clearTimeout(loadingTimer);
    clearTimeout(toastTimer);
    loadingTimer = null;
    toastTimer = null;
    status.hidden = true;
    retryButton.hidden = true;
    retry = null;
    statusText.textContent = '';
    document.body.removeAttribute('aria-busy');
  }
  function loading({ showMessage = false } = {}) {
    clearStatus();
    document.body.setAttribute('aria-busy', 'true');
    if (!showMessage) return;
    loadingTimer = setTimeout(() => {
      loadingTimer = null;
      statusText.textContent = 'Loading view…';
      status.hidden = false;
    }, 500);
  }
  function error(message, retryAction) {
    clearStatus();
    status.hidden = false;
    statusText.textContent = message;
    retryButton.hidden = !retryAction;
    retry = retryAction;
    show();
  }
  function request(index, direction = null) {
    requestedIndex = ((index % story.length) + story.length) % story.length;
    lastDirection = direction;
    hasRequested = true;
    show();
    clearStatus();
    navigator?.(requestedIndex, direction);
  }
  const step = direction => request(requestedIndex + direction, direction);
  const buttons = finalCollections.map((col, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'look-tick';
    button.style.setProperty('--tick-color', col.accent);
    button.setAttribute('aria-label', col.en);
    const label = document.createElement('span');
    label.className = 'look-tick-label';
    label.textContent = col.railLabel ?? col.en;
    const dot = document.createElement('span');
    dot.className = 'look-tick-dot';
    const line = document.createElement('span');
    line.className = 'look-tick-line';
    button.append(label, dot, line);
    const lookStart = story.findIndex(s => s.cIdx === index);
    button.addEventListener('pointerenter', () => preloadListener?.(lookStart));
    button.addEventListener('focus', () => preloadListener?.(lookStart));
    button.addEventListener('click', () => request(lookStart));
    return button;
  });
  const seriesControls = [];
  if (finalSeries.length) {
    const tabs = document.createElement('div');
    tabs.className = 'look-series';
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Collections');
    let chapterNum = 0;
    for (const item of finalSeries) {
      const firstScene = story.findIndex(scene => scene.col.series === item.id);
      if (firstScene < 0) continue;
      chapterNum += 1;
      const panel = document.createElement('div');
      panel.id = `look-series-${item.id}`;
      panel.className = 'look-series-looks';
      for (const [index, col] of finalCollections.entries()) {
        if (col.series === item.id) panel.append(buttons[index]);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'look-series-button';
      const name = document.createElement('span');
      name.className = 'look-series-name';
      name.textContent = item.en;
      const num = document.createElement('span');
      num.className = 'look-series-num';
      num.textContent = String(chapterNum).padStart(2, '0');
      button.append(name, num);
      button.setAttribute('aria-controls', panel.id);
      button.addEventListener('pointerenter', () => preloadListener?.(firstScene));
      button.addEventListener('focus', () => preloadListener?.(firstScene));
      button.addEventListener('click', () => {
        if (story[requestedIndex].col.series !== item.id) request(firstScene);
      });
      tabs.append(button);
      seriesControls.push({ id: item.id, button, panel });
    }
    rail.replaceChildren(tabs, ...seriesControls.map(({ panel }) => panel));
  } else {
    rail.replaceChildren(...buttons);
  }
  const english = document.createElement('span');
  english.className = 'look-caption-en';
  const subtitle = document.createElement('span');
  subtitle.className = 'look-caption-subtitle';
  const viewName = document.createElement('span');
  viewName.className = 'look-caption-view';
  const swatches = document.createElement('span');
  swatches.className = 'look-swatches';
  swatches.setAttribute('role', 'group');
  swatches.setAttribute('aria-label', 'Lighting palette');
  caption.replaceChildren(english, subtitle, viewName, swatches);

  function syncSwatchButtons() {
    for (const button of swatches.querySelectorAll('.look-swatch')) {
      const pinned = button.dataset.color === pinnedSwatch;
      button.classList.toggle('is-pinned', pinned);
      button.setAttribute('aria-pressed', String(pinned));
    }
  }

  function commit(index) {
    displayedIndex = index;
    const current = story[index];
    document.body.dataset.look = String(current.cIdx);
    if (current.col.series) {
      document.body.dataset.series = current.col.series;
    } else {
      delete document.body.dataset.series;
    }
    if (current.cIdx !== lastCollectionIdx) {
      lastCollectionIdx = current.cIdx;
      pinnedSwatch = null;
      hoveredSwatch = null;
      emitMood();
    }
    buttons.forEach((button, i) => {
      button.classList.toggle('is-active', i === current.cIdx);
      button.setAttribute('aria-pressed', String(i === current.cIdx));
    });
    const activeSeries = seriesControls.find(item => item.id === current.col.series);
    for (const item of seriesControls) {
      const active = item === activeSeries;
      if (!active && item.panel.contains(document.activeElement)) {
        activeSeries?.button.focus({ preventScroll: true });
      }
      item.panel.hidden = !active;
      item.button.setAttribute('aria-pressed', String(active));
    }
    english.textContent = current.col.en;
    subtitle.textContent = current.col.subtitle ?? '';
    subtitle.hidden = !current.col.subtitle;
    viewName.textContent = STEP_LABELS[current.id];
    if (stepDots) {
      const lookBase = story.findIndex(s => s.cIdx === current.cIdx);
      stepDots.replaceChildren(...current.col.steps.map((s, idx) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = idx === current.sIdx ? 'stage-step-dot is-active' : 'stage-step-dot';
        dot.setAttribute('aria-label', STEP_LABELS[s.id] || s.id);
        dot.setAttribute('aria-pressed', String(idx === current.sIdx));
        dot.addEventListener('pointerenter', () => preloadListener?.(lookBase + idx));
        dot.addEventListener('click', () => {
          if (idx !== current.sIdx) request(lookBase + idx, idx > current.sIdx ? 1 : -1);
        });
        return dot;
      }));
    }
    swatches.replaceChildren(...current.col.swatches.map((color, idx) => {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'look-swatch';
      swatch.dataset.color = color;
      swatch.style.setProperty('--swatch-color', color);
      swatch.setAttribute('aria-label', `Lighting swatch ${idx + 1}`);
      swatch.setAttribute('aria-pressed', String(color === pinnedSwatch));
      swatch.classList.toggle('is-pinned', color === pinnedSwatch);
      swatch.addEventListener('pointerenter', () => {
        hoveredSwatch = color;
        emitMood();
      });
      swatch.addEventListener('pointerleave', () => {
        if (hoveredSwatch === color) {
          hoveredSwatch = null;
          emitMood();
        }
      });
      swatch.addEventListener('focus', () => {
        hoveredSwatch = color;
        emitMood();
      });
      swatch.addEventListener('blur', () => {
        if (hoveredSwatch === color) {
          hoveredSwatch = null;
          emitMood();
        }
      });
      swatch.addEventListener('click', () => {
        pinnedSwatch = pinnedSwatch === color ? null : color;
        syncSwatchButtons();
        emitMood();
      });
      return swatch;
    }));
  }
  document.querySelector('#prevStepBtn').addEventListener('click', () => step(-1));
  document.querySelector('#nextStepBtn').addEventListener('click', () => step(1));
  retryButton.addEventListener('click', () => retry?.());

  async function triggerSnapshot() {
    const current = story[displayedIndex];
    if (!current) return;
    try {
      if (snapshotHandler) {
        await snapshotHandler(current, STEP_LABELS[current.id] || current.id);
      } else {
        await exportLookbookPostcard({
          sourceCanvas: document.querySelector('#voxelBackdrop'),
          step: current,
          stepLabel: STEP_LABELS[current.id] || current.id,
        });
      }
      flashNotice('Postcard saved');
    } catch (err) {
      console.warn('Snapshot failed:', err);
      flashNotice('Could not save postcard');
    }
  }

  snapshotBtn?.addEventListener('click', () => { triggerSnapshot(); });

  bindGalleryInput(step, () => loupeActive, triggerSnapshot);
  commit(0);
  return {
    story, show, commit, loading, error, clearStatus, request,
    get requestedIndex() { return requestedIndex; },
    get displayedIndex() { return displayedIndex; },
    setLoupeActive(active) { loupeActive = Boolean(active); },
    setMoodListener(callback) {
      moodListener = callback;
      emitMood();
    },
    setPreloadListener(callback) { preloadListener = callback; },
    setSnapshotHandler(callback) { snapshotHandler = callback; },
    setNavigator(callback) {
      navigator = callback;
      if (hasRequested) navigator(requestedIndex, lastDirection);
    },
  };
}

function bindGalleryInput(step, isLoupeActive = () => false, onSnapshot = null) {
  const interactive = target => target instanceof Element &&
    !!target.closest('button, a, input, textarea, select, [contenteditable], [role="dialog"]');
  let lastWheelTime = -Infinity;
  window.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || interactive(event.target) || isLoupeActive()) return;
    const magnitude = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(magnitude) < 12) return;
    event.preventDefault();
    const now = performance.now();
    if (now - lastWheelTime < 550) return;
    lastWheelTime = now;
    step(magnitude > 0 ? 1 : -1);
  }, { passive: false });
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || interactive(event.target)) return;
    if (['ArrowRight', 'ArrowDown', ' '].includes(event.key)) {
      event.preventDefault();
      step(1);
    } else if (['ArrowLeft', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      step(-1);
    } else if ((event.key === 's' || event.key === 'S') && onSnapshot) {
      event.preventDefault();
      onSnapshot();
    }
  });
  // Pointer events cover mouse, pen and touch once; cancellation must never navigate.
  let gesture = null;
  window.addEventListener('pointerdown', event => {
    if (!event.isPrimary) { gesture = null; return; }
    if (event.button !== 0 || interactive(event.target)) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, type: event.pointerType };
  }, { passive: true });
  window.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { x, y, type } = gesture;
    gesture = null;
    if (isLoupeActive()) return;
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    if (Math.abs(dx) > (type === 'touch' ? 40 : 55) && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
  }, { passive: true });
  window.addEventListener('pointercancel', () => { gesture = null; }, { passive: true });
  window.addEventListener('blur', () => { gesture = null; });
}

export function startFallbackGallery(gallery) {
  document.querySelector('#voxelBackdrop').hidden = true;
  const stage = document.createElement('div');
  stage.className = 'fallback-stage';
  document.querySelector('.gallery-bg').appendChild(stage);
  let requestId = 0;
  let displayedStep = null;
  let displayedFrame = null;
  const frameCache = new Map(); // step.url -> node
  const inflight = new Map();   // step.url -> Promise<node>
  const MAX_CACHE = 12;

  const fallbackLoupe = createCoutureLoupe(gallery, () => {
    if (!displayedFrame || !displayedStep) return null;
    const r = displayedFrame.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height, step: displayedStep };
  });

  gallery.setSnapshotHandler((step, stepLabel) =>
    exportLookbookPostcard({ fallbackElement: displayedFrame, step, stepLabel }));

  function loadFallbackFrame(step) {
    if (frameCache.has(step.url)) {
      const hit = frameCache.get(step.url);
      frameCache.delete(step.url);
      frameCache.set(step.url, hit);
      return Promise.resolve(hit);
    }
    if (inflight.has(step.url)) return inflight.get(step.url);

    const promise = (async () => {
      const image = new Image();
      image.decoding = 'async';
      image.className = `fallback-img is-shown${step.id === 'board' ? ' is-board' : ''}`;
      image.alt = `${step.col.en} · ${STEP_LABELS[step.id]}`;
      image.src = new URL(step.url, import.meta.url).href;
      await image.decode();
      let node = image;
      if (step.clearRects || step.fringeRect) {
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.className = image.className;
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', image.alt);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('The static detail board could not render');
        context.drawImage(image, 0, 0);
        clearBoardBorders(context, step);
        node = canvas;
      }
      frameCache.set(step.url, node);
      while (frameCache.size > MAX_CACHE) {
        const oldestKey = frameCache.keys().next().value;
        if (displayedStep && oldestKey === displayedStep.url) break;
        frameCache.delete(oldestKey);
      }
      return node;
    })().finally(() => { inflight.delete(step.url); });

    inflight.set(step.url, promise);
    return promise;
  }

  function preloadFallbackAround(index) {
    const story = gallery.story;
    const len = story.length;
    if (len < 2) return;
    for (const s of [story[(index + 1) % len], story[(index - 1 + len) % len]]) {
      if (!frameCache.has(s.url) && !inflight.has(s.url)) {
        loadFallbackFrame(s).catch(() => {});
      }
    }
  }

  let warmStarted = false;
  function warmFallbackAll() {
    if (warmStarted || document.hidden) return;
    warmStarted = true;
    const queue = gallery.story.slice(1);
    const next = () => {
      if (document.hidden || !queue.length) return;
      const s = queue.shift();
      if (frameCache.has(s.url)) { next(); return; }
      loadFallbackFrame(s).catch(() => {}).finally(() => {
        if (queue.length) setTimeout(next, 120);
      });
    };
    setTimeout(next, 300);
  }

  async function navigate(index) {
    fallbackLoupe.close();
    const revision = ++requestId;
    const current = gallery.story[index];
    if (displayedStep === current) {
      gallery.clearStatus();
      gallery.commit(index);
      return;
    }
    const cached = frameCache.get(current.url);
    if (cached) {
      stage.replaceChildren(cached);
      displayedFrame = cached;
      displayedStep = current;
      gallery.commit(index);
      gallery.clearStatus();
      preloadFallbackAround(index);
      warmFallbackAll();
      return;
    }
    gallery.loading({ showMessage: !displayedFrame });
    try {
      const node = await loadFallbackFrame(current);
      if (revision !== requestId) return;
      stage.replaceChildren(node);
      displayedFrame = node;
      displayedStep = current;
      gallery.commit(index);
      gallery.clearStatus();
      preloadFallbackAround(index);
      warmFallbackAll();
    } catch (error) {
      if (revision === requestId) {
        console.warn('Static view failed to load:', error);
        gallery.error(VIEW_LOAD_ERROR, () => navigate(index));
      }
    }
  }
  gallery.show();
  gallery.setNavigator(navigate);
  // setNavigator replays an earlier user selection, otherwise load the initial scene.
  if (requestId === 0) navigate(gallery.requestedIndex);
}
