import { computeDensityLadder, resolveDensityLadderLoads } from '../densityLadder.js';
import { nov24, dec9 } from '../../testHelpers/stuckLadderSessions.js';

// Replayed case (2026-12-10): an incomplete 45 s session kept a 3.9 kg (8.6 lb)
// left-hand plan while that hand pulled 10.7-14.2 kg, and two weeks earlier it
// held 17.0 kg for 62 s. A pin now never sits below that demonstrated capacity.
beforeEach(() => jest.useFakeTimers().setSystemTime(new Date(2026, 11, 10, 18, 0)));
afterEach(() => jest.useRealTimers());

const ladder = rows => computeDensityLadder(rows, 'Crusher', 'power', { expectedHands: ['L', 'R'], today: '2026-12-10' });

test('a pin far below what the hand has held is raised to demonstrated capacity', () => {
  const l = ladder([...nov24, ...dec9]);
  expect(l).toMatchObject({ decision: 'incomplete', T: 45, reps: 6,
    basis: { evidenceByHand: { L: { reason: 'force_changed' } } } });
  expect(l.previousLoadByHand).toEqual({ L: 3.9, R: 15.5 });
  expect(l.loadByHand).toEqual({ L: 17, R: 20.1 });
  expect(l.basis.flooredByHand).toEqual({ L: { from: 3.9, to: 17 }, R: { from: 15.5, to: 20.1 } });
  expect(l.basis.boundedByHand).toEqual({});
  expect(resolveDensityLadderLoads(l, {})).toEqual({ L: 17, R: 20.1 });
});

test('on its own, the session lifts the pin to what its first reps held', () => {
  const l = ladder(dec9);
  expect(l.loadByHand).toEqual({ L: 11.3, R: 15.9 });
});

test('a pin already at the load held is unchanged', () => {
  const l = computeDensityLadder(nov24, 'Crusher', 'power_strength', { expectedHands: ['L', 'R'], today: '2026-12-10' });
  expect(l.decision).toBe('advance');
  expect(l.loadByHand).toEqual({ L: 17, R: 20.1 });
  expect(l.basis.flooredByHand).toEqual({});
});
