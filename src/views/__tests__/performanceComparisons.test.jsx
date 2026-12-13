import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ActiveSessionView, SessionSummaryView } from '../ActiveSessionViews.jsx';
import { PerformanceObservationDetails } from '../analysis/PerformanceTrendEvidence.jsx';
import { buildPerformanceObservations } from '../../model/performanceTrendEvidence.js';
import { sessionAwards } from '../../model/sessionAwards.js';

beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });

const config = { hand: 'L', grip: 'Micro', targetTime: 70, restTime: 20, repsPerSet: 3 };
const opening = ({ source = 'measured_force', actual = 14.2, planned = 15, duration = 70, basis = 'legacy_elapsed' } = {}) => {
  const measured = source === 'measured_force';
  const current = { status: 'ready', amps: [0, 0, 12 * Math.exp(70 / 480)], taus: [10, 30, 480],
    scale: 1, source_days: 12, duration_basis: basis };
  return {
    id: 'x', session_id: 's', date: '2026-12-01', session_started_at: '2026-12-01T10:00:00Z',
    grip: 'Micro', hand: 'L', set_num: 1, rep_num: 1, target_duration: 70, actual_time_s: duration,
    load_provenance: source, avg_force_kg: measured ? actual : null,
    manual_load_kg: source === 'nominal_setting' ? actual : null, prescribed_load_kg: planned, failure_valid: true,
    end_reason: 'muscular_failure', force_recording: { prediction_check: {
      kind: 'capacity', planned_load_kg: planned, target_s: 70, models: { current },
      comparison: measured ? { status: 'recorded', actual, current: 12, observed_s: duration }
        : { status: 'unavailable', reason: 'unmeasured_or_interrupted' },
    } },
  };
};
const observations = rep => buildPerformanceObservations([rep], ['Micro']).observations;
const awards = rep => sessionAwards({ reps: [rep], grip: 'Micro', targetTime: 70, hands: ['L'] });
const summary = rep => render(<SessionSummaryView reps={[rep]} config={config}
  unit="kg" awards={awards(rep)} onDone={() => {}} />);

test('the same opener can beat the pre-session curve and fall short of the plan', () => {
  const rep = opening();
  const [point] = observations(rep);
  expect(point.deviation).toBeCloseTo(-5.33);
  expect(point.rawExpectedForce).toBeCloseTo(12);
  summary(rep);
  expect(screen.getByText('Beat your curve')).toBeVisible();
  expect(screen.getByText(/14.2 kg for 70 s · 0.8 kg below plan · 2.2 kg above the curve/)).toBeVisible();
  render(<PerformanceObservationDetails observation={point} unit="kg" />);
  const detail = within(screen.getByRole('region', { name: 'Selected opening rep' }));
  expect(detail.getByText('Measured average force')).toBeVisible();
  expect(detail.getByText('-5.3% versus workout plan')).toBeVisible();
  expect(detail.getByText('Pre-session curve')).toBeVisible();
  expect(detail.getByText('12.0 kg (+18.3%)')).toBeVisible();
});

test.each([[10], [null]])('summary uses the entered weight even with a %s kg plan', planned => {
  const rep = opening({ source: 'nominal_setting', actual: 12, planned, duration: 65 });
  summary(rep);
  expect(screen.getByRole('group', { name: 'Top load' })).toHaveTextContent('12.0 kg');
  const table = screen.getByRole('table');
  expect(within(table).getByText('12.0 kg')).toBeVisible();
  expect(within(table).getByText('Entered')).toBeVisible();
  expect(within(table).getByText('1:05')).toBeVisible();
  expect(within(table).queryAllByText('Plan 10.0 kg')).toHaveLength(planned ? 1 : 0);
  expect(within(table).queryByText('0.0 kg')).not.toBeInTheDocument();
});

test.each([['nominal_setting', 'Entered load'], ['prescription_only', 'Accepted load']])(
  'performance details retain the source of %s holds', (source, label) => {
    const [point] = observations(opening({ source, actual: 12, planned: 10, duration: 65 }));
    expect(point.loadProvenance).toBe(source);
    render(<PerformanceObservationDetails observation={point} unit="kg" />);
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText('Plan at this duration')).toBeVisible();
    expect(screen.queryByText('Measured average force')).not.toBeInTheDocument();
  });

test('a first manual opener after device-only training can beat the plan without a curve comparison', () => {
  const rep = opening({ source: 'nominal_setting', actual: 16, duration: 90, basis: 'target_acquired' });
  expect(observations(rep)).toEqual([]);
  expect(awards(rep).map(a => a.type)).toEqual(['recommendation']);
  summary(rep);
  expect(screen.getByText(/16.0 kg for 90 s · 1.0 kg above plan/)).toBeVisible();
  expect(screen.queryByText(/above the curve|Beat your curve/)).not.toBeInTheDocument();
});

test('the countdown uses the entered override instead of repeating the lower suggested load', () => {
  const session = { config, currentRep: 0, sessionId: 'override', activeHand: 'L', refWeights: { L: 10 }, sessionReps: [] };
  const tindeq = { connected: false, targetKgRef: {}, setAutoFailCallback: jest.fn() };
  render(<ActiveSessionView session={session} unit="kg" onRepDone={jest.fn()} onAbort={jest.fn()} tindeq={tindeq} />);
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '12' } });
  fireEvent.click(screen.getByRole('button', { name: /Start Rep/ }));
  expect(screen.getByText('12.0 kg')).toBeVisible();
  expect(screen.queryByText('10.0 kg')).not.toBeInTheDocument();
});

test('a saved setting is reported as accepted and a missing load is never shown as zero', () => {
  const view = summary(opening({ source: 'prescription_only', planned: 10 }));
  expect(screen.getByRole('group', { name: 'Top load' })).toHaveTextContent('10.0 kgAccepted');
  view.unmount();
  summary(opening({ source: 'prescription_only', planned: null }));
  expect(screen.getByRole('group', { name: 'Top load' })).toHaveTextContent('—');
  expect(within(screen.getByRole('table')).queryByText('0.0 kg')).not.toBeInTheDocument();
});

test('a heavier short hold separates plan weight from target time and the duration-adjusted comparison', () => {
  const rep = opening({ source: 'nominal_setting', actual: 12, planned: 10, duration: 65 });
  summary(rep);
  expect(screen.getByText(/12.0 kg for 65 s · 2.0 kg above plan · 5 s short of target/)).toBeVisible();
  render(<PerformanceObservationDetails observation={observations(rep)[0]} unit="kg" />);
  expect(screen.getByText(/versus duration-adjusted plan/)).toBeVisible();
});

test('a separate pull clock stays distinct from time at the measured force', () => {
  const rep = opening();
  rep.force_recording.pull_duration_s = 72;
  summary(rep);
  expect(within(screen.getByRole('table')).getByText('Pull time')).toBeVisible();
  expect(screen.getByText(/14.2 kg for 70 s/)).toBeVisible();
});

test('missing curve calibration cannot manufacture a curve award from typed data', () => {
  const rep = opening({ source: 'nominal_setting', actual: 16 });
  delete rep.force_recording.prediction_check.models.current.scale;
  expect(observations(rep)).toEqual([]);
  expect(awards(rep).map(a => a.type)).not.toContain('curve');
});
