/**
 * A scatter chart's points as uPlot data: in order of x, with points whose x
 * is not a number left out. uPlot reads its x data as sorted: it opens on the
 * range from the first x to the last and finds the points in view by binary
 * search. A scatter draws no line between points, so their order is free.
 */
export function scatterData(points: ReadonlyArray<{ x: number; y: number }>): { xs: number[]; ys: number[] } {
  const sorted = points.filter((p) => Number.isFinite(p.x)).sort((a, b) => a.x - b.x);
  return { xs: sorted.map((p) => p.x), ys: sorted.map((p) => p.y) };
}
