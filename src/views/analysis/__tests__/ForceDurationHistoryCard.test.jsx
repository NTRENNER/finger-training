import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { ForceDurationHistoryCard } from '../ForceDurationHistoryCard.jsx';
import { manualHistoryLoad } from '../../../model/historyEntry.js';
import { buildForceDurationSeries } from '../../../model/forceDurationHistory.js';
import { fmtW } from '../../../ui/format.js';

// A measured size in jsdom lets the real Recharts marks and click events run.
jest.mock('recharts', () => {
  const { cloneElement } = require('react');
  return { ...jest.requireActual('recharts'),
    ResponsiveContainer: ({ children }) => cloneElement(children, { width: 360, height: 260 }) };
});
jest.mock('../../cards/RepCurveChart.jsx', () => ({ RepCurveChart: ({ targetWeightKg, usedWeightKg }) =>
  <span>Plan {targetWeightKg ?? 'unknown'} · Recorded {usedWeightKg}</span> }));

const rows = [20, 45, 70, 115, 160].map((seconds, index) => ({
  id: 'r' + index, session_id: 's' + index, date: '2026-12-0' + (index + 1),
  target_duration: seconds, actual_time_s: seconds, set_num: 1, rep_num: 1, grip: 'Micro', hand: 'L',
  ...manualHistoryLoad(20 - index * 2),
}));

test('plots observations and estimates with the selected units and opens an unplanned entry without a fabricated plan', () => {
  const [line] = buildForceDurationSeries(rows);
  const { rerender } = render(<ForceDurationHistoryCard history={rows} unit="lbs" />);
  expect(screen.getByText(/3 min estimate/)).toHaveTextContent('3 min estimate ' + fmtW(line.ref180, 'lbs') + ' lbs');
  expect(screen.getByText(/After limits/)).toHaveTextContent('After limits ' + fmtW(line.bounded180, 'lbs') + ' lbs');
  rerender(<ForceDurationHistoryCard history={rows} unit="kg" />);
  expect(screen.getByText(/3 min estimate/)).toHaveTextContent('3 min estimate ' + fmtW(line.ref180, 'kg') + ' kg');
  fireEvent.click(screen.getByRole('button', { name: 'Base fit' }));
  expect(screen.queryByText(/After limits/)).toBeNull();
  const dots = screen.getAllByRole('button', { name: /Open session.*Micro.*Entered load/ });
  expect(dots).toHaveLength(rows.length);
  fireEvent.click(dots[0]);
  expect(screen.getByRole('dialog')).toHaveTextContent('Plan unknown · Recorded 20');
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.keyDown(screen.getByRole('button', { name: /Open session.*18.0 kg/ }), { key: 'Enter' });
  expect(screen.getByRole('dialog')).toHaveTextContent('Plan unknown · Recorded 18');
});
