import { weekKey } from "../lib/climbing-grades.js";
import { trainingWorkOf } from "../lib/trainingPattern.js";
import { effectiveLoad } from "./load.js";
import { isPeakMeasurement } from "./peakTest.js";

const EXCLUDED_PROTOCOLS = new Set(["peak_test", "warmup_potentiation"]);

function addDays(ymd, days) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function protocolId(rep) {
  return rep?.force_recording?.session_protocol?.id || null;
}

export function fingerRepWork(rep) {
  if (!rep?.date || isPeakMeasurement(rep) || EXCLUDED_PROTOCOLS.has(protocolId(rep))) return null;
  if (rep.force_recording?.redo_attempts?.length) {
    // The parent activity can already contain all attempts. Follow Training
    // Pattern's per-attempt accounting, including any time with unknown load.
    const work = trainingWorkOf(rep);
    return work.workSeconds > 0
      ? { tutS: work.workSeconds, volumeKgS: work.measuredKgS + work.estimatedKgS }
      : null;
  }
  const tutS = Number(rep.actual_time_s);
  const load = effectiveLoad(rep);
  return Number.isFinite(tutS) && tutS > 0 && load > 0 ? { tutS, volumeKgS: load * tutS } : null;
}

export function isFingerTrainingLoadRep(rep) {
  return fingerRepWork(rep) !== null;
}

export function buildFingerTrainingLoad(history = [], {
  grips = [],
  hand = "pooled",
  weeks = null,
  throughDate = null,
} = {}) {
  const gripSet = new Set((grips || []).filter(Boolean));
  const scoped = [];
  for (const rep of history || []) {
    if (!rep || (gripSet.size && !gripSet.has(rep.grip)) || (hand !== "pooled" && rep.hand !== hand)) continue;
    const work = fingerRepWork(rep);
    if (work) scoped.push({ ...work, date: rep.date, sessionId: rep.session_id || rep.sessionId });
  }

  if (!scoped.length) return null;

  const endDate = throughDate || scoped.reduce((latest, rep) => rep.date > latest ? rep.date : latest, "");
  const eligible = scoped.filter(rep => rep.date <= endDate);
  if (!eligible.length) return null;
  const endWeek = weekKey(endDate);
  const firstWeek = weekKey(eligible.reduce((earliest, rep) => rep.date < earliest ? rep.date : earliest, eligible[0].date));
  const requestedWeeks = weeks == null ? null : Math.max(1, Math.floor(Number(weeks) || 1));
  const allWeeks = Math.round((new Date(`${endWeek}T00:00:00Z`) - new Date(`${firstWeek}T00:00:00Z`)) / (7 * 86400000)) + 1;
  const count = requestedWeeks || Math.max(1, allWeeks);
  const startWeek = requestedWeeks ? addDays(endWeek, -(count - 1) * 7) : firstWeek;
  const rows = Array.from({ length: count }, (_, index) => {
    const week = addDays(startWeek, index * 7);
    return { week, tutS: 0, volumeKgS: 0, sessions: new Set() };
  });
  const byWeek = new Map(rows.map(row => [row.week, row]));

  for (const rep of eligible) {
    const row = byWeek.get(weekKey(rep.date));
    if (!row) continue;
    row.tutS += rep.tutS;
    row.volumeKgS += rep.volumeKgS;
    row.sessions.add(rep.sessionId || `${rep.date}|legacy`);
  }

  const normalized = rows.map(row => ({
    week: row.week,
    tutS: row.tutS,
    volumeKgS: row.volumeKgS,
    sessions: row.sessions.size,
  }));
  const completed = normalized.slice(Math.max(0, normalized.length - 5), -1);
  const divisor = completed.length || 1;

  return {
    rows: normalized,
    currentWeek: endWeek,
    reference: {
      weeks: completed.length,
      tutS: completed.reduce((total, row) => total + row.tutS, 0) / divisor,
      volumeKgS: completed.reduce((total, row) => total + row.volumeKgS, 0) / divisor,
    },
  };
}
