import React, { useId, useMemo, useState } from 'react';
import {
  AreaChart, Area, CartesianGrid, XAxis, YAxis, ResponsiveContainer, ReferenceDot, ReferenceLine, Tooltip,
} from 'recharts';
import { Card, CardTitle } from '../../ui/components.jsx';
import { C } from '../../ui/theme.js';
import { CHART } from '../../ui/chartStyles.js';
import { GRIP_COLORS } from '../../ui/grip-colors.js';
import { fmt1, fmtDay, fmtW, toDisp } from '../../ui/format.js';
import { HistorySlider } from '../../ui/HistorySlider.jsx';
import { ZONE_REF_T } from '../../model/zones.js';
import { CardBoundary } from '../../ui/ErrorBoundary.jsx';
import { BetweenRepCard } from './BetweenRepCard.jsx';
import './ProgressCharts.css';

const style = { padding: '18px clamp(12px, 4vw, 22px)' };
const colorFor = grip => GRIP_COLORS[grip] || C.blue;
const handName = hand => ({ L: 'Left', R: 'Right', pooled: 'Pooled' }[hand]);
const signed = (n, digits = 1) => {
  const value = digits ? Number(n.toFixed(digits)) : Math.round(n);
  return (value > 0 ? '+' : value < 0 ? '−' : '') + Math.abs(value).toFixed(digits);
};
const percent = (n, digits = 1) => n == null ? '—' : signed(n, digits) + '%';
const periodLabel = { all: 'All time', year: 'Year to date' };
const baseline = period => fmtDay(period.start) + (period.end && period.end !== period.start ? ' – ' + fmtDay(period.end) : '');

function Changes({ latest, unit, outside }) {
  const { earlier, type } = latest.comparison;
  const metric = (label, delta, unitLabel, pct) => <div>
    <span>{label}</span>
    <strong>{signed(delta)}{unitLabel}</strong>
    <b>{percent(pct)}</b>
  </div>;
  return <>
    <div className="progress-comparator">
      <strong>{fmtDay(latest.date)} vs {fmtDay(earlier.date)}</strong>
      <span>{type === 'fixed_force' ? 'Similar load' : 'Similar duration'}</span>
    </div>
    {outside && <div className="progress-note">Earlier match outside this window · {fmtW(earlier.forceKg, unit)} {unit} for {fmt1(earlier.durationS)}s</div>}
    <div className="progress-change">
      {metric('Hold time', latest.durationS - earlier.durationS, 's', 100 * (latest.durationS / earlier.durationS - 1))}
      {metric(latest.source === 'manual' ? 'Entered load' : 'Average force',
        toDisp(latest.forceKg - earlier.forceKg, unit), ' ' + unit, 100 * (latest.forceKg / earlier.forceKg - 1))}
    </div>
  </>;
}

// Do not rebase the comparison when the date range changes. A prior match
// can predate the visible bars. Show both of its measurements in that case.
export function ShortTermPerformance({ openers, today, unit, history }) {
  const [weeks, setWeeks] = useState(8);
  const [chosen, setChosen] = useState(null);
  const from = weeks === 'all' ? '' : new Date(Date.parse(today) - (weeks * 7 - 1) * 86400000).toISOString().slice(0, 10);
  const series = useMemo(() => {
    const groups = new Map();
    for (const row of openers) {
      if (row.date < from || row.date > today) continue;
      if (!groups.has(row.seriesKey)) groups.set(row.seriesKey, []);
      groups.get(row.seriesKey).push(row);
    }
    return [...groups.values()].sort((a, b) => b.at(-1).date.localeCompare(a.at(-1).date)
      || Number(!!b.at(-1).comparison) - Number(!!a.at(-1).comparison)
      || a[0].grip.localeCompare(b[0].grip) || a[0].hand.localeCompare(b[0].hand));
  }, [openers, from, today]);
  const selected = series.find(items => items[0].seriesKey === chosen) || series[0];
  const latest = selected?.at(-1);
  const maxTime = latest && Math.max(...selected.map(item => item.durationS));
  const label = item => [item.grip, handName(item.hand), item.targetS + 's target', fmtDay(item.date)].join(' · ');
  return <>
  <section className="progress-charts" aria-label="Short-term performance">
    <Card style={style}>
      <div className="progress-header">
        <CardTitle style={{margin:0}}>Short-term performance</CardTitle>
        <select aria-label="Recent period" value={weeks} onChange={e => setWeeks(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
          {[4,8,12].map(n => <option value={n} key={n}>Last {n} weeks</option>)}
          <option value="all">All dates</option>
        </select>
      </div>
      {latest ? <div style={{'--series':colorFor(latest.grip)}}>
        <select className="opener-select" aria-label="Opening hold" value={latest.seriesKey}
          onChange={e => setChosen(e.target.value)}>
          {series.map(items => <option key={items[0].seriesKey} value={items[0].seriesKey}>{label(items.at(-1))}</option>)}
        </select>
        <div className="progress-note">Opening holds · {latest.source === 'manual' ? 'Manually entered loads'
          : latest.basis === 'target_acquired' ? 'Time after reaching the load' : 'Elapsed pull time'}</div>
        <div className="opener-bars" role="group" aria-label="Opening duration and load by day">
          {selected.map(item => <div key={item.date} className="opener-bar"
            data-match={item.date === latest.comparison?.earlier.date || undefined}>
            <span>{fmtDay(item.date)}</span>
            <div aria-hidden="true"><i style={{width: 100 * item.durationS / maxTime + '%'}} /></div>
            <strong>{fmt1(item.durationS)}s</strong>
            <span>{fmtW(item.forceKg, unit)} {unit}</span>
          </div>)}
        </div>
        <div aria-live="polite">{latest.comparison
          ? <Changes latest={latest} unit={unit} outside={latest.comparison.earlier.date < from} />
          : <p className="progress-note">No earlier match at a similar load or duration for this hand and target.</p>}
        </div>
      </div> : <p className="progress-note">No recorded opening holds with a measured or entered load in this period.</p>}
    </Card>
  </section>
  {latest && history && <CardBoundary name="Between-rep recovery">
    <BetweenRepCard key={latest.seriesKey + latest.date + weeks} history={history}
      openers={openers} latest={latest} from={from} unit={unit} color={colorFor(latest.grip)} />
  </CardBoundary>}
  </>;
}

function Ring({ grip, period, data, active, onClick }) {
  const change = data.percent;
  const value = percent(change, 0);
  const color = change < 0 ? C.red : colorFor(grip);
  return <button className="progress-ring" type="button" disabled={change == null} onClick={onClick}
    aria-pressed={active} aria-label={[grip, periodLabel[period], change == null ? 'No comparison' :
      value + ' vs ' + baseline(data)].join(' · ')}>
    <span>
      <svg viewBox="0 0 80 80" aria-hidden="true" fill="none" strokeWidth="6">
        <circle cx="40" cy="40" r="35" stroke={C.border} />
        {!!change && <circle cx="40" cy="40" r="35" pathLength="100" stroke={color}
          strokeDasharray={Math.min(Math.abs(change), 100) + ' 100'} strokeLinecap="round"
          transform={change < 0 ? 'rotate(-90 40 40) translate(80 0) scale(-1 1)' : 'rotate(-90 40 40)'} />}
      </svg>
      <b style={{fontSize:value.length > 5 ? 12 : undefined}}>{value}</b>
    </span>
    <small>{change == null ? 'No comparison' : 'vs ' + baseline(data)}</small>
  </button>;
}

const axisDate = stamp => fmtDay(new Date(stamp).toISOString().slice(0,10));
function CurveTimeline({ grip, data, unit, normalizeOn }) {
  const [date, setDate] = useState(null);
  const gradient = useId().replace(/[^a-zA-Z0-9]/g, '') + '-progress';
  const { points } = data;
  const current = points.find(item => item.date === date) || points.at(-1);
  const color = colorFor(grip);
  const force = value => value == null ? '—' : normalizeOn ? value.toFixed(2) + ' × BW' : fmtW(value, unit) + ' ' + unit;
  const ratio = current.strength > 0 && current.endurance > 0 ? 100 * current.endurance / current.strength : null;
  const stamps = points.map(item => item.timestamp);
  return <div className="curve-timeline">
    <div className="progress-comparator" aria-live="polite">
      <strong style={{color}}>{grip} · {percent(current.percent)}</strong>
      <span>{fmtDay(current.date)} vs {baseline(data)}</span>
    </div>
    <div className="progress-note">Cumulative change across {data.support.length} supported {data.support.length === 1 ? 'duration' : 'durations'}</div>
    <div role="group" aria-label={grip + ' cumulative curve change over time'}>
      <ResponsiveContainer width="100%" height={168}>
        <AreaChart data={points} margin={{top:12,right:10,bottom:0,left:0}}
          onClick={state => {
            const item = points[state?.activeTooltipIndex];
            if (item) setDate(item.date);
          }}>
          <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity=".26" />
            <stop offset="100%" stopColor={color} stopOpacity=".02" />
          </linearGradient></defs>
          <CartesianGrid stroke={C.border} vertical={false} strokeDasharray="3 4" />
          <XAxis dataKey="timestamp" type="number" scale="time" domain={['dataMin','dataMax']}
            ticks={stamps} tick={CHART.tick} tickFormatter={axisDate} interval="preserveStartEnd" minTickGap={22} />
          <YAxis tick={CHART.tick} width={48} axisLine={false} tickLine={false} tickCount={5}
            domain={([lo,hi]) => [Math.min(-1,Math.floor(lo)),Math.max(1,Math.ceil(hi))]}
            tickFormatter={v => Number(v.toFixed(1)) + '%'} />
          <ReferenceLine y={0} stroke={C.muted} strokeDasharray="4 4" />
          <Tooltip labelFormatter={axisDate} formatter={v => [percent(v),'Change']} contentStyle={CHART.tooltip} />
          <Area type="linear" dataKey="percent" stroke={color} strokeWidth={2.5} fill={'url(#' + gradient + ')'}
            isAnimationActive={false} dot={false} />
          <ReferenceDot x={current.timestamp} y={current.percent} fill={color} stroke={C.text} r={4} isFront />
        </AreaChart>
      </ResponsiveContainer>
      <HistorySlider max={points.length - 1} end={points.indexOf(current)} endLabel="Estimate date"
        endText={current.date} onEndChange={index => setDate(points[index].date)} color={color} />
    </div>
    <div className="progress-comparator">
      <strong>Estimated force</strong><span>{fmtDay(current.date)}</span>
    </div>
    <div className="progress-estimates">
      <div><span>Strength · {ZONE_REF_T.max_strength}s</span><strong>{force(current.strength)}</strong></div>
      <div><span>Endurance · {ZONE_REF_T.endurance}s</span><strong>{force(current.endurance)}</strong>
        <small>{ratio == null ? 'Needs longer holds' : Math.round(ratio) + '% of 5s force'}</small>
      </div>
    </div>
  </div>;
}

export function LongTermPerformance({ rows, unit, normalizeOn, handView, fallbackWeight }) {
  const [choice, setChoice] = useState(null);
  const chosen = rows.find(item => item.grip === choice?.grip && item[choice.period].percent != null);
  const period = chosen ? choice.period : 'all';
  const selected = chosen || rows.find(item => item.all.percent != null);
  return <section className="progress-charts" aria-label="Long-term performance">
    <Card style={style}>
      <div className="progress-header">
        <CardTitle style={{margin:0}}>Long-term performance</CardTitle>
        <span className="progress-note">{handName(handView)} · {normalizeOn ? '× BW' : 'Absolute'}</span>
      </div>
      {normalizeOn && fallbackWeight && <p className="progress-note">Dates before your first weigh-in use your current bodyweight of {fmtW(fallbackWeight, unit)} {unit}.</p>}
      <div className="progress-grid">
        <span>Curve change</span><span>All time</span><span>Year to date</span>
        {rows.map(item => <React.Fragment key={item.grip}>
          <div className="progress-name" style={{color:colorFor(item.grip)}}>{item.grip}
            <small>{item.all.points.length ? 'Through ' + fmtDay(item.all.points.at(-1).date) : 'Building baseline'}</small>
          </div>
          {['all','year'].map(p => <Ring key={p} grip={item.grip} period={p} data={item[p]}
            active={item === selected && period === p} onClick={() => setChoice({grip:item.grip, period:p})} />)}
        </React.Fragment>)}
      </div>
      {selected ? <CurveTimeline key={selected.grip + period + handView} data={selected[period]}
        grip={selected.grip} unit={unit} normalizeOn={normalizeOn} />
        : <p className="progress-note">A complete baseline and a later opening hold are needed to compare estimates.</p>}
    </Card>
  </section>;
}
