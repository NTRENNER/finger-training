import React from 'react';
import { C } from '../../ui/theme.js';
import { evidenceLabel } from '../../model/forceRecording.js';
import { isPeakMeasurement, isValidPeakMeasurement } from '../../model/peakTest.js';

// Keep measurement provenance available without crowding the rep's result.
// A Peak Test pull is never a failure hold (failure_valid is false by
// design), so only an invalid pull reads as interrupted.
export function RepResultDetails({ rep, children }) {
  const interrupted = isPeakMeasurement(rep) ? !isValidPeakMeasurement(rep)
    : rep.failure_valid === false
      || rep.force_recording?.duration_basis === 'elapsed_activity_estimate';
  const releaseUncertain = rep.force_recording?.recording_stop_reason === 'release_not_observed';
  const detailRows = React.Children.toArray(children).filter(Boolean);
  return <>
    {rep.force_recording?.redo_pending && <div style={{ color: C.muted }}>Redo requested — activity only</div>}
    {rep.force_recording?.redo_attempts?.length > 0 && <div style={{ color: C.muted }}>
      Redone · {rep.force_recording.redo_attempts.length} earlier attempt(s) retained as activity
    </div>}
    {interrupted && <div style={{ color: C.muted }}>{rep.end_reason === 'target_not_reached' ? evidenceLabel(rep) : 'Interrupted'}</div>}
    {!interrupted && releaseUncertain && <div style={{ color: C.muted }}>Release not detected</div>}
    {detailRows.length > 0 && <div style={{ color: C.muted, fontSize: 12, lineHeight: 1.5, marginTop: 4 }}>
      {detailRows}
    </div>}
  </>;
}
