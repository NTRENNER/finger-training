import { useSyncExternalStore } from "react";
import { today } from "../util.js";

// Wall-clock days can be 23 or 25 hours. Recalculate the next boundary
// after every wake-up as a sleeping phone may have changed time zones.
function subscribe(onChange) {
  let timer;
  function schedule() {
    clearTimeout(timer);
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    timer = setTimeout(schedule, Math.max(1, midnight.getTime() - Date.now()));
    onChange();
  }
  schedule();
  window.addEventListener("focus", schedule);
  window.addEventListener("pageshow", schedule);
  document.addEventListener("visibilitychange", schedule);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("focus", schedule);
    window.removeEventListener("pageshow", schedule);
    document.removeEventListener("visibilitychange", schedule);
  };
}

export function useLocalDay() {
  return useSyncExternalStore(subscribe, today, today);
}
