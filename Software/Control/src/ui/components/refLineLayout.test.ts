import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { REF_LABEL_HEIGHT_PX, placeHorizontalRefLines } from './refLineLayout';

/** The pixel columns along a line that one placement's dashes cover, over `length` px. */
function inked(dash: number[], offset: number, length: number): Set<number> {
  const period = dash[0] + dash[1];
  const out = new Set<number>();
  for (let x = 0; x < length; x++) {
    const phase = (((x + offset) % period) + period) % period;
    if (phase < dash[0]) out.add(x);
  }
  return out;
}

describe('reference-line layout', () => {
  behaviour(
    {
      id: 'chart.coincident-limit-lines-both-visible',
      covers: 'src/ui/components/refLineLayout.ts#placeHorizontalRefLines',
      given: 'two limit lines on different axes that land on the same pixel row at the top edge of the plot',
      expect: {
        'dashes-interleave': 'each line has dashes the other leaves uncovered, so both colours show along the row',
        'labels-apart': 'the two labels sit one label-height apart',
        'labels-inside': 'both labels fall inside the plot',
      },
      why: { 'dashes-interleave': 'the live chart scales force and position each up to its own limit, so both limits share the top row' },
    },
    () => {
      const [force, position] = placeHorizontalRefLines([20, 20], 20, 300);
      const forceInk = inked(force.dash, force.dashOffset, 200);
      const positionInk = inked(position.dash, position.dashOffset, 200);
      expect([...forceInk].filter((x) => !positionInk.has(x)).length).toBeGreaterThan(50);
      expect([...positionInk].filter((x) => !forceInk.has(x)).length).toBeGreaterThan(50);

      expect(Math.abs(force.labelY - position.labelY)).toBeGreaterThanOrEqual(REF_LABEL_HEIGHT_PX);
      for (const p of [force, position]) {
        expect(p.labelY - REF_LABEL_HEIGHT_PX).toBeGreaterThanOrEqual(20);
        expect(p.labelY).toBeLessThanOrEqual(320);
      }
    },
  );

  behaviour(
    {
      id: 'chart.separate-limit-lines-keep-plain-dashes',
      covers: 'src/ui/components/refLineLayout.ts#placeHorizontalRefLines',
      given: 'two limit lines far apart in the middle of the plot',
      expect: {
        'same-dash': 'both lines use the same plain dash pattern',
        'label-above': 'each label sits just above its own line',
      },
    },
    () => {
      const placed = placeHorizontalRefLines([100, 200], 20, 300);
      expect(placed[0].dash).toEqual(placed[1].dash);
      expect(placed[0].dashOffset).toBe(placed[1].dashOffset);
      expect(placed.map((p) => p.labelY)).toEqual([98, 198]);
    },
  );
});
