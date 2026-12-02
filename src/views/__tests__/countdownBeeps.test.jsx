import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { RestView, SwitchHandsView, BetweenSetRestView, ActiveSessionView, AutoRepSessionView } from '../ActiveSessionViews.jsx';
import { WarmupView } from '../WarmupView.jsx';
import { PeakTestView } from '../PeakTestView.jsx';
import { PotentiationPullView } from '../PotentiationPullView.jsx';
import { PEAK_ROUND_REST_S } from '../../model/peakTest.js';
import { generateWarmupProtocol } from '../../model/warmup.js';
import { playBeep } from '../../lib/beep.js';

jest.mock('../../lib/beep.js', () => ({ playBeep: jest.fn() }));
jest.mock('../../model/warmup.js', () => ({ generateWarmupProtocol: jest.fn() }));
jest.mock('../cards/RepCurveChart.jsx', () => ({ RepCurveChart: () => null }));
jest.mock('../cards/RecoveryChart.jsx', () => ({ RecoveryChart: () => null }));

// Every countdown that ends in a pull gives the same 3-2-1: two beeps, then
// a higher one. Each beep is recorded with the second it sounded at.
const COUNTDOWN = [880, 880, 1100];
let t0;
let beeps;
beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  t0 = Date.now();
  beeps = [];
  playBeep.mockReset();
  playBeep.mockImplementation((freq, duration) => beeps.push({ at: Math.round((Date.now() - t0) / 1000), freq, duration }));
});
afterEach(() => jest.useRealTimers());

const run = (ms, step = 250) => { for (let t = 0; t < ms; t += step) act(() => jest.advanceTimersByTime(step)); };
const freqs = () => beeps.map(b => b.freq);
const seconds = () => beeps.map(b => b.at);

test('the rest between reps beeps at 3, 2 and 1 seconds left', () => {
  const onRestDone = jest.fn();
  render(<RestView lastRep={{ actualTime: 30, targetTime: 40, restStartedAtMs: t0 }} restSeconds={20}
    onRestDone={onRestDone} repNum={1} repsPerSet={4} unit="lbs" />);
  run(21000);
  expect(seconds()).toEqual([17, 18, 19]);
  expect(freqs()).toEqual(COUNTDOWN);
  expect(onRestDone).toHaveBeenCalledTimes(1);
});

test('switching hands beeps in the last three of its ten seconds', () => {
  const onReady = jest.fn();
  render(<SwitchHandsView activeHand="R" onReady={onReady} unit="lbs" />);
  run(10500);
  expect(seconds()).toEqual([7, 8, 9]);
  expect(freqs()).toEqual(COUNTDOWN);
  expect(onReady).toHaveBeenCalledTimes(1);
});

test('the rest between sets beeps at its end, again after another minute, and never starts the set', () => {
  const onReady = jest.fn();
  render(<BetweenSetRestView startedAtMs={t0} restSeconds={300} setNumber={2} fullSetBreak
    onReady={onReady} onFinish={jest.fn()} />);
  run(300000, 1000);
  expect(seconds()).toEqual([297, 298, 299]);
  fireEvent.click(screen.getByRole('button', { name: 'Rest another minute' }));
  run(60000, 1000);
  expect(seconds()).toEqual([297, 298, 299, 357, 358, 359]);
  expect(freqs()).toEqual([...COUNTDOWN, ...COUNTDOWN]);
  expect(onReady).not.toHaveBeenCalled();
});

const repConfig = { grip: 'Micro', hand: 'L', repsPerSet: 4, targetTime: 40, restTime: 20 };
const repSession = { config: repConfig, currentRep: 0, sessionId: 'beeps', activeHand: 'L', refWeights: { L: 20 }, sessionReps: [] };

test('without the Tindeq, Start Rep counts 3-2-1 aloud and a longer, higher GO starts the clock', () => {
  const tindeq = { connected: false, targetKgRef: {}, setAutoFailCallback: jest.fn() };
  render(<ActiveSessionView session={repSession} onRepDone={jest.fn()} onAbort={jest.fn()} tindeq={tindeq} unit="kg" />);
  expect(beeps).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: /Start Rep/ }));
  run(3000, 1000);
  expect(beeps).toEqual([
    { at: 0, freq: 880, duration: 0.12 }, { at: 1, freq: 880, duration: 0.12 },
    { at: 2, freq: 880, duration: 0.12 }, { at: 3, freq: 1320, duration: 0.4 },
  ]);
  expect(screen.getByText('Target time')).toBeInTheDocument();   // the rep clock is running
  run(20000, 1000);
  expect(beeps).toHaveLength(4);                                   // the hang itself is silent
});

test('with the Tindeq the rep starts on the pull, with no countdown and no beep', () => {
  let start;
  const tindeq = { targetKgRef: {}, startAutoDetect: a => { start = a; }, stopAutoDetect: jest.fn(),
    connected: true, force: 18, avgForce: 17.5, peak: 20 };
  render(<AutoRepSessionView session={repSession} onRepDone={jest.fn()} onAbort={jest.fn()} tindeq={tindeq} unit="kg" />);
  act(() => start());
  run(10000, 1000);
  expect(beeps).toEqual([]);
});

const hang = (id, restAfterSec) => ({ id, grip: 'Crusher', targetLoadKg: 20, type: 'hang', targetSec: 2,
  restAfterSec, title: 'Two-Handed Crusher', intensityLabel: id });

test('a warm-up rest beeps before the next hang, and the hang itself is silent', () => {
  generateWarmupProtocol.mockReturnValue({ ok: true, bodyWeightLbs: 160, availablePeakGrips: [],
    steps: [hang('Easy hold', 5), hang('Moderate hold', 5)] });
  render(<WarmupView visible history={[]} bodyWeightKg={73} tindeq={{ connected: false }}
    unit="kg" onClose={jest.fn()} addReps={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Start', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Start pull' }));
  run(2200, 200);
  expect(screen.getByRole('timer', { name: 'Rest' })).toBeInTheDocument();
  expect(beeps).toEqual([]);
  run(5200, 200);
  expect(screen.queryByRole('timer', { name: 'Rest' })).not.toBeInTheDocument();
  expect(freqs()).toEqual(COUNTDOWN);
});

const sensor = () => {
  const callbacks = {};
  return { callbacks, tindeq: { connected: true, targetKgRef: { current: null }, force: 0, avgForce: 0, peak: 0,
    startAutoDetect: (start, end) => { callbacks.start = start; callbacks.end = end; },
    stopAutoDetect: jest.fn(), endRepAndRequireRelease: jest.fn() } };
};

test('the short rest between same-hand potentiation pulls beeps before the next pull', () => {
  const { callbacks, tindeq } = sensor();
  render(<PotentiationPullView grip="Crusher" targetLoadKg={30} repsPerHand={2} restSec={10}
    tindeq={tindeq} addReps={jest.fn()} onClose={jest.fn()} />);
  act(() => callbacks.start());
  act(() => callbacks.end({ actualTime: 0.8, peakForce: 31, forceRecording: {},
    potentiationRfd: { version: 1, valid: true, rfd_200_kg_s: 120, peak_kg: 31 } }));
  expect(screen.getByRole('timer', { name: 'Potentiation rest' })).toBeInTheDocument();
  run(10100, 100);
  expect(screen.queryByRole('timer', { name: 'Potentiation rest' })).not.toBeInTheDocument();
  expect(freqs()).toEqual(COUNTDOWN);
});

test('the rest between peak-test rounds beeps before the next round', () => {
  const { callbacks, tindeq } = sensor();
  render(<PeakTestView grip="Micro" hand="L" history={[]} tindeq={tindeq} addReps={jest.fn()} onClose={jest.fn()} />);
  act(() => callbacks.start());
  act(() => callbacks.end({ actualTime: 2, avgForce: 29, peakForce: 30, failureValid: true, endReason: 'release' }));
  expect(screen.getByRole('timer', { name: 'Rest' })).toBeInTheDocument();
  run(PEAK_ROUND_REST_S * 1000 + 100);
  expect(screen.queryByRole('timer', { name: 'Rest' })).not.toBeInTheDocument();
  expect(freqs()).toEqual(COUNTDOWN);
});
