#!/usr/bin/env node
// Emphasis-block pilot report for one athlete (docs/emphasis-block-protocol.md).
// Input: a JSON export, either { reps, activities, workouts } or a plain reps
// array. Exports hold personal data: keep them in scripts/data/ (ignored).
//   npm run pilot:analysis -- scripts/data/a1.json [--json] [--as-of YYYY-MM-DD]
import { readFileSync } from 'node:fs';
import { pilotReport } from '../src/model/pilotAnalysis.js';

const pc = v => v == null ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
const range = c => c?.change == null ? `—${c ? ` (${c.days} day${c.days === 1 ? '' : 's'})` : ''}`
  : `${pc(c.change)} (${pc(c.low)} to ${pc(c.high)}, ${c.n} on ${c.days} days)`;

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
  for (const [grip, hands] of Object.entries(report.yardstick.curves)) {
    lines.push(`  ${grip}: ${Object.entries(hands).map(([h, c]) => `${h} ${c.n} openers on ${c.days} days`).join(', ')}`);
  }
  lines.push('', 'Within-window trends (90% day-bootstrap range) and level relative to the fixed yardstick');
  for (const w of report.windows) {
    lines.push(`  ${w.label} (${w.start} to ${w.end})`);
    lines.push(`    short end: ${range(report.ends[w.id].short.all)}`);
    lines.push(`    long end:  ${range(report.ends[w.id].long.all)}`);
    lines.push(`    peak:      ${range(report.peaks[w.id].all)}`);
    lines.push(`    whole-curve level vs pre-pilot yardstick (openers only) · ${pc(report.balanced[w.id].change)}`);
    for (const [grip, e] of Object.entries(report.exposure[w.id])) {
      lines.push(`    ${grip}: ${e.sessions} sessions, ${e.holds} holds (${e.long_end_holds} long-end), ${Math.round(e.tut_s / 60)} min under load`);
    }
  }
  lines.push(...blockLines(report.block_comparison));
  if (report.fixed_load.length) {
    lines.push('', 'Same-load repeats (first-rep hold time):');
    for (const f of report.fixed_load) {
      lines.push(`  ${f.window} ${f.grip} ${f.hand} ${f.target_s}s @ ${f.load_kg} kg: ${f.first.t_s}s (${f.first.date}) → ${f.last.t_s}s (${f.last.date}) ${pc(f.change)}`);
    }
  }
  const { blocks, mismatched } = report.background.comparison;
  lines.push('', 'Background load, weekly means by block:');
  for (const b of blocks) {
    lines.push(`  ${b.id} (${b.weeks} weeks): ${Object.entries(b.means).map(([k, v]) => `${k} ${v ?? '—'}`).join(', ')}`);
  }
  lines.push(`  differing by more than 25%: ${mismatched.length ? mismatched.join(', ') : 'none'}`);
  const check = report.opener_rule_check;
  if (check) {
    lines.push('', `Check · post-pilot opener rules (later session ${check.rules.later_session_min_gap_h} h after the last; best rep of ${check.rules.short_rep_max_s} s or less):`);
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
  const file = process.argv.slice(2).find(arg => !arg.startsWith('--') && !/^\d{4}-\d{2}-\d{2}$/.test(arg));
  if (!file) throw new Error('Usage: npm run pilot:analysis -- /path/to/export.json [--json] [--as-of YYYY-MM-DD]');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const input = Array.isArray(data) ? { reps: data } : data;
  const asOfIndex = process.argv.indexOf('--as-of');
  if (asOfIndex > 0 && !process.argv[asOfIndex + 1]) throw new Error('Missing as-of date. Use YYYY-MM-DD.');
  if (!Array.isArray(input?.reps)) throw new Error('Expected a rep array or an object containing a reps array.');
  const report = pilotReport(input, { asOf: asOfIndex > 0 ? process.argv[asOfIndex + 1] : null });
  console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : summary(report));
} catch (error) {
  console.error(error.stack || error.message); process.exitCode = 1;
}
