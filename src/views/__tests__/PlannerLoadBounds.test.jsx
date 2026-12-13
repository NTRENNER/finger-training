import { fireEvent, screen } from '@testing-library/react';
import { day, pair, plan, renderPlanner, workout } from '../../testHelpers/plannerHarness.jsx';
import { peakMeasurementRecord } from '../../model/peakTest.js';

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

const peaks = [0, 1, 2].flatMap(round => ['L', 'R'].map(hand => peakMeasurementRecord({
  stats: { actualTime: 3, avgForce: 19, peakForce: 20, failureValid: true }, hand, round,
  grip: 'Micro', sessionId: 'warmup-peak', date: day(8), startedAt: day(8) + 'T12:00:00Z',
  firstHand: 'L', source: 'warmup',
})));

test.each([41, 45, 60])('a 45 s plan after a %i s opener cannot restore 23 kg over the 19 kg cap', seconds => {
  const trained = [...pair(6, 115, 12), ...pair(7, 160, 10), ...pair(9, 220, 8)];
  const run = plan([...trained, ...peaks, ...workout(10, 'Micro', 45, [seconds, seconds], [23, 23], 5)],
    { tile: /Train Power at 45 seconds/ });
  expect(run.seconds).toBe(45);
  expect(run.preview).toEqual({ L: 19, R: 19 });
  expect(run.start).toMatchObject(run.preview);
});

test('a return plan reduces the capped estimate and leaves the unsupported hand unassigned', () => {
  const old = { ...pair(1, 160, 12)[0], date: '2026-10-10', session_started_at: '2026-10-10T10:00:00Z' };
  const { runner } = renderPlanner([...peaks, old]);
  fireEvent.click(screen.getByRole('button', { name: /^Micro,/ }));
  const tile = screen.getByRole('button', { name: /Train Power at 30 seconds/ });
  expect(tile.textContent).toMatch(/L\s*18\.1\s*R\s*—/);
  fireEvent.click(tile);
  fireEvent.click(screen.getByRole('button', { name: /Start Session/ }));
  expect(runner().refWeights.L).toBe(18.1);
  expect(runner().refWeights.R).toBeNull();
});

test.each([
  ['a second session with unknown start time', pair(9, 70, 13, true), null],
  ['a later effort after an opener with no load', pair(9, 70, 0).map(r => ({
    ...r, failure_valid: false, manual_load_kg: null, load_provenance: null,
    force_recording: { load_missing: true, capacity_eligible: false },
  })), day(9) + 'T11:00:00Z'],
])('Start never turns %s into an assigned manual estimate', (_, first, startedAt) => {
  const later = pair(9, 160, 10).map(r => ({
    ...r, id: r.id + '-later', target_duration: 70, session_id: 'second', session_started_at: startedAt,
    force_recording: { entry_source: 'manual_history' },
  }));
  const { runner } = renderPlanner([...peaks, ...first, ...later]);
  fireEvent.click(screen.getByRole('button', { name: /^Micro,/ }));
  expect(screen.queryByRole('button', { name: /Use recommended session/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Start Session/ }));
  expect(runner().phase).not.toBe('idle');
  expect(runner().refWeights).toMatchObject({ L: null, R: null });
});
