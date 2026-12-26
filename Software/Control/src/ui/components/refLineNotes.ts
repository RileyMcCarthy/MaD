import type { RefLine } from './uplotRef';

/** The unit in an axis label such as `Force (N)`, or '' when it names none. */
function axisUnit(axisLabel: string): string {
  return /\(([^)]+)\)\s*$/.exec(axisLabel)?.[1] ?? '';
}

/**
 * Notes for the limit lines the data never reaches, e.g. `Max Force 500 N:
 * above the data`. A chart fits its axis to the data, so such a line is not
 * drawn; listing it under the chart keeps the limit in view.
 */
export function refLinesOffData(lines: RefLine[], series: number[][], axisLabel: string): string[] {
  let min = Infinity;
  let max = -Infinity;
  for (const data of series) {
    for (const v of data) {
      if (!Number.isFinite(v)) continue;
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
  }
  if (min > max) return [];
  const unit = axisUnit(axisLabel);
  return lines
    .filter((r) => Number.isFinite(r.value) && (r.value > max || r.value < min))
    .map((r) => {
      const value = `${Number(r.value.toPrecision(6))}${unit ? ` ${unit}` : ''}`;
      return `${r.label} ${value}: ${r.value > max ? 'above' : 'below'} the data`;
    });
}
