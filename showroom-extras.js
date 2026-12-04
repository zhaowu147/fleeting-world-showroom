// Editorial lookbook postcard exporter.

export async function exportLookbookPostcard({ sourceCanvas, fallbackElement, step, stepLabel }) {
  const vw = window.innerWidth || 1440;
  const vh = window.innerHeight || 900;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const out = document.createElement('canvas');
  out.width = Math.round(vw * dpr);
  out.height = Math.round(vh * dpr);
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('Snapshot canvas unavailable');

  ctx.save();
  ctx.scale(dpr, dpr);

  // 1. Base studio fill + captured WebGPU canvas (or fallback image)
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor || '#e9e3d9';
  ctx.fillRect(0, 0, vw, vh);

  if (sourceCanvas && !sourceCanvas.hidden && sourceCanvas.width > 0 && sourceCanvas.height > 0) {
    ctx.drawImage(sourceCanvas, 0, 0, vw, vh);
  } else if (fallbackElement) {
    const r = fallbackElement.getBoundingClientRect();
    ctx.drawImage(fallbackElement, r.left, r.top, r.width, r.height);
  }

  // 2. Editorial masthead "FLEETING WORLD"
  const titleEl = document.querySelector('#mastheadTitle');
  const mastheadTop = titleEl ? titleEl.getBoundingClientRect().top : vh * 0.03;
  const titleSize = titleEl ? parseFloat(getComputedStyle(titleEl).fontSize) : Math.min(vw * 0.08, vh * 0.08, 128);
  ctx.fillStyle = '#252b27';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  ctx.font = `300 ${titleSize}px "Cormorant Garamond", Georgia, serif`;
  // Draw with letter spacing approximation via two words
  const word1 = 'FLEETING';
  const word2 = 'WORLD';
  const tracking = titleSize * 0.095;
  function measureTracked(text, font) {
    ctx.font = font;
    let w = 0;
    for (let i = 0; i < text.length; i++) w += ctx.measureText(text[i]).width + (i < text.length - 1 ? tracking : 0);
    return w;
  }
  function drawTracked(text, startX, y, font) {
    ctx.font = font;
    ctx.textAlign = 'left';
    let x = startX;
    for (let i = 0; i < text.length; i++) {
      ctx.fillText(text[i], x, y);
      x += ctx.measureText(text[i]).width + tracking;
    }
    return x;
  }
  const f1 = `300 ${titleSize}px "Cormorant Garamond", Georgia, serif`;
  const f2 = `italic 300 ${titleSize}px "Cormorant Garamond", Georgia, serif`;
  const w1 = measureTracked(word1, f1);
  const w2 = measureTracked(word2, f2);
  const gap = titleSize * 0.28;
  const startX = (vw - (w1 + gap + w2)) * 0.5;
  drawTracked(word1, startX, mastheadTop, f1);
  drawTracked(word2, startX + w1 + gap, mastheadTop, f2);

  // 3. Bottom-left editorial caption & color swatches
  const marginX = Math.max(22, Math.min(42, vw * 0.028));
  const marginY = Math.max(22, Math.min(38, vh * 0.034));
  const baseY = vh - marginY;

  const swatches = step.col.swatches || [];
  let swX = marginX + 4.5;
  for (const hex of swatches) {
    ctx.beginPath();
    ctx.arc(swX, baseY - 5, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = hex;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.stroke();
    swX += 17;
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#3b453e';
  ctx.font = '300 11px "Cormorant Garamond", Georgia, serif';
  ctx.fillText(stepLabel.toUpperCase(), marginX, baseY - 22);

  if (step.col.subtitle) {
    ctx.font = '300 11.5px "Cormorant Garamond", Georgia, serif';
    ctx.fillText(step.col.subtitle, marginX, baseY - 38);
  }

  ctx.fillStyle = '#252e28';
  const enSize = Math.max(18, Math.min(24, vw * 0.018));
  ctx.font = `italic 300 ${enSize}px "Cormorant Garamond", Georgia, serif`;
  ctx.fillText(step.col.en, marginX, baseY - (step.col.subtitle ? 56 : 40));

  // 4. Subtle bottom-right archive colophon
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(37, 43, 39, 0.44)';
  ctx.font = '400 10px "Cormorant Garamond", Georgia, serif';
  ctx.fillText('FLEETING WORLD  ·  DIGITAL ARCHIVE', vw - marginX, baseY - 4);
  ctx.restore();

  const blob = await new Promise(resolve => out.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Snapshot encoding failed');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `fleeting-world-${step.col.id}-${step.id}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
