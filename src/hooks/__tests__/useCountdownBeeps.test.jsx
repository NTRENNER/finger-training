import React from 'react';
import { render } from '@testing-library/react';
import { useCountdownBeeps } from '../useCountdownBeeps.js';
import { playBeep } from '../../lib/beep.js';

jest.mock('../../lib/beep.js', () => ({ playBeep: jest.fn() }));

function Clock({ remaining, active = true }) {
  useCountdownBeeps(remaining, active);
  return null;
}
// Renders the clock through a sequence of values and returns the beeps.
const play = (...steps) => {
  playBeep.mockClear();
  const props = step => (typeof step === 'number' ? { remaining: step } : step);
  const view = render(<Clock {...props(steps[0])} />);
  for (const step of steps.slice(1)) view.rerender(<Clock {...props(step)} />);
  view.unmount();
  return playBeep.mock.calls.map(([freq]) => freq);
};

test('a countdown beeps at 3, 2 and 1, the last one higher', () => {
  expect(play(5, 4, 3, 2, 1, 0)).toEqual([880, 880, 1100]);
});

test('re-rendering the same second never repeats a beep', () => {
  expect(play(4, 3, 3, 2, 2)).toEqual([880, 880]);
});

test('a clock first shown inside the last seconds waits for its next tick', () => {
  expect(play(2, 1, 0)).toEqual([1100]);
});

test('a held clock is silent, and resuming on an old value does not beep', () => {
  expect(play({ remaining: 3, active: false }, { remaining: 2, active: false },
    { remaining: 2, active: true }, { remaining: 1, active: true })).toEqual([1100]);
});

test('adding time beeps again at the new end', () => {
  expect(play(4, 3, 2, 1, 0, 60, 59, 4, 3, 2, 1, 0)).toEqual([880, 880, 1100, 880, 880, 1100]);
});

test('a throttled clock that skips seconds beeps on the ones it shows', () => {
  expect(play(10, 2, 1)).toEqual([880, 1100]);
});
