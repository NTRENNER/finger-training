#!/usr/bin/env node
// Do not echo private JSON, accounts, filesystem paths or error fragments.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { observe, partition } from './study.mjs';
import { stability } from './stability.mjs';
import { report } from './report.mjs';
import { CONTROLS } from './curves.mjs';
import { scoreForecasts } from './forecasts.mjs';

const usage = 'Usage: node scripts/shadow/cli.mjs replay EXPORT [--single-athlete] [--control fixed_shape|challenger|established|unanchored|anchored_challenger] [--bounded]'
  + ' | stability EXPORT YYYY-MM-DD | forecasts EXPORT [--single-athlete]';

function main([action, file, ...args]) {
  if (!file || !['replay','stability','forecasts'].includes(action)) throw Error(usage);
  const input = JSON.parse(readFileSync(file,'utf8'));
  const rows = Array.isArray(input) ? input : input?.reps;
  if (!Array.isArray(rows) || !rows.length) throw Error(usage);
  if (action === 'replay') {
    const single = args.includes('--single-athlete'), bounded = args.includes('--bounded'), at = args.indexOf('--control');
    const control = at >= 0 ? args[at + 1] : null;
    if (args.length !== Number(single) + Number(bounded) + (at >= 0 ? 2 : 0) || (at >= 0 && !CONTROLS.includes(control))) throw Error(usage);
    if (bounded && control === 'established') throw Error(usage);
    if (single ? partition(rows).length !== 1 : !rows.every(r => r?.user_id != null)) throw Error(usage);
    const arm = control === 'fixed_shape' ? null : control;
    return report(observe(rows, { control: arm ?? undefined, bounded }), 'historical_replay', arm, bounded);
  }
  if (action === 'forecasts') {
    if (!args.length && rows.every(r => r?.user_id != null)) return scoreForecasts(rows);
    if (args.length === 1 && args[0] === '--single-athlete' && partition(rows).length === 1) return scoreForecasts(rows);
    throw Error(usage);
  }
  if (action === 'stability' && args.length === 1 && rows.every(r => r?.user_id != null)) {
    return stability(rows,args[0]);
  }
  throw Error(usage);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(main(process.argv.slice(2)),null,2));
  } catch (e) {
    console.error('Could not complete offline study. Check the export, athletes and dates.\n'+usage);
    process.exitCode = 1;
  }
}
