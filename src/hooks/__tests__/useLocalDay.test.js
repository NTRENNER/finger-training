import { renderHook, act } from "@testing-library/react";
import { useLocalDay } from "../useLocalDay.js";

beforeEach(() => { jest.useFakeTimers().setSystemTime(new Date(2026, 11, 12, 9)); });
afterEach(() => { jest.useRealTimers(); });

test.each(["focus", "pageshow", "visibilitychange"])("local day updates after sleep on %s", event => {
  const { result, unmount } = renderHook(() => useLocalDay());
  expect(result.current).toBe("2026-12-12");
  jest.setSystemTime(new Date(2026, 11, 14, 23, 59, 59));
  const target = event === "visibilitychange" ? document : window;
  act(() => { target.dispatchEvent(new Event(event)); });
  expect(result.current).toBe("2026-12-14");
  act(() => jest.advanceTimersByTime(1000));
  expect(result.current).toBe("2026-12-15");
  unmount();
  expect(jest.getTimerCount()).toBe(0);
});

test("a render before the delayed midnight timer runs gets the new date", () => {
  const { result, rerender } = renderHook(() => useLocalDay());
  jest.setSystemTime(new Date(2026, 11, 13, 0, 1));
  rerender();
  expect(result.current).toBe("2026-12-13");
});
