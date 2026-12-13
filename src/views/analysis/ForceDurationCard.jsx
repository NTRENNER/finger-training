import React from 'react';
import { ResponsiveContainer, ComposedChart, Line, Scatter, Symbols, XAxis, YAxis, Tooltip,
  CartesianGrid, ReferenceLine, ReferenceArea } from 'recharts';
import { C } from '../../ui/theme.js';
import { Card } from '../../ui/components.jsx';
import { CHART } from '../../ui/chartStyles.js';
import { GRIP_COLORS, HAND_COLORS } from '../../ui/grip-colors.js';
import { fmt1, fmtW, toDisp } from '../../ui/format.js';
import { ZONE6 } from '../../model/zones.js';

const sourceLabel = {
  measured_force: 'Measured average', nominal_setting: 'Entered load',
  prescription_only: 'Accepted plan', legacy_measured: 'Recorded average', legacy_estimate: 'Legacy load',
};

function PointDetails({ active, payload, unit }) {
  const p = payload?.find(entry => entry.payload?.source)?.payload || payload?.[0]?.payload;
  if (!active || !p) return null;
  return <div style={CHART.tooltip}>
    {p.grip} · {p.hand}{p.date && ' · ' + p.date}
    <br />{p.source ? sourceLabel[p.source] || 'Recorded load' : 'Curve estimate'} · {fmt1(p.y)} {unit} at {fmt1(p.x)} s
    {p.converted && <div>Time includes the ramp for comparison.</div>}
  </div>;
}

// History never fits or averages curves here. Both hands and every grip use
// the same hand-specific data as the filtered view. Convert units only here.
export function ForceDurationCard({ series, unit, basis, onBasisChange, handleDotClick }) {
  const split = new Set(series.map(s => s.grip)).size > 1;
  const color = s => split ? GRIP_COLORS[s.grip] || C.purple : HAND_COLORS[s.hand];
  const points = series.flatMap(s => [...s.dots, ...s.curve]);
  const end = Math.max(220, ...points.map(p => p.x)) + 10;
  const top = Math.ceil(toDisp(Math.max(...points.map(p => p.y)), unit) * 1.08);
  const display = (data, s) => data.map(p => ({
    grip: s.grip, hand: s.hand, ...p, y: toDisp(p.y, unit),
  }));
  const hasFit = series.some(s => s.curve.length > 0);
  return <Card>
    <h3 style={{ margin: '0 0 8px' }}>Force-Duration Map</h3>
    {hasFit && <div style={{ display: 'flex', gap: 8 }}>
      {['current', 'base'].map(value => <button key={value} type="button" aria-pressed={basis === value}
        onClick={() => onBasisChange(value)} style={{ padding: '8px 12px', minHeight: 44, cursor: 'pointer',
          borderRadius: 8, background: C.card, color: basis === value ? C.text : C.muted,
          border: '1px solid ' + (basis === value ? C.blue : C.border) }}>
        {value === 'current' ? 'Current curve' : 'Base fit'}
      </button>)}
    </div>}
    <p style={{ fontSize: 13, lineHeight: 1.5, color: C.muted }}>
      Dots show recorded opening holds used for each hand. Tap a dot for the session.
      {hasFit && (basis === 'current'
        ? ' Lines show the current estimate before load limits and workout adjustments.'
        : ' Lines show the fit before adjustment to the latest qualifying hold.')}
    </p>
    {series.map(s => <div key={s.grip + s.hand} style={{ fontSize: 12, lineHeight: 1.6 }}>
      <b style={{ color: color(s) }}>{s.hand === 'R' ? '┄' : '━'} {s.grip} {s.hand}</b>
      {' · '}{s.dots.length} {s.dots.length === 1 ? 'hold' : 'holds'}
      {s.ref180 == null ? ' · No fit yet' : ' · 3 min estimate ' + fmtW(s.ref180, unit) + ' ' + unit}
      {s.bounded180 != null && ' · After limits ' + fmtW(s.bounded180, unit) + ' ' + unit}
    </div>)}
    <ResponsiveContainer width="100%" height={CHART.height}>
      <ComposedChart margin={{ top: 10, right: 16, bottom: 28, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
        <XAxis type="number" dataKey="x" domain={[0, end]} tick={CHART.tick}
          label={{ value: 'Duration (s)', position: 'insideBottom', offset: -16, ...CHART.tick }} />
        <YAxis type="number" domain={[0, top]} tick={CHART.tick} unit={' ' + unit} width={62} />
        <Tooltip content={<PointDetails unit={unit} />} />
        {ZONE6.map(z => <ReferenceArea key={z.key} x1={z.min} x2={Math.min(end, z.max)}
          fill={z.color} fillOpacity={0.07} />)}
        <ReferenceLine x={180} stroke={C.muted} strokeDasharray="3 3" />
        {series.filter(s => s.curve.length).map(s => <Line key={'line' + s.grip + s.hand}
          data={display(s.curve, s)} dataKey="y" stroke={color(s)} strokeDasharray={s.hand === 'R' ? '5 3' : undefined}
          strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />)}
        {series.map(s => <Scatter key={'dots' + s.grip + s.hand} data={display(s.dots, s)} dataKey="y"
          name={s.grip + ' ' + s.hand} fill={color(s)} isAnimationActive={false}
          shape={({ cx, cy, payload: p }) => (
            <g role="button" tabIndex={0} style={{ cursor: 'pointer' }}
              aria-label={['Open session', p.date, p.grip, p.hand, sourceLabel[p.source] || 'Recorded load',
                fmt1(p.y) + ' ' + unit, fmt1(p.x) + ' s'].join(' · ')}
              onClick={() => handleDotClick(p)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  handleDotClick(p);
                }
              }}>
              <Symbols type={s.hand === 'R' ? 'diamond' : 'circle'} cx={cx} cy={cy} size={58} fill={color(s)} opacity={0.85} />
            </g>
          )} />)}
      </ComposedChart>
    </ResponsiveContainer>
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '4px 12px', marginTop: 6, fontSize: 11 }}>
      {ZONE6.map(z => <span key={z.key} style={{ color: z.color }}>
        {z.short} {z.max === Infinity ? z.min + 's+' : z.min + '–' + z.max + 's'}
      </span>)}
    </div>
  </Card>;
}
