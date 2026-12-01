import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AutoRepSessionView, ActiveSessionView } from '../ActiveSessionViews.jsx';
import { ForceGauge } from '../cards/LiveForceCard.jsx';

jest.mock('../cards/RepCurveChart.jsx', () => ({ RepCurveChart: () => null }));
jest.mock('../cards/RecoveryChart.jsx', () => ({ RecoveryChart: () => null }));

const config = { grip: 'Micro', hand: 'L', repsPerSet: 4, targetTime: 40, restTime: 20 };
const session = { config, currentRep: 0, sessionId: 'targets', activeHand: 'L', refWeights: { L: 20 }, sessionReps: [] };

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('the force card pairs target time with target weight, and shows neither when absent', () => {
  const view = render(<ForceGauge force={18} avg={17} peak={20} targetKg={20} unit="kg" targetTime="40s" />);
  expect(screen.getByText('Target time')).toBeInTheDocument();
  expect(screen.getByText('40s')).toBeInTheDocument();
  expect(screen.getByText('Target weight')).toBeInTheDocument();
  view.unmount();
  render(<ForceGauge force={30} avg={28} peak={31} targetKg={null} unit="kg" emphasizePeak />);
  expect(screen.queryByText('Target time')).not.toBeInTheDocument();
  expect(screen.queryByText('Target weight')).not.toBeInTheDocument();
});

test('the force card preserves its live measurement block while the signal is unavailable', () => {
  render(<ForceGauge force={null} avg={null} peak={null} targetKg={20} unit="kg" showUnavailable />);
  expect(screen.getByText('Live force · kg')).toBeInTheDocument();
  expect(screen.getByText('Average weight')).toBeInTheDocument();
  expect(screen.getAllByText('—')).toHaveLength(3);
});

test('sensor reps show target time beside target weight, and keep both through a signal drop', () => {
  let start;
  const tindeq = { targetKgRef: {}, startAutoDetect: a => { start = a; }, stopAutoDetect: jest.fn(),
    connected: true, force: 18, avgForce: 17.5, peak: 20 };
  const view = render(<AutoRepSessionView session={session} onRepDone={jest.fn()} onAbort={jest.fn()} tindeq={tindeq} unit="kg" />);
  act(() => start());
  expect(screen.getByText('Target time')).toBeInTheDocument();
  expect(screen.getByText('40s')).toBeInTheDocument();
  expect(screen.getByText('Target weight')).toBeInTheDocument();
  expect(screen.getByText('Average weight')).toBeInTheDocument();
  view.rerender(<AutoRepSessionView session={session} onRepDone={jest.fn()} onAbort={jest.fn()}
    tindeq={{ ...tindeq, signalRecovering: true }} unit="kg" />);
  expect(screen.getByText('Target weight')).toBeInTheDocument();
  expect(screen.getByText('Average weight')).toBeInTheDocument();
  expect(screen.getAllByText('—')).toHaveLength(2);
  view.rerender(<AutoRepSessionView session={session} onRepDone={jest.fn()} onAbort={jest.fn()}
    tindeq={{ ...tindeq, connected: false, reconnecting: true, signalRecovering: true }} unit="kg" />);
  // A mid-rep disconnect is flagged as recovering, so the layout holds with dashes.
  expect(screen.getByText('Target time')).toBeInTheDocument();
  expect(screen.getByText('Target weight')).toBeInTheDocument();
  expect(screen.getByText('Average weight')).toBeInTheDocument();
  expect(screen.getAllByText('—')).toHaveLength(2);
});

test('manual reps show the target time in the target row instead of a small line under the clock', () => {
  const tindeq = { connected: false, targetKgRef: {}, setAutoFailCallback: jest.fn() };
  render(<ActiveSessionView session={session} onRepDone={jest.fn()} onAbort={jest.fn()} tindeq={tindeq} unit="kg" />);
  fireEvent.click(screen.getByRole('button', { name: /Start Rep/ }));
  for (let i = 0; i < 4; i++) act(() => jest.advanceTimersByTime(1000));
  expect(screen.getByText('Target time')).toBeInTheDocument();
  expect(screen.getByText('40s')).toBeInTheDocument();
  expect(screen.queryByText(/^target:/)).not.toBeInTheDocument();
});

// Product rule: during a rep the screen shows live weight, average weight,
// time, target weight, target time, which rep it is, and from the second rep
// on the same rep's time last session. Nothing else, and nothing moves.
// eslint-disable-next-line testing-library/no-node-access
const hiddenBlocks = container => [...container.querySelectorAll('[aria-hidden="true"]')]
  .filter(el => el.style.visibility === 'hidden');

test('a running sensor rep hides Max but keeps the rep number, and reserves the last-time line', () => {
  let start;
  const tindeq = { targetKgRef: {}, startAutoDetect: a => { start = a; }, stopAutoDetect: jest.fn(),
    connected: true, force: 18, avgForce: 17.5, peak: 20 };
  const { container } = render(<AutoRepSessionView session={session} onRepDone={jest.fn()} onAbort={jest.fn()} tindeq={tindeq} unit="kg" />);
  expect(screen.getByText(/Max:/)).toBeInTheDocument();
  expect(screen.getByText('Rep 1 of 4')).toBeInTheDocument();
  expect(hiddenBlocks(container)).toHaveLength(0);

  act(() => start());
  expect(screen.queryByText(/Max:/)).not.toBeInTheDocument();
  expect(screen.getByText('Rep 1 of 4')).toBeVisible();
  // Hidden, still in the layout: the beta-hold label and rep 1's last-time line.
  expect(hiddenBlocks(container)).toHaveLength(2);
  // The interrupt control sits after the timer, so it cannot push the timer down.
  const timer = screen.getByText('Target time');
  const interrupt = screen.getByRole('button', { name: 'Rep interrupted' });
  expect(timer.compareDocumentPosition(interrupt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('a running manual rep hides Max but keeps the rep number', () => {
  const tindeq = { connected: false, targetKgRef: {}, setAutoFailCallback: jest.fn() };
  const { container } = render(<ActiveSessionView session={session} onRepDone={jest.fn()} onAbort={jest.fn()} tindeq={tindeq} unit="kg" />);
  expect(hiddenBlocks(container)).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: /Start Rep/ }));
  for (let i = 0; i < 4; i++) act(() => jest.advanceTimersByTime(1000));
  expect(screen.queryByText(/Max:/)).not.toBeInTheDocument();
  expect(screen.getByText('Rep 1 of 4')).toBeVisible();
  expect(hiddenBlocks(container)).toHaveLength(2);
});

// The previous session: rep 2 of set 1 lasted 12.5 s, rep 1 of set 2 lasted 9 s.
const previous = [
  { rep_num: 1, set_num: 1, actual_time_s: 41 }, { rep_num: 2, set_num: 1, actual_time_s: 12.5 },
  { rep_num: 1, set_num: 2, actual_time_s: 9 },
].map(r => ({ ...r, id: `prev-${r.set_num}-${r.rep_num}`, session_id: 'prev', date: '2026-11-20', grip: 'Micro',
  hand: 'L', target_duration: 40, failure_valid: true, end_reason: 'muscular_failure' }));
const sensorRep = (over, history = previous) => {
  let start;
  const tindeq = { targetKgRef: {}, startAutoDetect: a => { start = a; }, stopAutoDetect: jest.fn(),
    connected: true, force: 18, avgForce: 17.5, peak: 20 };
  render(<AutoRepSessionView session={{ ...session, ...over }} history={history}
    onRepDone={jest.fn()} onAbort={jest.fn()} tindeq={tindeq} unit="kg" />);
  act(() => start());
};

test('from rep 2, the hang shows that rep last session and turns green once passed', () => {
  sensorRep({ currentRep: 1 });
  expect(screen.getByText('Rep 2 of 4')).toBeVisible();
  const green = 'rgb(63, 185, 80)';   // theme green, #3fb950
  expect(screen.getByText('Last time 12.5s')).toBeVisible();
  expect(screen.getByText('Last time 12.5s').style.color).not.toBe(green);
  act(() => jest.advanceTimersByTime(13000));
  expect(screen.getByText('Last time 12.5s').style.color).toBe(green);
});

test('set 1 rep 1 never shows last time, because it is the pilot measurement', () => {
  sensorRep({ currentRep: 0 });
  expect(screen.getByText(/^Last time/)).not.toBeVisible();
});

test('a second set labels the set and compares with last session\'s same set', () => {
  sensorRep({ currentRep: 0, currentSet: 2, config: { ...config, plannedSets: 2 } });
  expect(screen.getByText('Set 2 · Rep 1 of 4')).toBeVisible();
  expect(screen.getByText('Last time 9.0s')).toBeVisible();
});

test('with no comparable previous session the line stays hidden', () => {
  sensorRep({ currentRep: 1 }, []);
  expect(screen.getByText(/^Last time/)).not.toBeVisible();
});
