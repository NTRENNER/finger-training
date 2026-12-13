# Rep force loss and physical release (policy 13)

A sustained loss ends the credited hold. A confirmed unload finishes recording
and starts rest. Weaker pulling between those events remains recorded activity.

## Recording correction · December 13, 2026

Policy 13 preserves a missing detector start when saving a targeted training
pull. Policy 12 could substitute the first target crossing for a missing start
and count an unacquired attempt as a failure. This correction changes which
**new** attempts can qualify. The detector thresholds, force averaging window,
curve fitting and prior recordings are unchanged. No historical rows are rescored.

A simulated 20 kg target illustrates the difference. A 50 ms excursion to
20.2 kg followed by a steady 15 kg pull starts the average. It never satisfies
the 300 ms acquisition rule. The measured interval, average and full activity
are retained and the attempt is excluded from the failure curve. If the
athlete later holds within tolerance for 300 ms, the original crossing still
starts the average and the detector records the later acquisition separately.

The regression suite uses simulated 100 Hz samples in both automatic and
manually started sensor recordings. It covers 0, 50, 150, 250, 300 and 500 ms
in tolerance, plus a brief crossing followed by sustained acquisition. The
boundary case spans 300 ms from the first to the last qualifying sample.
Physical-device validation and pilot release review remain outstanding.

## Live behavior

- The failure detector acquires after 300 ms continuously within tolerance.
  For example, holding 13.5 lb can arm detection against a 14 lb prescription.
  The average also needs at least one sample reaching the full 14 lb target
  before an effort can qualify as a capacity observation.
- The tolerance remains the larger of 7% and 1 lb, capped at 20% for very light
  targets. Unit selection does not affect it.
- Use a 300 ms time-weighted trailing mean, integrated with device timestamps.
- A live loss can confirm after at least four seconds have elapsed since the
  smoothed force first dipped below the boundary. The force must have spent
  at least 75% of that pending interval below it.
  Policy 12 introduced this fraction. A continuous 750 ms return to tolerance
  clears a pending loss. A single good sample cannot reset it. A release during
  a pending drop can still end the credited hold at the earlier crossing.
- Confirmed loss freezes credited time at the smoothed crossing. Recovery alone
  cannot reopen that hold. While the original trace is active and force remains
  above release, the athlete can explicitly Continue an adjustment. The prompt
  shows observed sample time separately from the frozen detected endpoint.
  Continue retains the original clock and trace; release, stale samples,
  disconnects and interrupted transport block it. The release backstop remains.
- Recording continues until a full second below the normal low-force threshold
  (the larger of 0.5 kg and 10% of target), or after a distinct unload to no more
  than 20% of the immediately preceding working force. For low-load work, the
  unloaded band may widen to 40% but never above 2 kg, accounting for the device
  or attachment resting under residual load. A distinct unload must drop at least
  1 kg and can settle above zero, as when the device rests on the floor.
  Backdate physical release to the first sample in the sustained unload. Release
  uses this shorter confirmation, not the partial-dip grace.
- Rest starts after confirmed physical release. Its measured start is the release
  onset, not the earlier force-loss cutoff. The visible countdown also credits
  release-confirmation and render delay; a 20-second rest normally opens at 19
  seconds after one-second release confirmation. Unknown or interrupted endings
  start the countdown at completion instead. Both manual-start and automatic sensor
  training use this rule. [Timed warm-ups and Peak Tests](peak-test.md)
  have their own triggers. Manual stopwatch training is unchanged.
- Even a sub-1.5-second attempt completes the UI, with invalid failure evidence,
  rather than silently discarding it and leaving the timer running.

These timings are engineering choices to test with real use, not physiological
claims. An unload lasting one second cannot be distinguished online from an
intended release; it ends the rep. The athlete can always mark a rep interrupted.

## Stored measurements

New training pulls with a measured target interval retain force-recording
version 5 and carry failure-policy version 13. An attempt with no crossing
retains its activity record and policy stamp.

- The displayed pull time includes the initial ramp, beginning at detected pulling
  and ending at the credited endpoint. `pull_duration_s` preserves this clock.
- Average force starts at the first sample reaching or exceeding the target.
  It is time-weighted and includes subsequent overshoots, undershoots and recovered
  dips. The same interval supplies the live and saved average; it is not a filter
  that discards below-target samples. Before target crossing, the average is blank.
- `actual_time_s` and average force retain a matched first-target-crossing through
  credited-end interval internally. `ramp_duration_s` / `acquisition_s` preserve
  the ramp separately. Existing historical interval normalization is unchanged.
- On a sensor training pull, `sustained_acquisition_s` records the onset of
  the qualifying in-tolerance run in seconds from the start of pulling. A null
  value means there was no confirmed onset. Older recordings lack this field.
  `force_loss.startTs` remains zero for acquisition and null when absent,
  since its times are relative to acquisition.
- The averaging interval and detector acquisition are independent. A missing
  crossing leaves the average blank. A crossing without acquisition can retain
  an average. Both cases preserve activity and exclude the attempt from the
  failure curve. The ordinary unacquired result has `failure_valid: false`,
  `capacity_eligible: false` and `capacity_end_reason: target_not_reached`.
  The physical stop can still be recorded as a release.
- `activity` covers the full force-time integral from initial pull through physical
  release, including acquisition and the weaker tail. This feeds activity/fatigue.
- `credited_end_at_ms` preserves the capacity endpoint when acquired. A brief
  crossing alone leaves that field null.
- `rep_timing.ended_at_ms` uses the physical activity endpoint for measured rest.
- `target_band_time_s` and `target_band_fraction` describe actual time above the
  prescribed tolerance boundary, unlike the older average-relative `in_band_fraction`.
- `force_loss` retains smoothed above/below runs and confirmed recovered excursions.
  These audit this policy; they are not a raw trace for arbitrary threshold replay.
- `recording_stop_reason` distinguishes release, manual stop and equipment loss.
  For acquired holds, `capacity_end_reason` distinguishes release from
  sustained force loss.
- `release_detection` records whether the endpoint came from low force or a distinct
  unload, plus the residual force, preceding working force, threshold, onset, and
  confirmation interval.
- A cumulative 300 ms or more of recovered near-zero unloading marks the credited
  interval intermittent and excludes continuous-capacity learning. It stays visible
  as activity, without prematurely ending the live rep.
- Stream gaps, disconnects and manual interruption remain invalid failure evidence,
  including when loss had already been confirmed but release was not observed.

The historical `target_acquired` basis identifier remains for compatibility;
`acquisition_basis: first_target_crossing` identifies the averaging window in v5.
The failure detector still uses sustained tolerance-band acquisition and its existing
loss/recovery rules; this change does not make brief dips end a rep sooner.
Legacy interval conversion still adds only acquisition time, never the weaker tail.
Policy changes can alter credited duration; past and current records are not claimed
byte-for-byte equivalent.

A confirmed target loss under policy 8 or later can count toward a reduction
in the demonstrated-capacity floor only with measured release, eligible capacity
and the existing load, duration and session checks. The 4–5–6 progression
itself is unchanged.

## Missing-release backstop and unloaded zero check

Release-backstop policy 1 stops a targeted sensor recording 15 seconds **after
confirmed force loss** if a confirmed unload has not been observed. It does not
shorten the four-second partial-dip window. A normal confirmed release wins if it
arrives at the deadline. No acquired/confirmed loss means no backstop; warmup and
peak protocols that opt out of target-drop detection keep their existing behavior.
Signal gaps or disconnects still produce invalid failure evidence, not a valid
timeout result.

The saved result uses `recording_stop_reason: release_not_observed`. The already
frozen credited endpoint and eligible capacity remain intact. `release_uncertain`
and `recovery_eligible: false` describe the missing physical endpoint. Activity
keeps its observed duration/integral and `observed_until_at_ms`, but its
`ended_at_ms` is null and `endpoint_quality` is `release_not_observed`. Neither
that activity tail nor an invented rest interval can feed recovery fitting or
Chaos Machine adjustments. Existing measured force is not retrospectively tare
corrected. The next rep's measured rest remains unknown.

The visible rest countdown pauses and rep arming stays blocked until the athlete
explicitly selects **Handle unloaded — zero Tindeq** with the handle and attachments
hanging freely. This issues tare, then requires 500 ms of fresh readings within
min(0.25 kg, the release threshold) of zero. Failed verification times out after
five seconds, leaves the gate blocked, and offers retry. Disconnect cancels the
verification; reconnect alone cannot clear it. Tare is never automatically issued
by auto-detect or during a detected pull. On successful verification, a full rest
countdown starts from the check, without claiming the uncertain earlier interval
was measured rest. The same optional zero action is available before a pull.

Four seconds is intentionally unchanged: shortening confirmation can convert a
recoverable dip into a permanently completed rep. This is not purely a UI timer.
The small smoothing delay in the credited cutoff also remains unchanged.

## Bounded force-loss provenance

Detailed `force_loss` version 2 uses millisecond offsets from acquisition
(`time_basis: acquisition_offset_ms`), retaining first eight and last eight runs
and recovered excursions. Arrays are bounded while recording, not just at save.
`run_count`, `excursion_count`, truncation flags, `below_boundary_ms`, and
`recovered_excursion_ms` retain totals across omitted entries. Runs stop at loss
confirmation; their summaries are not a raw trace for threshold replay. The live
UI snapshot retains device-clock timestamps and excludes arrays. Historical
version-1 details are left unchanged; this provenance is not research cache data.

## Live hold clock, interrupted exits and planned dose

The targeted hold clock now uses the same device timestamps as the credited
endpoint. It starts at detected pulling, includes the ramp to target, and pauses at
the provisional cutoff while checking a force dip. Sustained recovery restores the
whole interval and resumes the clock; confirmed loss freezes it at that cutoff.
A pending unload also pauses immediately, before its confirmation delay. It does not keep advancing during a stalled sensor stream. Rest results, session
summaries and History show the same ramp-inclusive pull time for new recordings.
Untargeted peak/warmup protocols and manually timed pulls keep their own clocks.

Planned rest, measured unloaded rest, and acquisition are separate. For example,
with 20 seconds planned rest, beginning to pull at 22 seconds and acquiring target
at 24 seconds records 22 seconds of rest plus 2 seconds of acquisition. The ramp is
activity, not rest; taking those normal extra seconds is not itself a failure.

Ending a session during a pull saves that attempt before completing the session.
Leaving the training tab saves it as interrupted activity and stops its recorder.
Returning cannot silently resume the old pull. These exits do not establish a
capacity failure, but their measured activity and independently valid two-second
maximum remain recorded. StrictMode effect replay does not create an interruption.

A pull that never acquires the target can be ended with **Finish attempt — target
not reached**, even if an unloaded attachment keeps measured force above the normal
release threshold. It saves activity-only evidence and requires an unloaded zero
check before another pull. Neither a timeout nor this explicit action invents a
muscular-failure endpoint.

Ordinary sessions preserve their initial dose in
`force_recording.session_prescription` (version 1): target duration, planned pulls,
planned rest, per-hand prescribed load, hand mode, and the unadjusted base load when
known. Each saved row carries a copy; interrupted attempts and optional sets retain
the plan. Measured overpulls or later changes to a fatigue rating cannot rewrite it.


## Concise rep results

History, the rest screen and session summaries show the result first. Evidence
classification, averaging method, actual rest, force variation and interruption
battery diagnostics remain under a collapsed Details disclosure. Interrupted pulls
retain a brief visible status. No recorded diagnostic fields are removed.
