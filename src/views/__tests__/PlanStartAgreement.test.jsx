// Start runs exactly the loads the plan card shows (audit 2026-12-11). Start
// used to recompute a bare prescription() whenever the plan carried no ladder
// or probe load. The Recommended card showed the engine's +2.5% overload step
// that Start never ran (shown 20.1 kg, ran 19.7 kg, and the same zone's tile
// showed 19.7), and a cold-start endurance probe picked by its tile ran at the
// extrapolation floor instead (shown 6 kg, ran 14.9 kg).
import { fmtW } from '../../ui/format.js';
import { suggestWeight } from '../../model/prescription.js';
import { peakMeasurementRecord } from '../../model/peakTest.js';
import { day, pair, plan } from '../../testHelpers/plannerHarness.jsx';

jest.mock('../BodyWeightEntry.jsx', () => ({ BwPrompt: () => null }));
jest.mock('../../lib/supabase.js', () => ({ supabase: null }));
jest.mock('../../lib/workoutSync.js', () => ({ syncWorkoutSessions: async () => {} }));

beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});
afterAll(() => { delete global.ResizeObserver; });
beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers().setSystemTime(new Date(2026, 11, 11, 10));
});
afterEach(() => jest.useRealTimers());

// What the workout screen shows for each hand's planned load, in the unit.
const workoutShows = (start, unit) => Object.fromEntries(['L', 'R'].map(h =>
  [h, Number(fmtW(suggestWeight(start[h], 0), unit))]));

const newZoneHistory = [...pair(6, 115, 12), ...pair(7, 160, 10), ...pair(9, 220, 8)];

test('the Recommended card shows the load Start runs, the curve load trained all along', () => {
  const { preview, start, config } = plan(newZoneHistory);
  expect(workoutShows(start, 'kg')).toEqual(preview);
  expect(preview.L).toBe(19.7);              // the card showed 20.1
  expect(config.plannedLoadByHand.L).toBeCloseTo(19.7, 1);
});

test('the Recommended card and the same zone\'s tile show the same load', () => {
  const recommended = plan(newZoneHistory);
  const tile = plan(newZoneHistory, { tile: /Train Power at 30 seconds/ });
  expect(tile.seconds).toBe(recommended.seconds);
  expect(tile.preview).toEqual(recommended.preview);
  expect(tile.start).toEqual(recommended.start);
});

test('the card and the workout show the same weight in pounds', () => {
  const { preview, start } = plan(newZoneHistory, { unit: 'lbs' });
  expect(workoutShows(start, 'lbs')).toEqual(preview);
});

test('a cold-start endurance probe picked by its tile runs at the probe load', () => {
  const peaks = [0, 1, 2].flatMap(round => ['L', 'R'].map(hand => peakMeasurementRecord({
    stats: { actualTime: 3, avgForce: 25, peakForce: 30, failureValid: true }, hand, round,
    grip: 'Micro', sessionId: 'warmup-peak', date: day(10), startedAt: day(10) + 'T12:00:00Z',
    firstHand: 'L', source: 'warmup',
  })));
  const { preview, start, seconds } = plan([...pair(8, 45, 18, true), ...peaks],
    { tile: /Train Endurance at 220 seconds/ });
  expect(seconds).toBe(220);
  expect(workoutShows(start, 'kg')).toEqual(preview);
  expect(start.L).toBeLessThan(10);          // the extrapolation floor gave 14.9 kg
});
