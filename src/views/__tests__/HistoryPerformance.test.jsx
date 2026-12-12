import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { HistoryView } from '../HistoryView.jsx';
import { repPayload } from '../../lib/sync.js';
import { curveFitReps, effectiveLoad } from '../../model/load.js';
import { buildPerformanceTrends } from '../../model/performanceTrends.js';
import { computeDensityLadder } from '../../model/densityLadder.js';
import { buildThreeExpPriors } from '../../model/threeExp.js';

jest.mock('../../lib/supabase.js', () => ({ supabase: null }));
const seed = [[30, 16], [70, 13], [115, 11], [160, 10], [220, 8.5]].map(([t, kg], i) => ({
  id: 'id' + i, grip: 'Micro', hand: 'L', session_id: 's' + i, date: '2026-11-0' + (i + 1),
  target_duration: t, actual_time_s: t, avg_force_kg: kg, peak_force_kg: kg + 2, load_provenance: 'measured_force',
  set_num: 1, rep_num: 1, failure_valid: true, rest_s: 20,
}));
beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterAll(() => { delete global.ResizeObserver; });
beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers().setSystemTime(new Date(2026, 11, 11, 10));
});
afterEach(() => jest.useRealTimers());

function enter(kg) {
  const onAddRep = jest.fn();
  const view = render(<HistoryView history={[]} onAddRep={onAddRep} gripPresets={['Micro']} unit="kg" />);
  for (const label of ['＋ Session', 'Micro', 'Power/Strength']) fireEvent.click(screen.getAllByText(label)[0]);
  for (const t of [70, 70, 45, 45, 30, 30, 25, 25]) {
    fireEvent.change(screen.getByPlaceholderText('Load (kg)'), { target: { value: String(kg) } });
    fireEvent.change(screen.getByPlaceholderText('Time (s)'), { target: { value: String(t) } });
    fireEvent.click(screen.getByText('＋ Rep'));
  }
  fireEvent.click(screen.getByText('Save session'));
  view.unmount();
  return onAddRep.mock.calls[0][0];
}

function observation(row) {
  let result;
  buildPerformanceTrends([...seed, row], ['Micro'], 'L', { capacity: false,
    onEvidence: e => { if (e.date === row.date) result = e.observations[0]; } });
  return result;
}

test('A backfill is compared with the same pre-day curve even after a cloud payload round trip', () => {
  const [lo, hi] = [10, 20].map(kg => {
    const rep = repPayload(enter(kg)[0], 'test-user');
    expect(effectiveLoad(rep)).toBe(kg);
    return observation(rep);
  });
  expect(lo.expectedForce).toEqual(hi.expectedForce);
  expect(lo.expectationBasis).toBe('calibrated_curve');
  expect(hi.plannedLoad).toBeNull();
  expect(lo.deviation).toBeLessThan(0);
  expect(hi.deviation).toBeGreaterThan(0);
});

test('Legacy and live prescribed weights remain valid expectations even when typed and planned loads match', () => {
  const original = { ...enter(10)[0], force_recording: null };
  expect(observation(original)).toMatchObject({ plannedLoad: 10, expectationBasis: 'workout_plan' });
  const live = { ...original, force_recording: { prediction_check: { planned_load_kg: 14, target_s: 70 } } };
  expect(observation(live)).toMatchObject({ plannedLoad: 14, planSource: 'saved_workout' });
});

test('The marker preserves curve evidence, the three-exponential prior and ladder behavior', () => {
  const marked = enter(13);
  const unmarked = marked.map(({ force_recording, ...rest }) => rest);
  expect(curveFitReps(marked).map(effectiveLoad)).toEqual([13, 13]);
  expect(buildThreeExpPriors(marked)).toEqual(buildThreeExpPriors(unmarked));
  const ladder = rows => computeDensityLadder(rows, 'Micro', 'power_strength', {
    expectedHands: ['L', 'R'], today: '2026-12-12',
  });
  const decision = rows => {
    const { loadByHand, T, reps, decision } = ladder(rows);
    return { loadByHand, T, reps, decision };
  };
  expect(decision(marked)).toEqual(decision(unmarked));
});
