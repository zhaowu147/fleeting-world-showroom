// Option 1: Editorial serif contrast + kinetic micro-voxel condensation & interactive shimmer.
// Reads the exact rendered positions of FLEETING and WORLD so micro-voxels condense seamlessly
// into the razor-sharp editorial serif, then respond with a quiet micro-block wake on pointer hover.

const masthead = document.querySelector('#masthead');
const titleEl = document.querySelector('#mastheadTitle');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

if (masthead && titleEl) {
  initMastheadVoxels().catch(err => {
    masthead.classList.remove('has-voxel-title');
    titleEl.style.removeProperty('--title-ink-opacity');
    console.warn('Masthead voxel reveal skipped:', err);
  });
}

async function initMastheadVoxels() {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
  if (reducedMotion.matches) return;

  const canvas = document.createElement('canvas');
  canvas.id = 'mastheadVoxels';
  canvas.className = 'masthead-voxels';
  canvas.setAttribute('aria-hidden', 'true');
  masthead.appendChild(canvas);

  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;

  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let particles = [];
  let bounds = { left: 0, top: 0, width: 0, height: 0 };
  let padX = 90;
  let padY = 64;

  // Pointer state in viewport coordinates
  const pointer = { x: -9999, y: -9999, vx: 0, vy: 0, active: false };
  let lastPointerX = -9999;
  let lastPointerY = -9999;

  function sampleTitleParticles() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const titleRect = titleEl.getBoundingClientRect();
    if (titleRect.width < 10 || titleRect.height < 10) return;

    bounds = {
      left: titleRect.left - padX,
      top: Math.max(0, titleRect.top - padY),
      width: titleRect.width + padX * 2,
      height: titleRect.height + padY * 2,
    };

    canvas.style.left = `${bounds.left}px`;
    canvas.style.top = `${bounds.top}px`;
    canvas.style.width = `${bounds.width}px`;
    canvas.style.height = `${bounds.height}px`;
    canvas.width = Math.round(bounds.width * dpr);
    canvas.height = Math.round(bounds.height * dpr);

    // Render each word to an offscreen canvas at its exact DOM coordinates
    const off = document.createElement('canvas');
    off.width = canvas.width;
    off.height = canvas.height;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.scale(dpr, dpr);
    octx.fillStyle = '#252b27';
    octx.textBaseline = 'alphabetic';

    const words = Array.from(titleEl.querySelectorAll('.word'));
    for (const wordEl of words) {
      const style = getComputedStyle(wordEl);
      const rect = wordEl.getBoundingClientRect();
      const text = wordEl.textContent || '';
      const fontSize = parseFloat(style.fontSize);
      const letterSpacing = parseFloat(style.letterSpacing) || 0;
      octx.font = `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontFamily}`;

      // Measure baseline offset accurately
      const metrics = octx.measureText(text);
      const ascent = metrics.actualBoundingBoxAscent || fontSize * 0.72;
      const descent = metrics.actualBoundingBoxDescent || fontSize * 0.2;
      const baselineY = (rect.top - bounds.top) + (rect.height + ascent - descent) * 0.5;

      // Draw character by character to match exact CSS letter-spacing
      let cursorX = rect.left - bounds.left;
      for (const ch of text) {
        octx.fillText(ch, cursorX, baselineY);
        cursorX += octx.measureText(ch).width + letterSpacing;
      }
    }

    const img = octx.getImageData(0, 0, off.width, off.height).data;
    const stepCss = 2.15; // Matches the ~2.3px micro-cube world
    const stepPx = Math.max(2, Math.round(stepCss * dpr));
    const nextParticles = [];
    const spanX = Math.max(1, titleRect.width);

    for (let py = 0; py < off.height; py += stepPx) {
      for (let px = 0; px < off.width; px += stepPx) {
        const alpha = img[(py * off.width + px) * 4 + 3];
        if (alpha < 48) continue;

        const homeX = px / dpr;
        const homeY = py / dpr;
        const normX = Math.min(1, Math.max(0, (homeX - (titleRect.left - bounds.left)) / spanX));

        // Deterministic scatter for organic liquid-voxel condensation from left to right
        const seed = Math.sin(homeX * 12.9898 + homeY * 78.233) * 43758.5453;
        const r1 = seed - Math.floor(seed);
        const seed2 = Math.sin(homeX * 39.346 + homeY * 11.135) * 24634.6345;
        const r2 = seed2 - Math.floor(seed2);

        const angle = (r1 - 0.5) * Math.PI * 1.4 - Math.PI * 0.25;
        const dist = 16 + r2 * 44;

        // Subtle metallic silver-to-obsidian tonal variation matching the opening curtain & brand ink
        const isSilverAccent = r1 > 0.84;

        nextParticles.push({
          homeX,
          homeY,
          x: homeX + Math.cos(angle) * dist - 14 * (1 - normX),
          y: homeY + Math.sin(angle) * dist + 18,
          vx: 0,
          vy: 0,
          startX: homeX + Math.cos(angle) * dist - 14 * (1 - normX),
          startY: homeY + Math.sin(angle) * dist + 18,
          delay: 0.36 + normX * 0.56 + r2 * 0.16,
          duration: 0.85 + r1 * 0.30,
          size: stepCss * (0.86 + r2 * 0.24),
          alpha: Math.min(1, alpha / 220),
          silver: isSilverAccent,
          wake: 0,
        });
      }
    }

    particles = nextParticles;
  }

  sampleTitleParticles();
  if (particles.length === 0) return;

  masthead.classList.add('has-voxel-title');
  titleEl.style.setProperty('--title-ink-opacity', '0');

  const startTime = performance.now();
  let lastTime = startTime;
  let revealDone = false;
  let rafId = null;

  function easeOutQuint(t) {
    return 1 - Math.pow(1 - t, 5);
  }

  function render(now) {
    rafId = null;
    if (reducedMotion.matches || document.hidden) return;
    const elapsed = (now - startTime) / 1000;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(dpr, dpr);

    // Cross-fade into razor-sharp editorial serif right as micro-voxels settle into place
    const lockProgress = Math.min(1, Math.max(0, (elapsed - 1.55) / 0.52));
    const smoothLock = lockProgress * lockProgress * (3 - 2 * lockProgress);
    titleEl.style.setProperty('--title-ink-opacity', smoothLock.toFixed(3));
    if (lockProgress >= 1) revealDone = true;

    const localPtrX = pointer.x - bounds.left;
    const localPtrY = pointer.y - bounds.top;
    const nearTitle = pointer.active &&
      localPtrX > -40 && localPtrX < bounds.width + 40 &&
      localPtrY > -40 && localPtrY < bounds.height + 40;

    let anyAwake = !revealDone;

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];

      if (!revealDone) {
        const localT = Math.min(1, Math.max(0, (elapsed - p.delay) / p.duration));
        const e = easeOutQuint(localT);
        p.x = p.startX + (p.homeX - p.startX) * e;
        p.y = p.startY + (p.homeY - p.startY) * e;

        // Fade micro-voxels cleanly as the crisp DOM serif takes over
        const voxelOpacity = p.alpha * Math.min(1, localT * 2.4) * (1 - smoothLock);
        if (voxelOpacity > 0.01) {
          const s = p.size * (0.75 + 0.25 * e);
          if (p.silver && localT < 0.85) {
            ctx.fillStyle = `rgba(182, 190, 196, ${voxelOpacity.toFixed(3)})`;
          } else {
            ctx.fillStyle = `rgba(37, 43, 39, ${voxelOpacity.toFixed(3)})`;
          }
          ctx.fillRect(p.x - s * 0.5, p.y - s * 0.5, s, s);
        }
      } else {
        // Post-reveal: quiet, tactile micro-voxel shimmer only when cursor glides across the brand title
        if (nearTitle) {
          const dx = p.homeX - localPtrX;
          const dy = p.homeY - localPtrY;
          const distSq = dx * dx + dy * dy;
          if (distSq < 2600) { // ~51px soft radius
            const dist = Math.sqrt(distSq) || 1;
            const force = (1 - dist / 51) * 1.15;
            p.vx += ((dx / dist) * force * 24 + pointer.vx * force * 0.22) * dt;
            p.vy += ((dy / dist) * force * 24 + pointer.vy * force * 0.22) * dt;
            p.wake = Math.min(1, p.wake + force * 0.55);
          }
        }

        if (p.wake > 0.006 || Math.abs(p.x - p.homeX) > 0.08 || Math.abs(p.y - p.homeY) > 0.08) {
          anyAwake = true;
          // Spring back softly to the exact letterform
          const k = 11.0;
          const damp = Math.exp(-dt * 5.8);
          p.vx = (p.vx + (p.homeX - p.x) * k * dt) * damp;
          p.vy = (p.vy + (p.homeY - p.y) * k * dt) * damp;
          p.x += p.vx * dt * 60 * 0.045;
          p.y += p.vy * dt * 60 * 0.045;
          p.wake *= Math.exp(-dt * 2.6);

          const opacity = p.alpha * p.wake * 0.72;
          if (opacity > 0.015) {
            const s = p.size;
            ctx.fillStyle = p.silver
              ? `rgba(176, 184, 190, ${opacity.toFixed(3)})`
              : `rgba(37, 43, 39, ${opacity.toFixed(3)})`;
            ctx.fillRect(p.x - s * 0.5, p.y - s * 0.5, s, s);
          }
        } else {
          p.x = p.homeX;
          p.y = p.homeY;
          p.vx = 0;
          p.vy = 0;
          p.wake = 0;
        }
      }
    }

    pointer.vx *= 0.82;
    pointer.vy *= 0.82;
    ctx.restore();

    if (anyAwake) {
      rafId = requestAnimationFrame(render);
    }
  }

  function schedule() {
    if (rafId === null && !reducedMotion.matches && !document.hidden) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(render);
    }
  }

  window.addEventListener('pointermove', event => {
    if (reducedMotion.matches || event.pointerType === 'touch') return;
    pointer.active = true;
    if (lastPointerX !== -9999) {
      pointer.vx = Math.max(-40, Math.min(40, event.clientX - lastPointerX));
      pointer.vy = Math.max(-40, Math.min(40, event.clientY - lastPointerY));
    }
    pointer.x = lastPointerX = event.clientX;
    pointer.y = lastPointerY = event.clientY;
    if (revealDone) {
      const lx = pointer.x - bounds.left;
      const ly = pointer.y - bounds.top;
      if (lx > -50 && lx < bounds.width + 50 && ly > -50 && ly < bounds.height + 50) {
        schedule();
      }
    }
  }, { passive: true });

  window.addEventListener('pointerleave', () => {
    pointer.active = false;
  }, { passive: true });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      sampleTitleParticles();
      if (revealDone) {
        for (const p of particles) {
          p.x = p.homeX;
          p.y = p.homeY;
        }
      }
      schedule();
    }, 120);
  });

  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
      revealDone = true;
      pointer.active = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      titleEl.style.setProperty('--title-ink-opacity', '1');
      for (const particle of particles) {
        particle.x = particle.homeX;
        particle.y = particle.homeY;
        particle.vx = particle.vy = particle.wake = 0;
      }
    } else {
      schedule();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    } else if (!document.hidden) {
      schedule();
    }
  });

  schedule();
}
