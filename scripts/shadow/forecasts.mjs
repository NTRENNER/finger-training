// Scores the forecasts the app froze before each opener (force_recording.prediction_check):
// its own curve and the challenger slot, read at the duration actually held. The app's
// rules decide which records count, including its check that nothing was edited after
// the hold. Accounts stay separate and each athlete-day gets one vote. Only aggregate
// values leave this module: never an athlete key, date or record.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { summarizePredictions, PREDICTION_EXPERIMENT } from '../../src/model/predictionTracking.js';
import { ADAPTIVE_PREDICTION_EXPERIMENT } from '../../src/model/adaptivePrediction.js';
import { ZONE_KEYS } from '../../src/model/zones.js';
import { partition } from './study.mjs';
import { forceStats, athleteDays, athletes, dayMean, round } from './report.mjs';

const KEY = 'prediction_check';
const root = fileURLToPath(new URL('../../', import.meta.url));
const GRIPS = ['Micro', 'Crusher', 'Prime'];
const PRIOR_DAY_BANDS = ['5–9', '10–19', '20–49', '50+', 'unknown']; // The app's bands.

// Later-rep recovery forecasts are a separate experiment. Removing them keeps every
// count here about openers. A record's edit check never covers its own forecast.
function openerForecastsOnly(r) {
  const p = r.force_recording?.[KEY];
  if (!p || p.kind === 'capacity') return r;
  const { [KEY]: _recovery, ...recording } = r.force_recording;
  return { ...r, force_recording: recording };
}

// Forecasts record the build, not the curve version, so read the version from git.
// Builds older than the version constant are unversioned. Anything unreadable is unknown.
export function curveVersionResolver(show = sha => execFileSync('git', ['show', `${sha}:src/model/threeExp.js`],
  { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) {
  const cache = new Map();
  return sha => {
    if (typeof sha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(sha)) return 'unknown';
    if (!cache.has(sha)) {
      let version = 'unknown';
      try {
        const m = show(sha).match(/CURVE_MODEL_VERSION\s*=\s*(\d+)/);
        version = m ? 'v' + m[1] : 'unversioned';
      } catch { /* a build missing from this checkout stays unknown */ }
      cache.set(sha, version);
    }
    return cache.get(sha);
  };
}

function timingStats(rows, arms) {
  const days = athleteDays(rows);
  return { holds: rows.length, days: days.length, athletes: athletes(rows),
    ...Object.fromEntries(arms.map(k => [k, { maeSeconds: round(dayMean(days, r => Math.abs(r.time[k]))) }])) };
}

function breakdown(rows, arms, field, labels) {
  return Object.fromEntries(labels.map(k => [k, forceStats(rows.filter(r => r[field] === k), arms)]));
}

export function scoreForecasts(rows, { curveVersion = curveVersionResolver() } = {}) {
  const groups = partition(rows);
  const app = [], paired = [], appTimed = [], pairedTimed = [];
  const exclusions = {}, appCurveNotReady = {};
  const add = (counts, key) => { counts[key] = (counts[key] ?? 0) + 1; };
  let forecasts = 0;
  groups.forEach((group, athlete) => {
    const records = group.map(openerForecastsOnly);
    const seen = new Set();
    for (const r of records) {
      const p = r.force_recording?.[KEY];
      if (p?.kind !== 'capacity' || seen.has(r.id)) continue;
      seen.add(r.id);
      forecasts++;
      if (p.models?.current?.status !== 'ready') add(appCurveNotReady, p.models?.current?.reason ?? 'unavailable');
    }
    const builds = new Map(records.map(r => [r.id, r.force_recording?.[KEY]?.build]));
    const summary = summarizePredictions(records);
    for (const [k, n] of Object.entries(summary.exclusions)) exclusions[k] = (exclusions[k] ?? 0) + n;
    const label = r => ({ athlete, date: r.date, hand: r.hand,
      grip: GRIPS.includes(r.grip) ? r.grip : 'other', // Unrecognized names may identify someone.
      planned: r.domain, priorDays: r.priorDaysBand, curve: curveVersion(builds.get(r.id)) });
    for (const r of summary.observations.force) {
      app.push({ ...label(r), force: { app: r.current - r.actual, measured: r.actual } });
    }
    for (const r of summary.adaptive.observations.force) {
      if (!Number.isFinite(r.established)) { add(exclusions, 'challenger_without_established_curve'); continue; }
      paired.push({ ...label(r), force: { app: r.current - r.actual, challenger: r.candidate - r.actual,
        established: r.established - r.actual, measured: r.actual } });
    }
    // Time to failure at the planned load, only when the held load matched it (the app's rule).
    for (const r of summary.observations.plannedForce) {
      appTimed.push({ ...label(r), time: { app: r.current - r.actual } });
    }
    for (const r of summary.adaptive.observations.plannedForce) {
      pairedTimed.push({ ...label(r), time: { app: r.current - r.actual, challenger: r.candidate - r.actual } });
    }
  });
  const both = ['app', 'challenger', 'established'];
  const curves = [...new Set(app.map(r => r.curve))].sort();
  return {
    version: 1, mode: 'stored_forecasts', experiment: PREDICTION_EXPERIMENT,
    challengerExperiment: ADAPTIVE_PREDICTION_EXPERIMENT,
    athletes: groups.length, openerForecasts: forecasts, exclusions, appCurveNotReady,
    app: { ...forceStats(app, ['app']),
      priorDays: breakdown(app, ['app'], 'priorDays', PRIOR_DAY_BANDS),
      grip: breakdown(app, ['app'], 'grip', [...GRIPS, 'other']),
      planned: breakdown(app, ['app'], 'planned', ZONE_KEYS),
      curve: breakdown(app, ['app'], 'curve', curves) },
    challenger: { ...forceStats(paired, both),
      priorDays: breakdown(paired, both, 'priorDays', PRIOR_DAY_BANDS),
      grip: breakdown(paired, both, 'grip', [...GRIPS, 'other']),
      planned: breakdown(paired, both, 'planned', ZONE_KEYS) },
    timing: { app: timingStats(appTimed, ['app']), challenger: timingStats(pairedTimed, ['app', 'challenger']) },
  };
}
