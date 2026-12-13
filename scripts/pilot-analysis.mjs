#!/usr/bin/env node
// Emphasis-block pilot report for one athlete (docs/emphasis-block-protocol.md).
// Input: a JSON export, either { reps, activities, workouts } or a plain reps
// array. Exports hold personal data: keep them in scripts/data/ (ignored).
//   npm run pilot:analysis -- scripts/data/a1.json [--json] [--as-of YYYY-MM-DD] [--yardstick archived.json]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pilotReport } from '../src/model/pilotAnalysis.js';

const pc = v => v == null ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
const range = c => {
  if (!c.days) return '— (0 days)';
  const span = `${c.days} day${c.days === 1 ? '' : 's'} observed from ${c.observed_from} to ${c.observed_to}`;
  return c.change == null ? `— (${span})` : `${pc(c.change)} (${pc(c.low)} to ${pc(c.high)}, ${c.n} on ${span})`;
};

function decisionLines(d) {
  if (!d.sessions) return [];
  const versions = Object.entries(d.versions).map(([key, counts]) => key + ' ' +
    Object.entries(counts).map(([v, n]) => `${v === 'unknown' ? v : 'v' + v} × ${n}`).join(', '));
  return [`    ${d.sessions} sessions on ${d.grip_days} grip-days · ${d.overrides} recorded overrides`
    + ` · ${d.ladder_floor_sessions} ladder floors · ${d.missing_decisions} missing decisions`,
  '    ' + versions.join(' · ')];
}

function blockLines(comparison) {
  const lines = ['', 'Exploratory whole-curve comparison with the preceding period',
    'Results compare window estimates for matched hands, weighted equally. Open blocks remain pending.',
    'The peak check adds the mean of daily warm-up maxima at T=0. A dash means insufficient paired data.'];
  const estimate = value => value.change == null ? '—' : pc(value.change) + ' (' + value.hands.join('+') + ')';
  for (const [id, block] of Object.entries(comparison.blocks)) {
    const { before, during, status } = block;
    if (status !== 'closed') {
      lines.push('  ' + id + ' · ' + (status === 'upcoming' ? 'upcoming' : 'in progress') + ' · pending');
      continue;
    }
    lines.push(`  ${id} · ${during.start} to ${during.end} versus ${before.start} to ${before.end}`);
    for (const [grip, entry] of Object.entries(block.by_grip)) {
      const notes = Object.entries(entry.hands).map(([h, row]) => {
        const a = row.before, b = row.during;
        return `${h} ${a.opener_days}→${b.opener_days} opener days, ${a.peak_days}→${b.peak_days} peak days`
          + (row.reason ? ` (${row.reason.replaceAll('_', ' ')})` : '');
      });
      lines.push(`    ${grip} · openers ${estimate(entry.openers)} · including peaks ${estimate(entry.with_peaks)}`,
        '      ' + notes.join(' · '));
    }
  }
  return lines;
}

function summary(report) {
  const lines = [`Pilot ${report.pilot} · data to ${report.as_of} · analysis v${report.version}`, ''];
  lines.push(`Yardstick · fresh openers before ${report.yardstick.cutoff} · protocol curve v${report.yardstick.protocol_curve_version} · current code v${report.yardstick.curve_version}`);
  lines.push(`Eligibility from ${report.yardstick.eligibility_revision} · archived coefficients `
    + (report.yardstick.archive === 'verified' ? 'verified' : 'not supplied · unverified'));
  if (report.yardstick.uncertain_hand_days) {
    lines.push(`  Check start times. Uncertain session order excluded possible openers on ${report.yardstick.uncertain_hand_days} grip and hand days.`);
  }
  for (const [grip, hands] of Object.entries(report.yardstick.curves)) {
    lines.push(`  ${grip}: ${Object.entries(hands).map(([h, c]) => `${h} ${c.n} openers on ${c.days} days`).join(', ')}`);
  }
  lines.push('', 'Within-window trends (90% day-bootstrap range) and level relative to the fixed yardstick',
    'Short and long trends track opener force relative to the pre-pilot curve. Open windows remain pending.');
  for (const w of report.windows) {
    lines.push(`  ${w.label} (${w.start} to ${w.end}) · ${w.status.replaceAll('_', ' ')}`);
    if (w.status === 'upcoming') continue;
    lines.push(`    short end · ${range(report.ends[w.id].short.all)}`);
    lines.push(`    long end · ${range(report.ends[w.id].long.all)}`);
    lines.push(`    warm-up peak · ${range(report.peaks[w.id].all)}`);
    lines.push(`    whole-curve level vs pre-pilot yardstick (openers only) · ${pc(report.balanced[w.id].change)}`);
    lines.push(...decisionLines(report.decisions[w.id]));
    for (const [grip, e] of Object.entries(report.exposure[w.id])) {
      lines.push(`    ${grip} · ${e.sessions} sessions on ${e.grip_days} grip-days, ${e.holds} holds (${e.long_end_holds} long-end), ${Math.round(e.tut_s / 60)} min under load`);
    }
  }
  lines.push(...blockLines(report.block_comparison));
  if (report.repeated_prescriptions.length) {
    lines.push('', 'Repeated prescriptions · last vs first opener hold time',
      `A measured match requires forces within ${100 * report.matched_force_tolerance}% of the plan and each other, the same setup and no recorded override.`);
    const describe = row => `${row.date} · ${row.t_s}s · ` + (row.measured_kg == null ? 'unmeasured' : `${row.measured_kg} kg measured`)
      + (row.overridden ? ' · override' : row.overridden == null ? ' · override unknown' : '');
    for (const f of report.repeated_prescriptions) {
      lines.push(`  ${f.window} ${f.grip} ${f.hand} ${f.target_s}s @ ${f.load_kg} kg planned · ${f.matched_force ? 'measured match' : 'prescription only'}`,
        `    ${describe(f.first)} → ${describe(f.last)} · ${pc(f.change)} time`);
    }
  }
  const { blocks, mismatched } = report.background.comparison;
  lines.push('', 'Background load · complete Monday–Sunday weeks only');
  for (const b of blocks) {
    lines.push(`  ${b.id} (${b.weeks} complete weeks) · ${Object.entries(b.means).map(([k, v]) => `${k} ${v ?? '—'}`).join(', ')}`);
  }
  lines.push(blocks.filter(b => b.weeks).length < 2 ? '  Waiting for complete weeks in at least two blocks.'
    : `  Weekly means differing by more than 25% between blocks · ${mismatched.length ? mismatched.join(', ') : 'none'}`);
  const check = report.opener_rule_check;
  if (check) {
    lines.push('', `Check · post-pilot opener rules (later session ${check.rules.later_session_min_gap_h} h after the last, best rep of ${check.rules.short_rep_max_s} s or less)`);
    for (const w of report.windows) {
      const changed = check.changed.filter(c => c.date >= w.start && c.date <= w.end).length;
      if (!changed && check.ends[w.id].short.all.change == null && check.ends[w.id].long.all.change == null) continue;
      lines.push(`  ${w.label}: short ${range(check.ends[w.id].short.all)} · long ${range(check.ends[w.id].long.all)}`
        + ` · level vs yardstick ${pc(check.balanced[w.id].change)} · ${changed} point${changed === 1 ? '' : 's'} changed`);
    }
    for (const c of check.changed) lines.push(`    ${c.date} ${c.grip} ${c.hand} ${c.rule}: ${c.t_s}s @ ${c.load_kg} kg (${pc(c.pct)} vs yardstick)`);
  }
  return lines.join('\n');
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { json: { type: 'boolean' }, 'as-of': { type: 'string' }, yardstick: { type: 'string' } } });
  if (positionals.length !== 1) throw new Error('Run npm run pilot:analysis -- /path/to/export.json [--json] [--as-of YYYY-MM-DD] [--yardstick archived.json]');
  const data = JSON.parse(readFileSync(positionals[0], 'utf8'));
  const input = Array.isArray(data) ? { reps: data } : data;
  if (!Array.isArray(input?.reps)) throw new Error('Expected a rep array or an object containing a reps array.');
  const archive = values.yardstick === undefined ? undefined : JSON.parse(readFileSync(values.yardstick, 'utf8'));
  const report = pilotReport(input, { asOf: values['as-of'], archivedYardstick: archive?.yardstick ?? archive });
  console.log(values.json ? JSON.stringify(report, null, 2) : summary(report));
} catch (error) {
  console.error(error.stack || error.message); process.exitCode = 1;
}
