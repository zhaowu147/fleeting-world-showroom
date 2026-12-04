// Rectangles use source-image pixels so the particle and static views share the same edges.
export function clearBoardBorders(context, { clearRects = [], fringeRect }) {
  for (const [x, y, width, height] of clearRects) {
    context.clearRect(x, y, width, height);
  }
  if (!fringeRect) return;
  const [x, y, width, height] = fringeRect;
  const fringe = context.getImageData(x, y, width, height);
  // Remove the faint matte behind the waistband while keeping its antialiased edge.
  for (let alpha = 3; alpha < fringe.data.length; alpha += 4) {
    const opacity = fringe.data[alpha];
    if (opacity < 190) fringe.data[alpha] = opacity * Math.max(0, (opacity - 115) / 75);
  }
  context.putImageData(fringe, x, y);
}
