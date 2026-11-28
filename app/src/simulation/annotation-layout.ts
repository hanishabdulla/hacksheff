export interface LabelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface ProjectedAnnotation {
  id: string;
  targetX: number;
  targetY: number;
  x: number;
  y: number;
  priority: number;
  height?: number;
}
const collides = (a: LabelRect, b: LabelRect, gap = 10) =>
  a.x < b.x + b.w + gap &&
  a.x + a.w + gap > b.x &&
  a.y < b.y + b.h + gap &&
  a.y + a.h + gap > b.y;
/** Deterministic screen-space labels; endpoints stay at the exact projected physical target. */
export function layoutAnnotations(
  items: ProjectedAnnotation[],
  width: number,
  height: number,
  model: LabelRect | undefined,
  rightInset = 12,
) {
  const placed = new Map<string, LabelRect>(),
    reserved: LabelRect[] = [];
  const labelWidth = Math.min(205, Math.max(145, width * 0.23));
  for (const item of [...items]
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 5)) {
    const h = Math.max(64, Math.min(170, item.height ?? 132));
    if (
      item.targetX < -20 ||
      item.targetY < -20 ||
      item.targetX > width + 20 ||
      item.targetY > height + 20
    )
      continue;
    const candidates = [
      { x: item.x - labelWidth / 2, y: item.y - h / 2 },
      { x: item.targetX + 64, y: item.targetY - h - 25 },
      { x: item.targetX - labelWidth - 64, y: item.targetY - h - 25 },
      { x: item.targetX + 74, y: item.targetY + 22 },
      { x: item.targetX - labelWidth - 74, y: item.targetY + 22 },
      { x: 20, y: 26 + reserved.length * (h + 16) },
      {
        x: width - rightInset - labelWidth - 20,
        y: 26 + reserved.length * (h + 16),
      },
    ].map((p) => ({ ...p, w: labelWidth, h }));
    const scored = candidates
      .map((p, i) => {
        const r = {
          ...p,
          x: Math.max(18, Math.min(width - rightInset - labelWidth - 18, p.x)),
          y: Math.max(20, Math.min(height - h - 100, p.y)),
        };
        return {
          r,
          score:
            reserved.filter((b) => collides(r, b)).length * 10000 +
            (model && collides(r, model, 6) ? 2000 : 0) +
            Math.hypot(r.x + labelWidth / 2 - item.x, r.y + h / 2 - item.y) +
            i,
        };
      })
      .sort((a, b) => a.score - b.score);
    if (!scored.length || scored[0].score >= 10000) continue;
    // Prefer fading a label to covering the model when the camera leaves no clear space.
    if (model && collides(scored[0].r, model, 6)) continue;
    placed.set(item.id, scored[0].r);
    reserved.push(scored[0].r);
  }
  return placed;
}
export function annotationCurve(
  rect: LabelRect,
  x: number,
  y: number,
  sway = 0,
) {
  const centerX = rect.x + rect.w / 2,
    centerY = rect.y + rect.h / 2;
  const dx = x - centerX,
    dy = y - centerY;
  const edgeX = Math.max(rect.x + 8, Math.min(rect.x + rect.w - 8, x)),
    edgeY = dy > 0 ? rect.y + rect.h - 4 : rect.y + 4;
  const startX =
    Math.abs(dx) > Math.abs(dy)
      ? dx > 0
        ? rect.x + rect.w - 4
        : rect.x + 4
      : edgeX;
  const startY =
    Math.abs(dx) > Math.abs(dy)
      ? Math.max(rect.y + 8, Math.min(rect.y + rect.h - 8, y))
      : edgeY;
  return `M${startX.toFixed(1)},${startY.toFixed(1)} Q${((startX + x) / 2 + Math.sign(dx) * 12 + sway).toFixed(1)},${((startY + y) / 2 - 10).toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
}
export function formatMeasurement(value: number | undefined, unit = "") {
  if (value === undefined || !Number.isFinite(value)) return "—";
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  return `${value.toFixed(digits)}${unit ? " " + unit : ""}`;
}
