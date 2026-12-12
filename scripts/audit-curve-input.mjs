#!/usr/bin/env node
// Accept one local JSON export. Never echo file paths, raw rows or parse
// errors containing fragments of private data.
import { readFileSync } from 'node:fs';
import { auditCurveInput } from '../src/model/curveInputAudit.js';

function main() {
  if (process.argv.length !== 3) {
    throw new Error('Usage: npm run audit:curve-input -- <single-athlete-export.json>');
  }
  let data;
  try {
    data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  } catch {
    throw new Error('Could not read a local JSON export.');
  }
  console.log(JSON.stringify(auditCurveInput(data), null, 2));
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
