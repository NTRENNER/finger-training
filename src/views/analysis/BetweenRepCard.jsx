import React, { useMemo, useState } from 'react';
import { Card, CardTitle } from '../../ui/components.jsx';
import { fmt1, fmtDay, fmtW } from '../../ui/format.js';
import { compareRetention, retainedPerformance } from '../../model/retainedPerformance.js';
import './BetweenRepCard.css';

const seconds = n => fmt1(n) + 's';
const change = n => (n < 0 ? '−' : n > 0 ? '+' : '') + fmt1(Math.abs(n));
const weight = (kg, unit) => fmtW(kg, unit) + ' ' + unit;

function RepHistory({ current, earlier, unit }) {
  const sets = earlier ? [earlier, current] : [current];
  const count = Math.max(...sets.map(day => day.holds.length));
  return <details className="retained-detail">
    <summary>Rep by rep</summary>
    <table aria-label="Recorded holds and rest">
      <thead><tr><th scope="col">Rep</th>
        {sets.map(day => <th key={day.date} scope="col">{fmtDay(day.date)}</th>)}
      </tr></thead>
      <tbody>{Array.from({ length: count }, (_, i) => <tr key={i}>
        <th scope="row">{i+1}</th>
        {sets.map(day => {
          const hold = day.holds[i];
          return <td key={day.date}>{hold ? <>
            <b>{seconds(hold.seconds)}</b> · {weight(hold.kg, unit)}
            {i > 0 && <small>After {seconds(hold.rest)} rest</small>}
          </> : '—'}</td>;
        })}
      </tr>)}</tbody>
    </table>
    {sets.some(day => day.partial) && <p className="progress-note">Only consecutive comparable holds from the start of set 1 are shown.</p>}
    <p className="progress-note">Matches use the same hand, grip, target and recording method. Loads on reps 1 and 2 must each match within 5% and the first rests within 2s. Later totals use the same rep numbers with rests within 2s and mean loads within 5%. A retention change also requires similar first holds, within 10% or 2s, whichever is greater.</p>
  </details>;
}

function Comparison({ current, comparison, unit }) {
  if (!comparison) return <p className="progress-note">No earlier match with similar loads and rest for {fmtDay(current.date)}.</p>;
  const { earlier, similarOpener, later } = comparison;
  const [first, second] = current.holds;
  const [priorFirst, priorSecond] = earlier.holds;
  const delta = first.seconds - priorFirst.seconds;
  return <>
    <div className="progress-comparator">
      <strong>{fmtDay(current.date)} vs {fmtDay(earlier.date)}</strong>
      <span>Similar loads and rest</span>
    </div>
    <div className="progress-change">
      <div>
        <span>Rep 2 time</span>
        <strong>{change(second.seconds - priorSecond.seconds)}s</strong>
        <small>{seconds(priorSecond.seconds)} → {seconds(second.seconds)}</small>
      </div>
      {later && <div>
        <span>Reps 2–{later.last} total</span>
        <strong>{change(later.now - later.before)}s</strong>
        <small>{seconds(later.before)} → {seconds(later.now)}</small>
      </div>}
    </div>
    {later && <p className="progress-note">Mean {current.source === 'manual' ? 'load' : 'force'} on reps 2–{later.last} · {weight(later.priorMeanKg, unit)} → {weight(later.meanKg, unit)}</p>}
    <p className="retained-reading">{similarOpener
      ? <>Rep 2 retention changed by <b>{change(second.retained - priorSecond.retained)} percentage points</b> with similar opening times.</>
      : <>Your first hold was {seconds(Math.abs(delta))} {delta > 0 ? 'longer' : 'shorter'}. That changes the percentage retained, so recovery speed is hard to compare.</>}</p>
  </>;
}

// Native hold times only. Never use the ramp-adjusted curve interval here.
// Keep full history for the reference even when the visible window is short.
export function BetweenRepCard({ history, openers, latest, from, unit, color }) {
  const [date,setDate] = useState(null);
  const key = latest.seriesKey;
  const days = useMemo(() => retainedPerformance(history, openers.filter(day => day.seriesKey === key)),
    [history, openers, key]);
  const day = date || latest.date;
  const current = days.find(item => item.date === day);
  const comparison = current && compareRetention(days, current);
  const visible = days.filter(item => item.date >= from || item === current || item === comparison?.earlier);
  const maxPct = Math.max(100, ...visible.map(item => item.holds[1].retained));
  return <section className="progress-charts" aria-label="Between-rep recovery" style={{'--series':color}}>
    <Card style={{padding:'18px clamp(12px, 4vw, 22px) 10px'}}>
      <div className="progress-header">
        <CardTitle style={{margin:0}}>Between-rep recovery</CardTitle>
        <span className="progress-note">{latest.grip} · {latest.hand === 'L' ? 'Left' : 'Right'} · {latest.targetS}s target</span>
      </div>
      {visible.length > 0 && <>
        <div className="progress-note">Set 1 · Rep 2 time as a percentage of rep 1</div>
        <div className="retained-days" role="group" aria-label="Select a training day">
          <div className="retained-row" aria-hidden="true">
            <span>Date</span><span>Rep 1</span><span>Rest</span><span>Rep 2</span><span>Retained</span>
          </div>
          {visible.map(item => {
            const [a,b] = item.holds;
            return <button className="retained-row" key={item.date} type="button" aria-pressed={item === current}
              aria-label={fmtDay(item.date) + ', rep 1 ' + seconds(a.seconds) + ', rest ' + seconds(b.rest)
                + ', rep 2 ' + seconds(b.seconds) + ', retained ' + fmt1(b.retained) + '%'}
              onClick={() => setDate(item.date)}>
              <span>{fmtDay(item.date)}</span>
              <span>{seconds(a.seconds)}</span><span>{seconds(b.rest)}</span><span>{seconds(b.seconds)}</span>
              <b>{fmt1(b.retained)}%<i aria-hidden="true" style={{width:100*b.retained/maxPct + '%'}} /></b>
            </button>;
          })}
        </div>
        {comparison && comparison.earlier.date < from && <div className="progress-note">
          {fmtDay(comparison.earlier.date)} is a reference outside the selected period.
        </div>}
        <div className="progress-note">{latest.source === 'manual' ? 'Entered load' : 'Measured force'} · {latest.basis === 'target_acquired' ? 'Timed after reaching the load' : 'Recorded hold time'}</div>
      </>}
      {date && !days.some(item => item.date === latest.date) &&
        <button type="button" className="retained-latest" onClick={() => setDate(null)}>Return to {fmtDay(latest.date)}</button>}
      {current ? <>
        <div aria-live="polite"><Comparison current={current} comparison={comparison} unit={unit} /></div>
        <RepHistory current={current} earlier={comparison?.earlier} unit={unit} />
      </> : <p className="progress-note">No comparable second hold on {fmtDay(day)}. Tracking needs two consecutive holds at a similar measured or entered load with a recorded rest.</p>}
    </Card>
  </section>;
}
