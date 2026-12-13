import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { buildMatchedOpeners } from '../../../model/matchedOpeners.js';
import { ShortTermPerformance } from '../ProgressCharts.jsx';
import { nov10, dec10 } from '../../../testHelpers/typedInLoadSessions.js';

const today = '2026-12-13';
const data = (date, times, loads, grip='Crusher', rest=22) => times.map((t,i)=>({
  date, grip, hand:'L', session_id:date, rep_num:i+1, set_num:1, actual_time_s:t,
  target_duration:115, avg_force_kg:loads[i], load_provenance:'measured_force',
  force_recording:{version:5,capacity_eligible:true,basis:'target_acquired',signal_quality:'complete'},
  rep_timing:{rest_before_s:i?rest:null,source:'device_aligned'},
}));
const before = data('2026-11-16',[65.1,37.4,26.6,20.8,22.8],[28.5,28.1,28.2,28,28]);
const after = data('2026-12-11',[102,29.9,32.6,26.3,22.5],[29.4,29.4,29.4,29.4,29.5]);
const micro = [...data('2026-11-27',[108.4,36.6,36.1,25.4,20],[10.6,10.6,10.6,10.7,10.6],'Micro'),
  ...data('2026-12-11',[114.3,38.2,35.8,32.4,32.3],[10.5,10.5,10.5,10.5,10.6],'Micro')];
const chart = (history,unit='lbs') => <ShortTermPerformance unit={unit} history={history}
  openers={buildMatchedOpeners(history,{throughDate:today})} today={today} />;
const card = () => within(screen.getByRole('region',{name:'Between-rep recovery'}));

test('retention and later time respond to the same grip selection as opening performance', () => {
  render(chart([...before,...after,...micro]));
  expect(card().getByText('29.3%')).toBeInTheDocument();
  expect(card().getByText('57.5%')).toBeInTheDocument();
  expect(card().getByText(/first hold was 36.9s longer/)).toBeInTheDocument();
  expect(card().getByText('+3.7s')).toBeInTheDocument();
  expect(card().getByText(/107.6s → 111.3s/)).toBeInTheDocument();
  expect(card().queryByText(/percentage points/)).not.toBeInTheDocument();
  expect(card().getByRole('table',{hidden:true})).toHaveTextContent('32.6s');
  const option = screen.getByRole('option',{name:/Micro · Left/});
  fireEvent.change(screen.getByRole('combobox',{name:'Opening hold'}),{target:{value:option.value}});
  expect(card().getByText('+20.6s')).toBeInTheDocument();
  expect(card().getByText(/118.1s → 138.7s/)).toBeInTheDocument();
  expect(card().getByText(/percentage points/)).toBeInTheDocument();
  expect(card().queryByText('57.5%')).not.toBeInTheDocument();
});
test('selecting a prior day never uses a future result', () => {
  render(chart([...before,...after]));
  fireEvent.click(card().getByRole('button',{name:/Nov 16/}));
  expect(card().getByText(/No earlier match/)).toBeInTheDocument();
  expect(card().queryByText('+3.7s')).not.toBeInTheDocument();
  expect(card().getByRole('table',{hidden:true})).not.toHaveTextContent('29.9s');
});
test('shows manual load as entered, missing rest as unavailable and never silently substitutes an older session', () => {
  const view = render(chart([...nov10,...dec10],'kg'));
  expect(card().getByText(/Entered load/)).toBeInTheDocument();
  expect(card().getByRole('table',{hidden:true})).toHaveTextContent('12.7 kg');
  view.rerender(chart([...before,...after.slice(0,1)]));
  expect(card().getByText(/No comparable second hold/)).toBeInTheDocument();
  expect(card().queryByText('+3.7s')).not.toBeInTheDocument();
});
test('does not count different rests as evidence and preserves the historical view', () => {
  const early = data('2026-01-01',[110,37],[29.4,29.4],'Crusher',60);
  render(chart([...early,...after]));
  expect(card().getByText(/No earlier match/)).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox',{name:'Recent period'}),{target:{value:'all'}});
  expect(card().getByRole('button',{name:/Jan 1/})).toBeInTheDocument();
  expect(card().getByText('60.0s')).toBeInTheDocument();
});
test('the matched day is labeled when the reference predates the window', () => {
  const early = data('2026-01-01',[110,37],[29.4,29.4]);
  render(chart([...early,...after]));
  expect(card().getByText(/Jan 1.*outside the selected period/)).toBeInTheDocument();
});
