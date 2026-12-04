import { clearBoardBorders } from './board-mask.js?v=76';

// Press-and-hold high-resolution fabric & craft detail loupe shared by WebGPU and static fallback.
const LOUPE_SIZE = 184;
const ZOOM = 2.4;
const HOLD_MS = 220;
const MOVE_CANCEL_PX = 12;
const CACHE_LIMIT = 4;

const interactiveTarget = target => target instanceof Element &&
  !!target.closest('button, a, input, textarea, select, [contenteditable], [role="dialog"]');

export function createCoutureLoupe(gallery, getStageRect, { onActiveChange } = {}) {
  const el = document.createElement('div');
  el.className = 'couture-loupe';
  el.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(LOUPE_SIZE * dpr);
  canvas.height = Math.round(LOUPE_SIZE * dpr);
  const tag = document.createElement('span');
  tag.className = 'couture-loupe-tag';
  tag.textContent = `${ZOOM.toFixed(1)}×`;
  el.append(canvas, tag);
  document.body.appendChild(el);

  const ctx = canvas.getContext('2d');
  const imageCache = new Map();
  const events = new AbortController();

  let holdTimer = null;
  let pending = null;
  let active = false;
  let activePointerId = null;
  let lastClientX = 0;
  let lastClientY = 0;
  let loadToken = 0;

  async function loadSource(step) {
    if (imageCache.has(step.url)) {
      const cached = imageCache.get(step.url);
      imageCache.delete(step.url);
      imageCache.set(step.url, cached);
      return cached;
    }
    const img = new Image();
    img.decoding = 'async';
    img.src = new URL(step.url, import.meta.url).href;
    await img.decode();
    let source = img;
    if (step.clearRects || step.fringeRect) {
      const off = document.createElement('canvas');
      off.width = img.naturalWidth;
      off.height = img.naturalHeight;
      const octx = off.getContext('2d');
      if (octx) {
        octx.drawImage(img, 0, 0);
        clearBoardBorders(octx, step);
        source = off;
      }
    }
    imageCache.set(step.url, source);
    while (imageCache.size > CACHE_LIMIT) {
      const oldest = imageCache.keys().next().value;
      imageCache.delete(oldest);
    }
    return source;
  }

  function renderAt(clientX, clientY, source, rect) {
    if (!ctx || !source || !rect || rect.width < 4 || rect.height < 4) return;
    const half = LOUPE_SIZE * 0.5;
    const x = Math.max(half + 10, Math.min(window.innerWidth - half - 10, clientX));
    const y = Math.max(half + 10, Math.min(window.innerHeight - half - 10, clientY));
    el.style.transform = `translate3d(${(x - half).toFixed(1)}px, ${(y - half).toFixed(1)}px, 0) scale(1)`;

    const srcW = source.naturalWidth || source.width;
    const srcH = source.naturalHeight || source.height;
    const u = (clientX - rect.left) / rect.width;
    const v = (clientY - rect.top) / rect.height;

    const sampleCssW = LOUPE_SIZE / ZOOM;
    const sampleCssH = LOUPE_SIZE / ZOOM;
    const sw = (sampleCssW / rect.width) * srcW;
    const sh = (sampleCssH / rect.height) * srcH;
    const sx = u * srcW - sw * 0.5;
    const sy = v * srcH - sh * 0.5;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, LOUPE_SIZE, LOUPE_SIZE);
    // Subtle optical vignette + hairline center cross
    const grad = ctx.createRadialGradient(half, half, half * 0.62, half, half, half);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    grad.addColorStop(1, 'rgba(32, 36, 33, 0.08)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);
    ctx.restore();
  }

  function clearPending() {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    pending = null;
  }

  function deactivate(deferFlagReset = false) {
    clearPending();
    if (!active) return;
    active = false;
    activePointerId = null;
    loadToken++;
    el.classList.remove('is-active');
    document.body.classList.remove('is-loupe-active');
    onActiveChange?.(false);
    if (deferFlagReset) {
      setTimeout(() => {
        if (!active) gallery.setLoupeActive(false);
      }, 0);
    } else {
      gallery.setLoupeActive(false);
    }
  }

  function activate(pointerId, clientX, clientY) {
    const rect = getStageRect();
    if (!rect || !rect.step) return;
    const pad = 24;
    if (
      clientX < rect.left - pad || clientX > rect.left + rect.width + pad ||
      clientY < rect.top - pad || clientY > rect.top + rect.height + pad
    ) {
      return;
    }
    active = true;
    activePointerId = pointerId;
    lastClientX = clientX;
    lastClientY = clientY;
    gallery.setLoupeActive(true);
    document.body.classList.add('is-loupe-active');
    el.classList.add('is-active');
    onActiveChange?.(true);

    const token = ++loadToken;
    const step = rect.step;
    const cached = imageCache.get(step.url);
    if (cached) {
      renderAt(clientX, clientY, cached, rect);
    } else {
      loadSource(step).then(source => {
        if (!active || token !== loadToken) return;
        const latestRect = getStageRect();
        if (latestRect) renderAt(lastClientX, lastClientY, source, latestRect);
      }).catch(() => {});
    }
  }

  const opts = { signal: events.signal, passive: true };

  window.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
    if (interactiveTarget(event.target)) return;
    clearPending();
    pending = { id: event.pointerId, x: event.clientX, y: event.clientY };
    holdTimer = setTimeout(() => {
      const p = pending;
      clearPending();
      if (p) activate(p.id, p.x, p.y);
    }, HOLD_MS);
  }, opts);

  window.addEventListener('pointermove', event => {
    if (pending && event.pointerId === pending.id) {
      if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > MOVE_CANCEL_PX) {
        clearPending();
      }
      return;
    }
    if (!active || event.pointerId !== activePointerId) return;
    lastClientX = event.clientX;
    lastClientY = event.clientY;
    const rect = getStageRect();
    if (!rect || !rect.step) { deactivate(); return; }
    const cached = imageCache.get(rect.step.url);
    if (cached) renderAt(lastClientX, lastClientY, cached, rect);
  }, opts);

  window.addEventListener('pointerup', event => {
    if (pending && event.pointerId === pending.id) clearPending();
    if (active && event.pointerId === activePointerId) deactivate(true);
  }, opts);

  window.addEventListener('pointercancel', () => deactivate(false), opts);
  window.addEventListener('blur', () => deactivate(false), { signal: events.signal });
  window.addEventListener('keydown', event => {
    if (active && ['Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) {
      deactivate(false);
    }
  }, { signal: events.signal });

  return {
    isActive: () => active,
    close() { deactivate(false); },
    destroy() {
      deactivate(false);
      events.abort();
      imageCache.clear();
      el.remove();
    },
  };
}
