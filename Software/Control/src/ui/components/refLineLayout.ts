/**
 * Where to draw horizontal reference lines and their labels on a chart.
 *
 * Lines on different scales can land on the same pixel row (a dual-axis chart
 * that ranges each axis up to its own limit puts both limits at the top). Lines
 * within a pixel or two of each other form a group: the group's lines share one
 * dash slot each in a longer pattern, so every colour shows along the row, and
 * their labels stack one label-height apart. Labels go above their line, or
 * below it when the stack would leave the plot's top.
 */

/** Height of one label line, px (11 px text plus spacing). */
export const REF_LABEL_HEIGHT_PX = 13;
/** Gap between a line and its nearest label, px. */
const LABEL_GAP_PX = 2;
/** Lines closer than this many px are drawn as one group. */
const COINCIDENT_PX = 2;
const DASH_PX = 6;
const GAP_PX = 4;

export interface RefLinePlacement {
  /** Canvas dash pattern for the line. */
  dash: number[];
  /** Canvas dash offset for the line. */
  dashOffset: number;
  /** Baseline of the label text, drawn with its bottom at this y. */
  labelY: number;
}

/**
 * Place horizontal reference lines at pixel rows `ys` on a plot spanning
 * `plotTop` .. `plotTop + plotHeight`. Returns one placement per input, in order.
 */
export function placeHorizontalRefLines(ys: number[], plotTop: number, plotHeight: number): RefLinePlacement[] {
  const order = ys.map((_, i) => i).sort((a, b) => ys[a] - ys[b]);
  const groups: number[][] = [];
  for (const i of order) {
    const group = groups[groups.length - 1];
    if (group && ys[i] - ys[group[0]] < COINCIDENT_PX) group.push(i);
    else groups.push([i]);
  }

  const placed: RefLinePlacement[] = new Array(ys.length);
  for (const group of groups) {
    const n = group.length;
    const period = (DASH_PX + GAP_PX) * n;
    const y = ys[group[0]];
    const stack = LABEL_GAP_PX + n * REF_LABEL_HEIGHT_PX;
    const above = y - stack >= plotTop || y + stack > plotTop + plotHeight;
    group.forEach((i, k) => {
      placed[i] = {
        dash: [DASH_PX, period - DASH_PX],
        dashOffset: (DASH_PX + GAP_PX) * k,
        labelY: above
          ? ys[i] - LABEL_GAP_PX - k * REF_LABEL_HEIGHT_PX
          : ys[i] + LABEL_GAP_PX + (k + 1) * REF_LABEL_HEIGHT_PX,
      };
    });
  }
  return placed;
}
