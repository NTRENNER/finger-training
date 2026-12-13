import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { AnalysisView } from '../AnalysisView.jsx';
import { recordForce } from '../../model/forceRecording.js';
import { peakMeasurementRecord } from '../../model/peakTest.js';

beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterAll(() => { delete global.ResizeObserver; });
const peak = (grip, hand, kg) => peakMeasurementRecord({
  stats: recordForce(Array.from({ length: 301 }, (_, i) => ({ ts: i * 10, kg }))),
  grip, hand, round: 0, firstHand: 'L', date: '2026-09-30', sessionId: `${grip}-${hand}`,
});
test('the active finger Analysis page exposes instantaneous peaks and honors grip and hand filters', () => {
  render(<AnalysisView history={[peak('Micro', 'L', 20), peak('Micro', 'R', 25), peak('Crusher', 'L', 40)]} unit="kg" />);
  expect(screen.getByRole('heading', { name: 'Peak force — max strength over time' })).toBeInTheDocument();
  const peakCard = screen.getByRole('region', { name: 'Peak force history' });
  expect(within(peakCard).getByText('Micro')).toBeInTheDocument();
  expect(within(peakCard).getByText('Crusher')).toBeInTheDocument();
  expect(screen.queryByText('Recovery status')).not.toBeInTheDocument();
  const curveImprovement = screen.getByText('Curve Improvement by Duration');
  const recentPerformance = screen.getByRole('heading', { name: 'Recent Performance vs Prediction' });
  const peakForce = screen.getByRole('heading', { name: 'Peak force — max strength over time' });
  expect(curveImprovement.compareDocumentPosition(recentPerformance) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(recentPerformance.compareDocumentPosition(peakForce) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText('Curve coverage')).not.toBeInTheDocument();
  expect(screen.queryByText('Recorded pulls and current curve')).not.toBeInTheDocument();
  expect(screen.queryByText('Overall curve summary')).not.toBeInTheDocument();
  expect(screen.queryByText('Training & measurements')).not.toBeInTheDocument();
  const scope = within(screen.getByRole('group', { name: 'Analysis scope' }));
  fireEvent.click(scope.getByRole('button', { name: /^Micro/ }));
  expect(within(peakCard).queryByText('Crusher')).not.toBeInTheDocument();
  fireEvent.click(scope.getByRole('button', { name: 'Left' }));
  expect(within(peakCard).getByText('20.0 kg')).toBeInTheDocument();
  expect(within(peakCard).queryByText('25.0 kg')).not.toBeInTheDocument();
});

test('Analysis keeps the same hand, units and baseline across the charts and duration card', () => {
  const history = [30, 115, 70, 30, 115, 115, 220].map((target, i) => ({
    date: '2020-04-' + (20 + i), grip: 'Crusher', hand: 'L', rep_num: 1, set_num: 1,
    target_duration: target, actual_time_s: target, avg_force_kg: 75 / Math.sqrt(target) * (1 + i/50),
  }));
  render(<AnalysisView history={history} unit="kg" bodyWeight={70} />);
  const scope = within(screen.getByRole('group', { name: 'Analysis scope' }));
  const long = within(screen.getByRole('region', { name: 'Long-term performance' }));
  const early = screen.getByRole('slider', { name: 'Crusher comparison date' });
  fireEvent.change(early, {target: {value:'0'}});
  expect(early).toHaveAttribute('aria-valuetext','2020-04-24');
  expect(long.getByRole('button', { name:/Crusher.*All time.*vs Apr 20.*Apr 24/ })).toBeEnabled();
  expect(long.getByRole('button', { name:/Crusher.*Year to date.*No comparison/ })).toBeDisabled();
  fireEvent.click(scope.getByRole('button', { name: '× BW' }));
  expect(long.getAllByText(/^[0-9.]+ × BW$/)).toHaveLength(2);
  expect(long.getByText(/use your current bodyweight of 70.0 kg/)).toBeInTheDocument();
  fireEvent.click(scope.getByRole('button', { name: 'Right' }));
  expect(screen.queryByRole('region', {name:'Long-term performance'})).not.toBeInTheDocument();
  fireEvent.click(scope.getByRole('button', { name: 'Left' }));
  expect(screen.getByRole('region', {name:'Long-term performance'})).toHaveTextContent('Left · × BW');
});

test('a single grip with only a partial baseline gets no premature global change claim', () => {
  const history = [70, 115, 70, 115].map((target, i) => ({
    date: '2020-04-' + (20 + i), grip: 'Crusher', hand: 'L', rep_num: 1, set_num: 1,
    target_duration: target, actual_time_s: target, avg_force_kg: 75 / Math.sqrt(target) * (1 + i/50),
  }));
  render(<AnalysisView history={history} unit="kg" />);
  expect(screen.queryByText('Cumulative change')).not.toBeInTheDocument();
  expect(screen.getByText('4 of 5 fresh reps')).toBeInTheDocument();
});
