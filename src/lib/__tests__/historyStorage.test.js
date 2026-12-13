import {
  __setNsUidForTests, LS_HISTORY_KEY, loadLS, saveLS, getLSSnapshot, subscribeLS,
} from '../storage.js';
import { persistHistory, downloadHistoryBackup } from '../historyPersistence.js';

// A long log with both device and entered holds. The activity fields alone
// cross the browser quota, even after removing every optional prediction.
function workout(i) {
  return {
    id: 'rep-' + i, session_id: 'session-' + Math.floor(i/10), date: '2026-12-01',
    grip: 'Small edge · 左 🧗', hand: i % 2 ? 'L' : 'R', rep_num: 1 + (i % 5),
    actual_time_s: 40 + i / 10, avg_force_kg: i % 11 ? 12.5 : null,
    manual_load_kg: i % 11 ? null : 12.2,
    rep_timing: { rest_before_s: 20.3 }, failure_valid: i % 3 !== 0,
    force_recording: {
      session_protocol: { id: i % 19 ? 'training' : 'potentiation' },
      sustained_max: { window_ms: 2000, avg_force_kg: 13.2 },
      transport: { detail: 'a'.repeat(2210) },
    },
  };
}

const key = 'u:owner:ft_v3';
beforeEach(() => {
  localStorage.clear();
  __setNsUidForTests('owner');
});
afterEach(() => {
  jest.restoreAllMocks();
  __setNsUidForTests(null);
  localStorage.clear();
});

test('a full cloud history and an offline add fit, survive a cold read and keep every activity field', () => {
  const rows = Array.from({ length: 1946 }, (_, i) => workout(i));
  expect(JSON.stringify(rows).length).toBeGreaterThan(5000000);
  rows[0].force_recording.prediction_check = { expected: 35 };
  localStorage.setItem(key, JSON.stringify(rows.slice(1, 1720)));
  const elsewhere = 'u:other:ft_v3';
  localStorage.setItem(elsewhere, '[{"id":"other"}]');
  localStorage.setItem('u:owner:ft_queue', '[{"id":"waiting"}]');
  expect(persistHistory(rows).status).toBe('saved');
  expect(localStorage.getItem(key).length).toBeLessThan(1000000);
  expect(loadLS(LS_HISTORY_KEY)).toEqual(rows);
  const next = [workout(1946), ...rows];
  expect(persistHistory(next).status).toBe('saved');
  // Clear the in-memory snapshot and swap accounts before reading it back.
  __setNsUidForTests('other');
  expect(loadLS(LS_HISTORY_KEY)).toEqual([{ id: 'other' }]);
  __setNsUidForTests('owner');
  expect(getLSSnapshot(LS_HISTORY_KEY)).toEqual(next);
  expect(localStorage.getItem('u:owner:ft_queue')).toBe('[{"id":"waiting"}]');
});

test('a changed rep, removal and reordering survive the next compact write', () => {
  const rows = Array.from({ length: 220 }, (_, i) => workout(i));
  const original = JSON.stringify(rows);
  localStorage.setItem(key, original);
  expect(loadLS(LS_HISTORY_KEY)).toEqual(rows);
  expect(saveLS(LS_HISTORY_KEY, rows)).toBe(true);
  expect(localStorage.getItem(key).length).toBeLessThan(original.length);
  const next = rows.slice(1).reverse();
  next[19] = { ...next[19], actual_time_s: 78.3 };
  expect(saveLS(LS_HISTORY_KEY, next)).toBe(true);
  expect(loadLS(LS_HISTORY_KEY)).toEqual(next);
  expect(saveLS(LS_HISTORY_KEY, [])).toBe(true);
  expect(loadLS(LS_HISTORY_KEY)).toEqual([]);
});

test('a denied write leaves the previous compact history intact and the error visible', () => {
  const rows = Array.from({ length: 180 }, (_, i) => workout(i));
  expect(persistHistory(rows).status).toBe('saved');
  const prior = localStorage.getItem(key);
  const changed = jest.fn();
  const stop = subscribeLS(LS_HISTORY_KEY, changed);
  jest.spyOn(console,'error').mockImplementation(() => {});
  const writes = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('denied', 'QuotaExceededError');
  });
  const next = [workout(222), ...rows];
  expect(persistHistory(next).status).toBe('failed');
  expect(changed).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBe(prior);
  expect(loadLS(LS_HISTORY_KEY)).toEqual(rows);
  stop();
  writes.mockRestore();
  expect(persistHistory(next).status).toBe('saved');
  expect(loadLS(LS_HISTORY_KEY)).toEqual(next);
});

test('a backup is still ordinary JSON and includes even a rep held only in memory', async () => {
  const rows = Array.from({ length: 145 }, (_, i) => workout(i));
  persistHistory(rows);
  const next = [workout(999), ...loadLS(LS_HISTORY_KEY)];
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const url = window.URL;
  window.URL = { createObjectURL: jest.fn(() => 'blob:backup'), revokeObjectURL: jest.fn() };
  jest.useFakeTimers();
  try {
    downloadHistoryBackup(next);
    const blob = URL.createObjectURL.mock.calls[0][0];
    const reader = new FileReader();
    const read = new Promise(resolve => { reader.onload = () => resolve(reader.result); });
    reader.readAsText(blob);
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    expect(JSON.parse(await read)).toEqual(next);
    expect(click).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
    window.URL = url;
  }
});

test('a damaged block is quarantined under its owner instead of returning a partial workout log', () => {
  const rows = Array.from({ length: 150 }, (_, i) => workout(i));
  expect(persistHistory(rows).status).toBe('saved');
  const data = JSON.parse(localStorage.getItem(key));
  // Damage just the checksum. The JSON inside the stream would still parse.
  const bytes = atob(data.blocks[1]);
  data.blocks[1] = btoa(bytes.slice(0, -1) + String.fromCharCode(bytes.charCodeAt(bytes.length - 1) ^ 1));
  const damaged = JSON.stringify(data);
  localStorage.setItem(key, damaged);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  expect(loadLS(LS_HISTORY_KEY)).toBeNull();
  const quarantine = Object.keys(localStorage).find(k => k.startsWith(key + '__corrupt_'));
  expect(localStorage.getItem(quarantine)).toBe(damaged);
  expect(localStorage.getItem(key)).toBeNull();
});
