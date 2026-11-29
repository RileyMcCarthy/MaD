import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type uPlot from 'uplot';
import { scatterData } from './scatterData';
import { fitDataRange, zoomStatePlugin } from './uplotRef';

describe('the stress–strain chart on opening', () => {
  behaviour(
    {
      id: 'chart.scatter-opens-on-all-data',
      covers: 'src/ui/components/scatterData.ts#scatterData',
      given: 'a run whose strain goes out from 0 to 150 percent and back to 0',
      expect: {
        'all-in-view': 'the chart opens with its strain axis spanning every point, from the least strain to the most',
        'reset-off': 'the chart opens reading as not zoomed, so Reset zoom is disabled',
      },
      why: {
        'all-in-view': 'the chart library takes its opening range from the first and last point it is given',
      },
    },
    () => {
      const strain = [0, 50, 100, 150, 100, 50, 0.5];
      const { xs, ys } = scatterData(strain.map((x, i) => ({ x, y: i })));
      const range = fitDataRange(0.02);
      const [min, max] = range({} as uPlot, xs[0], xs[xs.length - 1]);
      expect(min).toBeLessThanOrEqual(0);
      expect(max).toBeGreaterThanOrEqual(150);
      expect(ys[xs.indexOf(150)]).toBe(3);

      let zoomed: boolean | null = null;
      const plugin = zoomStatePlugin([Math.min(...strain), Math.max(...strain)], (z) => {
        zoomed = z;
      });
      const setScale = plugin.hooks.setScale as (u: uPlot, key: string) => void;
      setScale({ scales: { x: { min, max } } } as unknown as uPlot, 'x');
      expect(zoomed).toBe(false);
    },
  );
});
