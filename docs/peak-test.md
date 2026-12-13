# Peak Test in warmup and training

The planner shows five routine training domains in full-width stacked rows.
Optional Peak Test lives in warmup rather than a sixth training tile.
For a grip that still needs its initial upper measurement, the coach can
recommend a Peak Test directly; this preserves the initial calibration path. Max remains in
six-domain analysis and historical records. The 4–5–6 ladder is unchanged.

Peak Test now measures brief maximal force: three 3-second pulls per hand,
alternating hands, with 60 seconds after each completed round except the last.
There is no target load or requirement to reach failure. Build force smoothly,
pull hard, then release. The sensor starts each pull; the timer ends it and
requires release before another can begin. After rest the app waits for the
user's next pull, so additional recovery is always possible. Single-hand tests
use three attempts and two rests. Tindeq is required for a measured peak.

In warmup, separate “Crusher Max Test” and “Micro Max Test” toggles are off on
every new warmup. Either or both can be selected for grips with warmup data.
Selected tests follow the two two-handed strength ramps in either climbing mode.
The grip already attached is tested first; a swap prompt precedes the other test.
Each grip receives its own three rounds and saved test session. The tests share
the day's starting-hand order. With Peak Test off, the warm-up goes directly
from the second ramp to Potentiation Pulls. Normal warm-up holds remain
timed and unsaved. Users see the same hand cue as training. The shared
Peak Test flow saves each attempt, shows each hand's best valid result, and
lets the user continue with no forced rest after the last round.

During each attempt the active hand's previous best Max is shown, using the
same all-history, at-least-two-second record calculation as Analysis. That
reference is frozen when the grip's test opens; newly saved attempts appear
in the separate current-test results rather than replacing “previous best.”
No qualifying history displays “No previous max.”

Boulder retains two short strength ramps, explicitly labeled 1 of 2 and 2 of 2,
after the longer warmup holds. Crusher has 45s and 30s holds; Micro has a 45s
hold followed by 8s and 7s ramps. Route mode uses 45s/45s Crusher holds and
a 45s Micro hold followed by two 8s ramps. Rests remain scaled per grip from
the existing recovery estimate. Thus elapsed time can differ by grip without
indicating that Micro requires more minutes of continuous pulling.

New tests use force_recording.session_protocol version 2 with id peak_test,
source warmup/standalone, capacity_eligible false, peak_valid, failure_valid
false and end_reason peak_test_complete for usable measurements. Interrupted
attempts remain activity but cannot update peak history or the reminder.
Brief pulls under one second and incomplete sensor traces are not accepted.
The average and measured duration are retained for context; they are never
used as a failure-capacity point. Version 1 sustained Peak Tests and all legacy
records retain their existing meaning. No database migration is required.

Valid version 2 peaks update peak history, the optional 28-day reminder and the
measured peak ceiling. During sparse-history calibration they can satisfy the
upper measurement check; a conservative 20% of peak is only an initial lower
probe estimate, never a fabricated sustained-force observation. Warmup curve
fitting and ordinary recovery/capacity fitting exclude peak-only rows.

Starting hands alternate on actual recorded finger-training days, not calendar
days. The initial default is left; existing historical two-hand sessions are
interpreted as left-first. Every new rep saves force_recording.hand_order with
the date and first hand. All grips, extra sets and Peak Tests on that day use
the same choice. Skipped calendar days and starts cancelled before a pull do
not rotate it. Explicit single-hand sessions still honor their selected hand.
A session crossing midnight retains its starting date/order. This survives
reload and cloud history sync; simultaneous offline devices cannot coordinate
until their histories synchronize.

## Audit follow-up: boundaries and navigation

Peak measurements use the same `< 200 kg` sanity guard as other measured loads,
including when reading already-saved rows. Invalid peaks cannot seed a cold-start
endurance prescription. Recording a new peak can still update the observed peak
and its existing prescription ceiling, but it does not enter the failure curve.

Peak-only measurement days do not count toward hard finger-training days,
weekly training volume/coverage, or session-pace projections. History retains the
measurements. Older sustained peak-test protocols retain their own history label
and are not reinterpreted as version-2 brief pulls.

## Timed warm-up and load selection · December 13, 2026

Strength ramps and Potentiation Pulls use the recent regular-training peak
for each grip, with a curve estimate when the peak is unavailable. Dedicated
Peak Tests remain separate. The shared evidence check excludes unversioned
legacy entries with identical positive average and peak force. Those
backfilled entries could double a target in the regression example. A valid
16 kg Micro reference stays at 16 kg when a 32 kg legacy duplicate is added.
The top two-hand ramp stays at 26.8 kg and the one-hand pull at 9.6 kg.
Versioned sensor recordings with equal values remain eligible. Valid entered
and accepted loads can still support the curve. Historical rows are untouched.

For a timed hold prescribed below 4 kg, start and release thresholds now scale
to the load. The generator sets a 1 kg minimum. A 2.7 kg target starts at
2.16 kg and uses a 0.5 kg low-force release threshold. At 4 kg and above
the usual 4 kg start and 3 kg release thresholds remain. A sustained distinct
unload can also confirm release. Timed holds still tolerate dips below the
target and never enable training failure detection.

If the sensor start command fails, **Retry rep** starts a fresh stream for
the same step. An interruption during an active hold keeps the existing
release guard available. The simulated Bluetooth tests cover a rejected
start followed by a successful retry with one listener, and a complete
2.7 kg hold. Physical-device verification is still pending.

Both the standalone test and warmup retain progress during tab navigation.
Sensor acquisition pauses while hidden; rest deadlines keep running. Leaving
mid-pull records an interrupted attempt rather than a valid maximum. This is
in-memory navigation continuity, not resumption after closing or reloading the app.

## Demonstrated two-second force

New sensor recordings persist `force_recording.sustained_max`: the highest
**time-weighted two-second average**, with its start/end offsets relative to the
activity recording, method/version and window quality. It uses actual device
timestamps, never bridges a gap over 250 ms, and rejects reversed timestamps,
nonfinite values and readings outside the existing 200 kg sanity bound. Only
this small summary is stored, not sample arrays. An intact window may establish
a record even when a later interruption makes the full rep unsuitable for
failure fitting. The window does not certify the rest of that recording.

Analysis shows **Best max of at least 2s** for each grip and hand, above the
force-duration chart. The headline searches all available history for the
highest recorded average over at least two seconds: either an intact measured
hold average with its original duration, or a verified two-second window.
Every headline shows the original date and duration. Older hold averages are
never converted into synthetic two-second windows. A full-history step chart
tracks the running record for each grip and hand, with solid left-hand and
dashed right-hand lines. Tooltips retain the producing record date and duration.
The chart and headline use the same selected scale: absolute force or bodyweight
ratio. Relative records rank each eligible measurement using bodyweight on its
recorded date (falling back to the current bodyweight when no log exists). A new
absolute record does not lower a better historical relative record.
This avoids presenting a recently introduced measurement as a lifetime limit.
Instantaneous peaks remain in workout history. Later sessions, extra sets,
and fatigued Chaos Machine holds can set records. Lower results never erase a
record. Peak Test summaries retain their separate measurements. This display
change does not alter prescription caps, failure-curve fitting, or stored rows.
Historical peaks cannot be converted into two-second records without raw samples.

Prescription safeguards retain **separate instantaneous and two-second
references**, rather than mixing them into one force value before discounting.
The existing 0.95 allowance applies only to a valid max-intent instantaneous
peak. A qualifying two-second demonstration may raise the ceiling to its full
measured value; no additional percentage or invented failure point is applied.
For example, 62 kg instantaneous / 56 kg over two seconds gives a 58.9 kg ceiling
whether the two-second field exists, is unavailable, or predates the feature.
A 60 kg verified two-second demonstration can raise that ceiling to 60 kg.
This is a bound on model extrapolation, not a prescription to use that force.

A missing two-second window does not invalidate an independently valid
instantaneous peak. Incomplete/interrupted recordings cannot supply that
instantaneous fallback. An intact two-second window retains its own quality
contract even if a later interruption invalidates the full recording.
Ordinary instantaneous references retain first-set/opening-rep and max-intent
requirements, but unknown or later session order cannot erase those safeguards.
Any verified two-second window can raise an established maximum, including
later sets and Chaos Machine holds. Routine submaximal work alone cannot create
a falsely low max-force ceiling. Peak caps read the complete dated history;
fresh fitting, capacity floors, endurance bounds and the 4–5–6 ladder retain
their separate eligibility rules and reconciled recording intervals.

References expose instantaneousKg, sustainedKg, capKg and capBasis. The overload
ceiling uses the larger measured force, while the base prescription uses capKg.
Grip, hand, strictly-before-date replay boundaries and recent/historical fallback
remain explicit. Historical records and two-second PRs are never rewritten.

## Grouped rapid-force warm-up pulls

Potentiation Pulls finish both reps on the day's first hand, then both on
the other hand. The generated warm-up gives three seconds between same-hand
pulls. Switching hands has no extra timed rest and shows an explicit hand cue. Release detection,
retry behavior and recording exclusions are unchanged. An equipment interruption
does not consume a rep or change hands. Saved rapid-force rows carry
`hand_sequence: grouped` and the within-hand position, so the changed ordering
is visible in measurement provenance. Existing records are not rewritten. These
submaximal rapid-force pulls remain distinct from the optional maximal Peak
Test, which keeps its own alternating-hand/60-second protocol.

The speed chart plots the median 200 ms rate of force development per grip
and warm-up. Separate same-day sessions retain separate points, ordered by
their recorded starts when available. The trend appears after six sessions
for a grip and uses up to the last three session medians at each point.
An eligible rapid pull can reach 80% of its target without ever reaching
100%. In that case `time_to_target_ms` is null. A trace missing the 500 ms
endpoint cannot supply a valid rapid-force measurement. These measurements
remain excluded from the failure curve.
