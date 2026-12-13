import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { SessionPlanCard } from '../SessionPlanCard.jsx';
import { computeDensityLadder } from '../../../model/densityLadder.js';
import { ZONE_REF_T, TRAINING_ZONE_KEYS } from '../../../model/zones.js';
jest.mock('../../../util.js', () => ({ ...jest.requireActual('../../../util.js'), today: () => '2026-10-01' }));
jest.mock('../../../model/coaching.js', () => ({ coachingRecommendationContinuous: () => ({
  zone: 'power', T: 30, loadByHand: { L: 30, R: 30 }, reasons: [],
}) }));
const goals = Object.fromEntries(TRAINING_ZONE_KEYS.map(key => [key, { label: key, color: '#fff', refTime: ZONE_REF_T[key] }]));
const history = ['L', 'R'].flatMap(hand => Array.from({ length: 4 }, (_, i) => ({
  id: `${hand}-${i}`, session_id: 'strength', date: '2026-09-20', grip: 'Micro', hand,
  set_num: 1, rep_num: i + 1, target_duration: 110, actual_time_s: i ? 60 : 110,
  avg_force_kg: 20, prescribed_load_kg: 20, rest_s: 20,
})));
test('any alternate domain can be selected and returning to it keeps its earned rung and load', () => {
  const apply = jest.fn();
  const earned = computeDensityLadder(history, 'Micro', 'strength', { expectedHands: ['L', 'R'] });
  render(<SessionPlanCard history={history} grip="Micro" hand="Both" unit="kg" GOAL_CONFIG={goals} onApplyPlan={apply} />);
  fireEvent.click(screen.getByRole('button', { name: 'Train strength at 110 seconds' }));
  expect(apply.mock.calls.at(-1)[0]).toMatchObject({ goal: 'strength', targetTime: 110,
    repsPerSet: 5, ladderLoadByHand: earned.loadByHand });
  fireEvent.click(screen.getByRole('button', { name: 'Train endurance at 220 seconds' }));
  expect(apply.mock.calls.at(-1)[0].goal).toBe('endurance');
  fireEvent.click(screen.getByRole('button', { name: 'Train strength at 110 seconds' }));
  expect(apply.mock.calls.at(-1)[0].repsPerSet).toBe(5);
  fireEvent.click(screen.getByRole('button', { name: 'Use recommended session' }));
  expect(apply.mock.calls.at(-1)[0].goal).toBe('power');
});

test('a prior overshoot above the peak ceiling is described as capped on both surfaces', () => {
  const bounded = ['L', 'R'].flatMap(hand => [
    { id: 'peak-' + hand, session_id: 'peak', date: '2026-09-19', grip: 'Micro',
      hand, set_num: 1, rep_num: 1, target_duration: 3, actual_time_s: 3, avg_force_kg: 19, peak_force_kg: 20 },
    ...[60, 34, 25, 14].map((seconds, i) => ({
      id: hand + '-' + i, session_id: 'power', date: '2026-09-20', grip: 'Micro', hand,
      set_num: 1, rep_num: i + 1, target_duration: 45, actual_time_s: seconds,
      avg_force_kg: 23, prescribed_load_kg: 23, rest_s: 20,
    })),
  ]);
  const apply = jest.fn();
  render(<SessionPlanCard history={bounded} grip="Micro" hand="Both" unit="kg" GOAL_CONFIG={goals} onApplyPlan={apply} />);
  expect(apply.mock.calls.at(-1)[0].ladderLoadByHand).toEqual({ L: 19, R: 19 });
  const rec = screen.getByRole('button', { name: 'Use recommended session' });
  expect(rec).toHaveTextContent(/ceiling/i);
  expect(rec).not.toHaveTextContent(/same load|repeat this load|increase the load/i);
  const tile = screen.getByRole('button', { name: 'Train power at 45 seconds' });
  expect(tile).toHaveTextContent(/capped/i);
  expect(tile).not.toHaveTextContent(/raise target/i);
});

test('a fatigue adjustment compares with the base target instead of promising the same weight', () => {
  const previous = history.map(row => ({ ...row, target_duration: 45,
    actual_time_s: row.rep_num === 1 ? 45 : 28 }));
  render(<SessionPlanCard history={previous} grip="Micro" hand="Both" unit="kg" GOAL_CONFIG={goals}
    cooked={8} adjustLoadForFatigue />);
  const rec = screen.getByRole('button', { name: 'Use recommended session' });
  expect(rec).toHaveTextContent(/base (load|target)/i);
  expect(rec).toHaveTextContent(/20\.0.*16\.0/);
  expect(rec).not.toHaveTextContent(/same load|repeat this load|weight the same/i);
});
