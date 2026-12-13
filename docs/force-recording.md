# Force-duration recording and interrupted reps

Target time determines the prescribed load. The athlete maintains that load until muscular failure; continuing at a substantially reduced force does not extend the rep.

## Target-loss policy

The December 13, 2026 correction in [force-loss policy 13](rep-force-loss.md)
separates two requirements for targeted sensor training. The first sample
reaching the prescription starts the force average. The detector independently
requires 300 ms continuously within tolerance before the effort can qualify.
A brief spike alone cannot grant curve credit. A recording can retain a
measured average even when the attempt qualifies only as activity.

Live detection retains the 300 ms smoothed signal, four-second minimum
pending interval, 75% time below the boundary and 750 ms steady return.
The tolerance remains the larger of 7% or 1 lb, bounded at 20% for very light
targets. Release confirms after one second below the normal threshold or
after a distinct unload to at most 20% of recent working force. For low-load
work, that band can widen to 40% up to 2 kg. [Timed warm-ups and Peak Tests](peak-test.md)
use separate recording rules.

Confirmed loss freezes credited time. Recording continues through physical
release or a separate stop condition. Version 5 pairs average force with the
same measured interval, preserves full activity separately and stamps the
failure policy. The correction applies to future recordings. Older workouts
retain their original evidence and policy.

Opening overshoot, sustained overshoot, and force variation remain usable for curve fitting. The fitted observation uses actual time-weighted force over its recorded duration, never substitutes the prescription for measured force, and does not reject a valid failure because its force varies. Variability and plateau metrics are descriptive. Incomplete sensor records and interrupted efforts remain excluded. A targeted attempt that never reaches target is not valid failure evidence.

“Rep interrupted” preserves activity and excludes failure learning. A delayed
delivery can recover when the device samples are continuous. Genuine gaps and
abandoned streams invalidate failure evidence. The athlete can mark known
slips or interruptions. An independently verified two-second window retains
its own [quality checks](peak-test.md).

## Actual rest and recovery

New records retain start and end timestamps. Actual rest from the end of
one rep to the next start on that hand is separate from prescribed rest.
Unknown rest remains unknown. Valid opening efforts with an entered load
or accepted prescription can contribute to the curve. Their source remains
explicit. The demonstrated-capacity floor still requires measured force.
Interrupted efforts cannot establish capacity.

Older baselines are not silently compared to the new interval basis. Where a grip spans the change, target-acquired records are expressed on the earlier whole-pull interval by adding their recorded `acquisition_s` back to the capacity duration, which retains the earlier acquisition-inclusive convention. This does not reconstruct work after a force-loss cutoff or erase differences between detector policies; the working-force average is left unchanged. The conversion runs only in that direction — rows predating the change never recorded an acquisition time, so they cannot be moved onto the newer interval. A grip recorded entirely on one basis keeps its native intervals, and a target-acquired row lacking `acquisition_s` is excluded from a spanning grip rather than compared across bases. Stored rows are never rewritten: the conversion is applied when a comparable series is read, and `force_recording.duration_s` continues to hold the native at-target interval. Because every rep stays in one series, a grip keeps its baseline, its curve and its capacity floor across the change, and nothing needs to be chained across a gap.

## Replaying a real history

`npm run replay` runs a rep export through the engine and prints every number that decides training: prescribed load and its governing rule at six durations per grip and hand, the capacity floor, baseline dates and rep counts, recovery constants, deload state, and the evidence labelling mix. `--snapshot` records the current answers and `--check` diffs against them, naming each decision that moved. The export and the snapshot are gitignored; real training history does not belong in the repository. Run it before and after any change to the prescription, evidence or recording layers — the synthetic unit suite has passed through every regression that reached production, because a synthetic fixture tests what its author anticipated and this tests the database.

Recovery learning requires a consecutive opening sequence with valid endings, measured comparable loads (maximum/minimum at most 1.10), consistent setup and load source, and measured rest at every interval. Predictions use each interval individually, including zero rest. An interruption ends the comparable prefix; earlier valid comparisons remain available. Fitting requires at least three eligible reps. Pre-capture legacy measured sets may use planned rest at half fitting weight, labeled as historical estimates. New missing metadata is not promoted to measured evidence.

An interrupted pull with complete force/time recording still contributes fatigue dose but cannot be failure-capacity evidence. Missing and null actual rest use the same estimated planned-rest fallback. Missing work or unavailable rest leaves subsequent fatigue unknown; those later rows are excluded from fresh-capacity fitting rather than treated as fresh. A new session resets the sequence.

If sensor duration is unavailable, finalization preserves wall-clock elapsed activity with `duration_basis: elapsed_activity_estimate`, never measured failure data. Partial usable sensor duration is retained without inventing force across the missing interval. Manual-started sensor reps remember that they used a device and remain interrupted after a disconnect or reconnect.

## Release status and verification

The original force-recording migration was applied on September 10, 2026. This follow-up also requires `supabase/migrations/20260911_rep_timing_and_evidence.sql` before its client deployment. It adds timing/provenance fields and extends the existing server learner guard. The follow-up migration was applied and verified on September 10, 2026; this release includes the matching client.

Tests cover steady pulls, normal fluctuations, opening overshoot, gradual decline, sustained target loss, brief dips, abrupt release, batched timestamps, rollover, interruptions, real rest, recovery comparability, and cloud round-trip. Production and offline-shell builds pass. Physical Tindeq validation remains outstanding. Protocol, ladder constants, and zone names remain unchanged.


### Historical capacity floor calibration

Three independent, comparable lower opening efforts within 30 days establish a decline. The first floor reduction is limited to 25%; each additional qualifying session can permit one more reduction, bounded by 25% and the load demonstrated by that comparison. A stronger comparable performance resets confirmation. Replaying unchanged or duplicated history cannot create another reduction. The confirmation window is evaluated at the evidence session date, so established reductions survive that window aging out; the existing 90-day historical-best eligibility remains in effect.

An explicitly valid muscular failure shorter than the requested duration can weaken the floor when its prescribed load matches the replayed floor (within 0.11 kg for storage rounding), the target was acquired, and measured average force remains between 93% and 105% of that load. This uses the recorded prescription to reconstruct floor matching because historical rows do not store whether the floor raised the recommendation. Such a miss does not establish capacity at the requested duration. Interrupted, unacquired, substantially overshot, different-setup, and later-set efforts do not qualify.


### Release between ordinary training reps

After a target-force ending, the automatic workout view disarms rep callbacks
but briefly keeps the force stream running to observe the athlete unloading
the handle during rest. Once release is observed it stops the idle stream.
The watch is bounded to 10 seconds; a new rep stream cancels its pending stop.
Release samples are also recognized while no rep callbacks are installed,
including during an in-flight stream-start command. Rest samples cannot start
or save reps. If release has not been observed, the next workout screen asks
the athlete to fully release rather than silently showing “Pull to begin.”
The release requirement is preserved; it is never cleared merely by time passing.


### Brief signal interruptions

During failure-based training a delivery pause shows a waiting message
after 1.5 seconds. An active hold can wait up to 30 seconds for samples.
A Bluetooth disconnect triggers bounded reconnect attempts. The detector
can resume a continuous trace using buffered device timestamps. A clock
reset with on-time packets is re-anchored to the prior sampling step. A
device-time gap over one second corroborated by a delivery gap keeps the
observed activity but invalidates failure evidence. The app never estimates
force during missing intervals. Timed warm-ups pause promptly after 1.5
seconds of silence because their timer uses wall time.

A bounded `force_recording.transport` receipt records maximum delivery delay,
disconnect count, and (when applicable) device gap, timeout, or failed reconnect.
This distinguishes software delivery stalls from actual missing samples in
future audits; neither alone diagnoses battery failure.

A valid first-set opening hold can recalibrate the next load even if a later
rep was interrupted. Incomplete sets still cannot advance the earned rep count.
A missing, duplicated, invalid, or nominal-load opener cannot lower its hand's
load through this rule. Later sessions and additional sets remain excluded.
