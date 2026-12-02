import { useEffect, useRef } from 'react';
import { playBeep } from '../lib/beep.js';

// Beeps at 3, 2 and 1 seconds left (the last one higher) on any rest
// countdown. `remaining` is whole seconds; `active` is false whenever the
// clock is not running (another phase, or the rest is held).
//
// A beep needs the clock to have just ticked down while active. So a
// countdown that appears, resumes or is still showing an old value stays
// silent until its next tick; one with time added ("Rest another minute")
// beeps again when it next reaches 3; and one that skips a second (a
// throttled timer) beeps on the seconds it does show.
export function useCountdownBeeps(remaining, active = true) {
  const previousRef = useRef(null);
  useEffect(() => {
    const previous = previousRef.current;
    const counting = active && Number.isFinite(remaining);
    previousRef.current = counting ? remaining : null;
    if (!counting || previous == null || !(remaining < previous)) return;
    if (remaining >= 1 && remaining <= 3) playBeep(remaining === 1 ? 1100 : 880);
  }, [remaining, active]);
}
