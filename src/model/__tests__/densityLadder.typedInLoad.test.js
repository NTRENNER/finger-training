import { computeDensityLadder } from '../densityLadder.js';
import { zoneOf } from '../zones.js';
import { nov10, dec7Abandoned, dec7, dec10 } from '../../testHelpers/typedInLoadSessions.js';

const ladder = history => computeDensityLadder(history, 'Micro', zoneOf(70), { expectedHands: ['L', 'R'] });

describe('typed-in loads drive the ladder like measured ones', () => {
  test('a short left opener lowers that hand', () => {
    const l = ladder(nov10);
    expect(l).toMatchObject({ decision: 'recalibrate', reps: 5,
      basis: { shortfallHands: ['L'], missingHands: [], incomplete: false } });
    expect(l.loadByHand.L).toBeUndefined();
    expect(l.loadByHand.R).toBe(12.7);
  });

  test('a first session abandoned after one interrupted rep still blocks that hand for the day', () => {
    const l = ladder([...nov10, ...dec7Abandoned, ...dec7]);
    expect(l).toMatchObject({ decision: 'incomplete', reps: 5,
      basis: { missingHands: ['L'], earlierSessionHands: ['L'] } });
  });

  test('a long right opener raises that hand; the planned load counts when nothing was typed', () => {
    const l = ladder([...nov10, ...dec7Abandoned, ...dec7, ...dec10]);
    expect(l).toMatchObject({ decision: 'recalibrate_up', reps: 5,
      basis: { overshootHands: ['R'], shortfallHands: [], missingHands: [], incomplete: false } });
    expect(l.loadByHand).toEqual({ L: 12.7 });
    expect(Object.values(l.basis.evidenceByHand).map(e => e.reason)).toEqual([null, null]);
  });
});
