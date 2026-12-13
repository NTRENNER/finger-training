import React, { useMemo, useState, useId } from 'react';
import { ChaosPredictionReview } from './ChaosPredictionReview.jsx';
import { HistoricalPredictionReview } from './HistoricalPredictionReview.jsx';
import { Card, Btn } from '../../ui/components.jsx';
import { C } from '../../ui/theme.js';
import { KG_TO_LBS } from '../../ui/format.js';
import { REVIEW_DAYS, summarizePredictions } from '../../model/predictionTracking.js';

const labels = { max_strength: 'Peak', power: 'Power', power_strength: 'Power / Strength',
  strength: 'Strength', strength_endurance: 'Strength / Endurance', endurance: 'Endurance',
  first_recorded: 'First recorded finger workout that day', after_training: 'After earlier finger training', unknown: 'Training order unknown' };

function Score({ title, score, unit, factor = 1, candidateLabel = 'Candidate' }) {
  const fmt = n => n == null ? '—' : `${(n * factor).toFixed(1)} ${unit}`;
  return <section style={{ marginTop: 20 }}>
    <h4 style={{ margin: '0 0 8px' }}>{title}</h4>
    <div style={{ color: C.muted, marginBottom: 8 }}>{score.current.days} training days · {score.current.observations} reps</div>
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', minWidth: 340, textAlign: 'left', fontSize: 14, borderCollapse: 'collapse' }}>
        <thead><tr><th scope="col">Error</th><th scope="col">Current</th>{candidateLabel && <th scope="col">{candidateLabel}</th>}</tr></thead>
        <tbody>{[['Typical', 'mae'], ['Larger misses', 'rmse'], ['Bias', 'bias']].map(([name, key]) =>
          <tr key={key}><th scope="row" style={{ fontWeight: 400, padding: '6px 4px 6px 0' }}>{name}</th>
            <td>{fmt(score.current[key])}</td>{candidateLabel && <td>{fmt(score.candidate[key])}</td>}</tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function DiagnosticBreakdowns({ report, unit, factor }) {
  const id = useId();
  const [measure, setMeasure] = useState('recovery');
  const [dimension, setDimension] = useState('rep');
  return <details style={{ marginTop: 20 }}>
    <summary style={{ cursor: 'pointer' }}>Where predictions miss</summary>
    <p style={{ color: C.muted }}>Each day has equal weight within a group. Small groups are exploratory;
      more history does not guarantee a better prediction. Positive bias means the estimate was too high.</p>
    <label htmlFor={`${id}-comparison`}>Comparison</label>
    <select id={`${id}-comparison`} style={{ display: "block", width: "100%", margin: "6px 0 12px" }} value={measure} onChange={e => setMeasure(e.target.value)}>
      <option value="force">Opening force</option>
      <option value="plannedForce">Opening hold time · planned load</option>
      <option value="adaptiveForce">Established + recent · opening force</option>
      <option value="adaptivePlanned">Established + recent · hold time</option>
      <option value="recovery">Later reps · measured rest</option>
      <option value="plannedRecovery">Later reps · updated after opener</option>
      <option value="preSessionRecovery">Later reps · before opener</option>
    </select>
    <label htmlFor={`${id}-group`}>Group by</label>
    <select id={`${id}-group`} style={{ display: "block", width: "100%", margin: "6px 0 12px" }} value={dimension} onChange={e => setDimension(e.target.value)}>
      {Object.entries({ rep: 'Rep number', domain: 'Planned domain', grip: 'Device', hand: 'Hand',
        trainingContext: 'Earlier finger training that day', restBand: 'Rest duration', basis: 'Recording method', priorDaysBand: 'Prior training days' })
        .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
    {Object.entries(report.diagnostics[measure][dimension]).map(([key, score]) =>
      <Score key={key} title={labels[key] || key} score={score} unit={['force', 'adaptiveForce'].includes(measure) ? unit : 's'}
        factor={['force', 'adaptiveForce'].includes(measure) ? factor : 1} candidateLabel={['force', 'plannedForce'].includes(measure) ? null : ['adaptiveForce', 'adaptivePlanned'].includes(measure) ? 'Established + recent' : 'Population'} />)}
    {!Object.keys(report.diagnostics[measure][dimension]).length && <p>No comparable saved forecasts in this group yet.</p>}
  </details>;
}

function PrescriptionStages({ rows, unit, factor }) {
  const fmt = x => Number.isFinite(x) ? (x * factor).toFixed(1) : '—';
  return <details style={{ marginTop: 20 }}>
    <summary style={{ cursor: 'pointer' }}>From estimated ability to planned load</summary>
    <p style={{ color: C.muted, lineHeight: 1.5 }}>Established ability and recent adjustment belong to the experimental model.
      The final planned load is the workout you actually chose, including progression and any selected fatigue adjustment.
      These are separate calculations; the experimental estimate does not set your load.</p>
    {!rows.length ? <p>No comparable saved opening forecasts yet.</p> : <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', minWidth: 580, textAlign: 'left', fontSize: 13, borderSpacing: 8 }}>
        <caption style={{ textAlign: 'left' }}>Latest 20 opening reps · {unit}</caption>
        <thead><tr>{['Workout', 'Target', 'Established', 'Recent change', 'Candidate after limits', 'Final planned']
          .map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{rows.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20).map(row =>
          <tr key={row.id}><th scope="row" style={{ fontWeight: 400 }}>{row.date} · {row.grip} · {row.hand}</th>
            <td>{row.targetSeconds}s</td><td>{fmt(row.establishedKg)}</td><td>{fmt(row.recentChangeKg)}</td>
            <td>{fmt(row.candidateBoundedKg)}</td><td>{fmt(row.finalPlannedKg)}</td></tr>)}</tbody>
      </table>
    </div>}
    <p style={{ color: C.muted, fontSize: 13 }}>Missing estimates stay blank. The download includes every saved stage.</p>
  </details>;
}

export function PredictionAccuracyCard({ history, unit = 'lbs' }) {
  const report = useMemo(() => summarizePredictions(history, { currentFreshOnly: true }), [history]);
  const factor = unit === 'lbs' ? KG_TO_LBS : 1;
  const archive = report.historicalOpeners;
  const excluded = Object.values(report.exclusions).reduce((sum, n) => sum + n, 0);
  const exportReport = () => {
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), ...report,
      all_session_scores: summarizePredictions(history),
      saved_forecasts: history.filter(r => r.force_recording?.prediction_check) }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url;
    link.download = `prediction-review-${new Date().toISOString().slice(0, 10)}.json`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <Card>
    <h3 style={{ margin: '0 0 10px' }}>Prediction accuracy</h3>
    <HistoricalPredictionReview history={history} unit={unit} />
    <p style={{ color: C.muted, lineHeight: 1.5 }}><strong>Review rule:</strong> compare opening reps,
      later-rep recovery, and Chaos target times separately. Check each grip and duration, large misses,
      training order, and new independent days. A checkpoint invites review; it never switches a model automatically.</p>
    <ChaosPredictionReview history={history} />
    <strong>Fresh opening forecasts · curve v{report.openingScope.curveVersion}</strong>
    <p style={{ color: C.muted }}>Only the first session for each grip and hand counts toward this checkpoint. Forecasts use history through the previous day. Recordings with uncertain order or curve version stay in the archive.</p>
    <div style={{ fontSize: 20, fontWeight: 700, color: report.days >= REVIEW_DAYS ? C.green : C.text }}>
      {report.days < REVIEW_DAYS ? `${report.days} of ${REVIEW_DAYS} training days` : 'Ready for a model review'}
    </div>
    <p style={{ color: C.muted, lineHeight: 1.5 }}>
      {report.days < REVIEW_DAYS
        ? 'During standard sessions, we save estimates before your reps and check them against your results. The first new-data checkpoint is after 10 days with comparable opening reps.'
        : `${report.days} days with comparable opening reps. Review checkpoint ${report.checkpoints} reached; the next is in ${report.daysToNextCheckpoint} more training days.`}
    </p>
    <div style={{ color: C.muted, fontSize: 13 }}>All grips and both hands · Each day counts once · Recommendations stay unchanged</div>
    <p style={{ fontSize: 13, color: C.muted }}>A ten-day review is descriptive. Model changes require separate prospective confirmation.</p>
    {archive.observations > 0 && <details style={{ marginTop: 12 }}>
      <summary>Historical totals · all comparable sessions</summary>
      <p>{archive.days} training days · {archive.observations} opening forecasts</p>
      <p>Includes current, older and unverified curves in this experiment, including repeat sessions. Forecast counts by version follow.</p>
      {Object.entries(archive.versions).map(([version, n]) => <div key={version}>{version} · {n}</div>)}
    </details>}
    <details style={{ marginTop: 14 }}>
      <summary style={{ cursor: 'pointer', padding: '8px 0' }}>See the comparison</summary>
      <p style={{ color: C.muted, lineHeight: 1.5 }}>The current curve already uses eligible opening reps. Its former opening-only competitor is retired because it became the same model.
        The distinct established-ability + recent-performance comparison below remains experimental. A review checks each grip and duration before any change is made.</p>
      <p style={{ color: C.muted, fontSize: 13 }}>These checks cover standard single-domain sessions. Chaos Machine (Beta) and peak tests use separate measurements.</p>
      {!report.days && <p>No comparable fresh opening reps saved for this curve yet. Recording starts with new standard sessions;
        older workouts still train the models. Each curve needs at least five prior training days.</p>}
      <Score title="Force at the time you held" score={report.force} candidateLabel={null} unit={unit} factor={factor} />
      <p style={{ color: C.muted, fontSize: 13, lineHeight: 1.5 }}>This checks the saved curves at your eventual hold duration, including valid overshoots.
        It is a comparison after the rep, not an advance prediction of its duration.</p>
      {report.days >= REVIEW_DAYS && <Score title="Most recent 10 training days" score={report.lastTenDays} candidateLabel={null} unit={unit} factor={factor} />}
      {Object.entries(report.byGrip).map(([grip, score]) => <Score key={grip} title={grip} score={score} candidateLabel={null} unit={unit} factor={factor} />)}
      <details style={{ marginTop: 16 }}><summary style={{ cursor: 'pointer' }}>By planned domain</summary>
        {Object.entries(report.byDomain).map(([domain, score]) => <Score key={domain} title={labels[domain] || domain} score={score} candidateLabel={null} unit={unit} factor={factor} />)}
        <p style={{ color: C.muted, fontSize: 13 }}>Grouped by the planned session. The review download also separates the durations actually held.</p>
      </details>
      <Score title="Advance hold-time estimates" score={report.plannedForce} candidateLabel={null} unit="s" />
      <p style={{ color: C.muted, fontSize: 13 }}>Only reps within 10% of the planned force enter this check.
        These estimates use the capacity curves; load limits and the rep ladder are separate.</p>
      <details style={{ marginTop: 16 }}>
        <summary style={{ cursor: 'pointer' }}>Established ability + recent performance</summary>
        <p style={{ color: C.muted, lineHeight: 1.5 }}>A separate background comparison tests a steadier curve
          with adjustments when several training days agree. It does not change your workout loads.</p>
        <p>{report.adaptive.days} new training days · {report.adaptive.days >= REVIEW_DAYS
          ? `Review checkpoint ${report.adaptive.checkpoints} reached`
          : `${report.adaptive.daysToNextCheckpoint} more until the first review`}</p>
        {report.adaptive.days > 0 && <>
          <Score title="Established + recent curve" score={report.adaptive.force} unit={unit} factor={factor} candidateLabel="New model" />
          <Score title="Established + recent hold-time estimates" score={report.adaptive.plannedForce} unit="s" candidateLabel="New model" />
        </>}
        <p style={{ color: C.muted, fontSize: 13 }}>Only new forecasts from this version count. Time comparisons require force
          within 5% of plan. These scores test the curves; the proposed loads and floor adjustments are saved separately
          in the download. Each grip and duration needs review before changing recommendations.</p>
      </details>
      <p style={{ color: C.muted }}>Later reps use all comparable recovery checks in this experiment, across curve versions. They do not advance the opening checkpoint.</p>
      <Score title="Between-rep recovery · approximate" score={report.recovery} unit="s" candidateLabel="Population" />
      <p style={{ color: C.muted, fontSize: 13 }}>Current recovery versus the population estimate, checked using measured rest and similar force across reps.</p>
      <Score title="Later-rep estimates updated after the opener" score={report.plannedRecovery} unit="s" candidateLabel="Population" />
      <p style={{ color: C.muted, fontSize: 13, lineHeight: 1.5 }}>These estimates already know your opening rep. This check also requires rest within 2 seconds of the plan.
        Lower error is better. Positive bias means overestimating; negative means underestimating.
        “Typical” is mean absolute error; “Larger misses” is root mean square error. A small sample cannot establish a winner.</p>
      <Score title="Later-rep estimates before the opener" score={report.preSessionRecovery} unit="s" candidateLabel="Population" />
      <p style={{ color: C.muted, fontSize: 13 }}>These use the saved capacity curve and planned rest without your opening result.
        Every preceding rep must match the planned load and rest, with a compatible recording method.
        Older records without this forecast are not reconstructed as advance predictions.</p>
      <DiagnosticBreakdowns report={report} unit={unit} factor={factor} />
      <PrescriptionStages rows={report.prescriptionStages} unit={unit} factor={factor} />
      {excluded > 0 && <p style={{ color: C.muted, fontSize: 13 }}>{excluded} saved checks are not comparable yet or were excluded.
        Interrupted reps, changed records and incomplete measurements do not count against either model. Reasons are included in the download.</p>}
      <Btn onClick={exportReport}>Download review</Btn>
      <p style={{ color: C.muted, fontSize: 13 }}>At each checkpoint, ask for a prediction review and share this download.
        It includes frozen forecasts, results and separate scores for each grip and domain.</p>
    </details>
  </Card>;
}
