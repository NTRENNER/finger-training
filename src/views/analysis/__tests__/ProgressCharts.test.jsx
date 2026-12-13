import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { ShortTermPerformance, LongTermPerformance } from '../ProgressCharts.jsx';
import { buildMatchedOpeners } from '../../../model/matchedOpeners.js';
import { curveProgress } from '../../../model/progressTimeline.js';

beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterAll(() => { delete global.ResizeObserver; });
const today = '2026-12-13';
const opener = (date, force, duration, hand = 'L') => ({
  date, grip: 'Crusher', hand, avg_force_kg: force, actual_time_s: duration, rep_num: 1,
  target_duration: 115, session_id: date, force_recording: { basis: 'target_acquired', acquisition_s: 1.73 },
});
const openers = buildMatchedOpeners([
  opener('2026-11-16', 28.5, 65.1), opener('2026-12-11', 29.4, 102),
  opener('2026-12-11', 26.8, 100.4, 'R'), opener('2026-11-16', 29, 63.3, 'R'),
], { throughDate: today });

test('a breakthrough and a tradeoff on different hands stay distinct', () => {
  render(<ShortTermPerformance openers={openers} today={today} unit="lbs" />);
  const card = within(screen.getByRole('region', {name:'Short-term performance'}));
  expect(card.getByText('64.8 lbs')).toBeInTheDocument();
  expect(card.getByText('62.8 lbs')).toBeInTheDocument();
  expect(card.getByText('+36.9s')).toBeInTheDocument();
  expect(card.getByText('+56.7%')).toBeInTheDocument();
  expect(card.getByText('+3.2%')).toBeInTheDocument();
  expect(card.getByText(/after reaching the load/)).toBeInTheDocument();
  fireEvent.change(card.getByRole('combobox', {name:'Opening hold'}), { target: { value: openers[1].seriesKey } });
  expect(card.queryByText('+56.7%')).not.toBeInTheDocument();
  expect(card.getByText(/No earlier match/)).toBeInTheDocument();
  expect(card.getByText('59.1 lbs')).toBeInTheDocument();
});
test('changing the window clears stale selections without dropping an older named reference', () => {
  render(<ShortTermPerformance openers={openers} today="2026-12-20" unit="kg" />);
  fireEvent.change(screen.getByRole('combobox', { name:'Recent period' }), { target: {value:'4'} });
  expect(screen.getByText(/vs Nov 16/)).toBeInTheDocument();
  expect(screen.getByText(/28.5 kg/)).toBeInTheDocument();
  expect(screen.getByText('29.4 kg')).toBeInTheDocument();
});
test('no evidence does not look like a zero change', () => {
  render(<ShortTermPerformance openers={[]} today={today} unit="kg" />);
  expect(screen.getByText(/No recorded opening holds/)).toBeInTheDocument();
  expect(screen.queryByText('0%')).not.toBeInTheDocument();
});

const dates = ['2025-10-25','2025-12-31','2026-12-11'];
const progress = curveProgress({
  baselineDate:'2025-10-20', baselineEndDate:dates[0], baselineAmps:[20,10,10], baselineMaxHoldS:110,
  dates, ampsByDate:new Map([[dates[0],[20,10,10]],[dates[1],[24,12,12]],[dates[2],[22,11,11]]]),
  maxHoldByDate:new Map([[dates[0],110],[dates[1],150],[dates[2],200]]),
},today);
test('period rings change the chart reference and the cursor selects dated estimates', () => {
  render(<LongTermPerformance rows={[{grip:'Micro',...progress}]} unit="kg" handView="L" />);
  expect(screen.getByRole('button',{name:/Micro.*All time.*\+10%/})).toHaveAttribute('aria-pressed','true');
  expect(screen.getByText(/of 5s force/)).toBeInTheDocument();
  const slider = screen.getByRole('slider',{name:'Estimate date'});
  fireEvent.change(slider, {target:{value:'0'}});
  expect(screen.getByText(/Needs longer holds/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:/Micro.*Year to date.*−8%/}));
  expect(screen.getByRole('slider',{name:'Estimate date'})).toHaveAttribute('aria-valuetext',dates[2]);
  expect(screen.getByText(/Dec 11.*vs Dec 31/)).toBeInTheDocument();
  expect(screen.getByText(/of 5s force/)).toBeInTheDocument();
});

test('newest matches on the same day follow grip and hand order even if Micro started earlier', () => {
  const micro = openers.filter(r => r.hand === 'L').map((r,i) => ({
    ...r, grip:'Micro', seriesKey:'micro-left', date:i===0?'2026-11-01':r.date,
  }));
  render(<ShortTermPerformance openers={[...micro, ...openers]} today={today} unit="lbs" />);
  expect(screen.getByRole('combobox', {name:'Opening hold'})).toHaveDisplayValue(/Crusher · Left/);
});
