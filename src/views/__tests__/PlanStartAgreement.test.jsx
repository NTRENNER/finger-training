// Start runs exactly the loads the plan card shows (audit 2026-12-11). Start
// used to recompute a bare prescription() whenever the plan carried no ladder
// or probe load. The Recommended card showed the engine's +2.5% overload step
// that Start never ran (shown 20.1 kg, ran 19.7 kg, and the same zone's tile
// showed 19.7), and a cold-start endurance probe picked by its tile ran at the
// extrapolation floor instead (shown 6 kg, ran 14.9 kg).
import { act, fireEvent, screen } from '@testing-library/react';
import { pilotEnrollment } from '../../model/emphasisPilot.js';
import { PLAN_DEFAULTS } from '../../lib/sessionConfig.js';
import { fmtW } from '../../ui/format.js';
import { suggestWeight } from '../../model/prescription.js';
import { peakMeasurementRecord } from '../../model/peakTest.js';
import { day, pair, plan, renderPlanner } from '../../testHelpers/plannerHarness.jsx';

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

const click = name => fireEvent.click(screen.getByRole('button', { name }));

test('switching after a tile override and extra sets cannot apply either to a grip with no plan', () => {
  const { runner } = renderPlanner(newZoneHistory);
  click(/^Micro,/);
  click(/Train Endurance at 220 seconds/);
  click(/One more work set per hand/);
  click(/One more work set per hand/);
  expect(runner().config).toMatchObject({ targetTime: 220, plannedSets: 3 });
  click(/^Crusher,/);
  click(/Start Session/);
  expect(runner().phase).not.toBe('idle');
  expect(runner().config).toMatchObject({ ...PLAN_DEFAULTS, grip: 'Crusher' });
});

test('removing the selected grip’s history while idle clears the previous plan', () => {
  const { runner, updateHistory } = renderPlanner(newZoneHistory);
  click(/^Micro,/);
  click(/Train Endurance at 220 seconds/);
  updateHistory([]);
  expect(runner().config).toMatchObject({ ...PLAN_DEFAULTS, grip: 'Micro' });
});

function pilotPlanner(date, sessions) {
  jest.setSystemTime(new Date(2026, 11, date, 23, 59));
  const history = Array.from({ length: sessions }, (_, i) => ['L', 'R'].flatMap(hand =>
    Array.from({ length: 4 }, (_, rep) => {
      const date = new Date(Date.UTC(2026, 10, 2 + i * 4)).toISOString().slice(0, 10);
      const t = [20, 70, 115, 160, 220][i % 5], kg = [25, 18, 14, 11, 9][i % 5];
      return { id: [date, hand, rep].join('-'), session_id: date, date, grip: 'Micro', hand,
        set_num: 1, rep_num: rep + 1, target_duration: t, actual_time_s: t / (rep + 1),
        avg_force_kg: kg, prescribed_load_kg: kg, rest_s: 20, failure_valid: true, load_provenance: 'measured_force' };
    }))).flat();
  const { runner } = renderPlanner(history, { pilotEnrollment: pilotEnrollment('emphasis-2026-11', 'active') });
  click(/^Micro,/);
  expect(runner().config.decision.pilot.block).toBe('A');
  return runner;
}

test('an idle pilot plan advances at local midnight, with no user input', () => {
  const runner = pilotPlanner(12, 11);
  expect(runner().config.targetTime).toBe(115);
  fireEvent.change(screen.getByRole('slider', { name: /Cookedness/ }), { target: { value: '8' } });
  click(/Adjust load accordingly/);
  act(() => { jest.advanceTimersByTime(60001); });
  expect(runner().config).toMatchObject({ targetTime: 20, cooked: null, adjustLoadForFatigue: false });
  expect(runner().config.decision.pilot).toMatchObject({ block_day: 14, step: 5 });
});

test('a suspended planner returning on rotation day drops the previous block', () => {
  const runner = pilotPlanner(27, 13);
  expect(runner().config.targetTime).toBe(70);
  jest.setSystemTime(new Date(2026, 11, 28, 8));
  fireEvent.focus(window);
  expect(runner().config.decision.pilot).toBeNull();
  expect(runner().config.targetTime).toBe(160);
});

test('Start before a delayed midnight refresh lets the athlete review the new plan first', () => {
  const runner = pilotPlanner(12, 11);
  jest.setSystemTime(new Date(2026, 11, 13, 8));
  click(/Start Session/);
  expect(runner().phase).toBe('idle');
  expect(runner().config.targetTime).toBe(20);
  click(/Start Session/);
  expect(runner().phase).not.toBe('idle');
  expect(runner().config.decision.pilot).toMatchObject({ block_day: 14, step: 5 });
});

test('a history change that defers a selected tile restores the available probe first', () => {
  const { runner, updateHistory } = renderPlanner(newZoneHistory);
  click(/^Micro,/);
  click(/Train Power at 30 seconds/);
  click(/One more work set per hand/);
  updateHistory(pair(8, 45, 18, true));
  expect(screen.getByRole('button', { name: /Train Power at 30 seconds/ })).toBeDisabled();
  expect(runner().config).toMatchObject({ peakTest: true, targetTime: 3, plannedSets: 1 });
});

test('a changed rating scales the visible selection and the workout exactly once', () => {
  const { runner } = renderPlanner(newZoneHistory);
  click(/^Micro,/);
  click(/Train Endurance at 220 seconds/);
  const selection = runner().config.decision;
  const base = selection.selected.load_by_hand.L;
  fireEvent.change(screen.getByRole('slider', { name: /Cookedness/ }), { target: { value: '8' } });
  click(/Adjust load accordingly/);
  expect(runner().config.decision).toBe(selection);
  const tile = screen.getByRole('button', { name: /Train Endurance at 220 seconds/ });
  expect(tile).toHaveTextContent((Math.round(base * 8) / 10).toFixed(1));
  click(/Start Session/);
  expect(runner().refWeights.L).toBeCloseTo(base * 0.8);
});
