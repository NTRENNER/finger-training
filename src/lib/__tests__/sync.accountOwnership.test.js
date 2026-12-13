import { supabase } from '../supabase.js';
import { pushRep, pushWorkoutSession, pushActivity, pushDailyState, pushUserSettings,
  pushUserSettingsPatch, enqueueReps, flushQueue, LS_QUEUE_KEY, enqueueRepUpdate,
  flushUpdateQueue, LS_UPDATE_QUEUE_KEY } from '../sync.js';
import { __setNsUidForTests, setLastUserRaw, saveLS, loadLS } from '../storage.js';

jest.mock('../supabase.js', () => ({ supabase: {
  auth: { getUser: jest.fn() }, from: jest.fn(), rpc: jest.fn(),
} }));
const rep = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', session_id: 'session-a',
  grip: 'Micro', hand: 'L', set_num: 1, rep_num: 1 };
let authenticatedId, queries, execute;
beforeEach(() => {
  jest.clearAllMocks(); localStorage.clear();
  __setNsUidForTests('a'); setLastUserRaw('a'); authenticatedId = 'a'; queries = [];
  execute = () => ({ data: [], error: null });
  supabase.auth.getUser.mockImplementation(async () => ({ data: { user: authenticatedId ? { id: authenticatedId } : null } }));
  supabase.rpc.mockResolvedValue({ error: null });
  supabase.from.mockImplementation(table => {
    const q = { table, filters: [] };
    q.upsert = rows => { q.rows = rows; return q; };
    q.select = () => q;
    q.update = patch => { q.patch = patch; return q; };
    q.in = (key, value) => { q.filters.push([key, value]); return q; };
    q.eq = (key, value) => { q.filters.push([key, value]); return q; };
    q.then = (resolve, reject) => Promise.resolve(execute(q)).then(resolve, reject);
    queries.push(q); return q;
  });
});
afterEach(() => __setNsUidForTests(null));
const operations = [
  ['rep', () => pushRep(rep), 'error'],
  ['workout', () => pushWorkoutSession({ id: 'work-a' }), false],
  ['climb', () => pushActivity({ id: 'climb-a' }), false],
  ['rating', () => pushDailyState('2026-10-01', 3), false],
  ['settings', () => pushUserSettings({ theme: 'dark' }), false],
  ['settings patch', () => pushUserSettingsPatch({ theme: 'dark' }), false],
];
test.each(operations)('%s never relabels old-account work', async (_name, run, failure) => {
  authenticatedId = 'b';
  expect(await run()).toBe(failure);
  expect(supabase.from).not.toHaveBeenCalled(); expect(supabase.rpc).not.toHaveBeenCalled();
});
test.each(operations)('%s stops an account switch during auth lookup', async (_name, run, failure) => {
  supabase.auth.getUser.mockImplementationOnce(async () => {
    setLastUserRaw('b'); return { data: { user: { id: 'a' } } };
  });
  expect(await run()).toBe(failure);
  expect(supabase.from).not.toHaveBeenCalled(); expect(supabase.rpc).not.toHaveBeenCalled();
});
test('matching account uploads the original rep owner', async () => {
  expect(await pushRep(rep)).toBe('ok');
  expect(queries[0].rows[0]).toMatchObject({ id: rep.id, user_id: 'a' });
});
test('queue survives a switch while tombstones are being fetched', async () => {
  enqueueReps([rep]);
  execute = q => { if (q.table === 'rep_tombstones') setLastUserRaw('b'); return { data: [], error: null }; };
  expect(await flushQueue()).toBe(0);
  expect(loadLS(LS_QUEUE_KEY)).toEqual([rep]);
  expect(queries.some(q => q.table === 'reps')).toBe(false);
});
test('queued edit is bound to owner and newer same-row edits survive completion', async () => {
  enqueueRepUpdate({ kind: 'rep', id: rep.id, updates: { actual_time_s: 30 } });
  execute = () => {
    enqueueRepUpdate({ kind: 'rep', id: rep.id, updates: { actual_time_s: 31 } });
    return { data: [{ id: rep.id }], error: null };
  };
  expect(await flushUpdateQueue()).toBe(1);
  expect(queries[0].filters).toContainEqual(['user_id', 'a']);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)[0].updates.actual_time_s).toBe(31);
});
test('queued edits stay local on authentication mismatch', async () => {
  saveLS(LS_UPDATE_QUEUE_KEY, [{ kind: 'rep', id: rep.id, updates: { actual_time_s: 30 } }]);
  authenticatedId = 'b';
  expect(await flushUpdateQueue()).toBe(0);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toHaveLength(1);
  expect(queries).toEqual([]);
});

// A redo edits a rep whose insert may still be queued offline. The update
// alone matches no row; the later insert must carry the edit, and the update
// must survive until the insert lands.
test('an edit to a rep still waiting to upload rides on its queued insert', async () => {
  enqueueReps([{ ...rep, actual_time_s: 1.3, failure_valid: true }]);
  enqueueRepUpdate({ kind: 'rep', id: rep.id, updates: { actual_time_s: 45, failure_valid: true } });
  expect(loadLS(LS_QUEUE_KEY)[0]).toMatchObject({ actual_time_s: 45 });
  expect(await flushUpdateQueue()).toBe(0);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toHaveLength(1);
  saveLS(LS_QUEUE_KEY, []);
  execute = () => ({ data: [{ id: rep.id }], error: null });
  expect(await flushUpdateQueue()).toBe(1);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toEqual([]);
});

// The original save can still be in flight (not queued) when the redo's
// update runs: that update matches no row and must not count as applied.
test('an update that matches no row stays queued until the row exists', async () => {
  enqueueRepUpdate({ kind: 'rep', id: rep.id, updates: { failure_valid: false } });
  execute = () => ({ data: [], error: null });
  expect(await flushUpdateQueue()).toBe(0);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toHaveLength(1);
  execute = () => ({ data: [{ id: rep.id }], error: null });
  expect(await flushUpdateQueue()).toBe(1);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toEqual([]);
});

test('a flush requested while one is running runs again afterwards', async () => {
  enqueueRepUpdate({ kind: 'rep', id: rep.id, updates: { failure_valid: false } });
  let calls = 0, second;
  execute = () => {
    calls++;
    if (calls === 1) second = flushUpdateQueue();      // e.g. the insert just landed
    return calls === 1 ? { data: [], error: null } : { data: [{ id: rep.id }], error: null };
  };
  await flushUpdateQueue();
  expect(await second).toBe(0);
  expect(calls).toBe(2);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toEqual([]);
});

test('edits for explicitly deleted reps are terminal, without treating missing inserts as deleted', async () => {
  const { LS_REP_DELETED_KEY } = require('../storage.js');
  enqueueRepUpdate({ kind: 'rep', id: rep.id, updates: { actual_time_s: 31 } });
  saveLS(LS_REP_DELETED_KEY, [rep.id]);
  expect(await flushUpdateQueue()).toBe(1);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toEqual([]);
  expect(queries.filter(q => q.patch)).toEqual([]);
});

test('a session edit survives zero matched rows and partial uploads, including inserts queued later', async () => {
  const other = { ...rep, session_id: 'other', id: 'other' };
  const late = { ...rep, rep_num: 2, id: 'late' };
  enqueueReps([rep, other]);
  enqueueRepUpdate({ kind: 'session', sessionKey: rep.session_id, updates: { grip: 'Crusher' } });
  enqueueReps([late]);
  expect(loadLS(LS_QUEUE_KEY).map(r => r.grip)).toEqual(['Crusher', 'Micro', 'Crusher']);
  execute = () => ({ data: [{ id: rep.id }], error: null });
  expect(await flushUpdateQueue()).toBe(0);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toHaveLength(1);
  saveLS(LS_QUEUE_KEY, [other]);
  execute = () => ({ data: [], error: null });
  expect(await flushUpdateQueue()).toBe(0);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toHaveLength(1);
  execute = () => ({ data: [{ id: rep.id }, { id: late.id }], error: null });
  expect(await flushUpdateQueue()).toBe(1);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toEqual([]);
});

test('a session edit waits for each targeted insert even before a failed upload is queued', async () => {
  const ids = [rep.id, 'in-flight'];
  enqueueRepUpdate({ kind: 'session', sessionKey: rep.session_id, ids, updates: { grip: 'Crusher' } });
  execute = () => ({ data: [{ id: rep.id }], error: null });
  expect(await flushUpdateQueue()).toBe(0);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toHaveLength(1);
  execute = () => ({ data: ids.map(id => ({ id })), error: null });
  expect(await flushUpdateQueue()).toBe(1);
  expect(loadLS(LS_UPDATE_QUEUE_KEY)).toEqual([]);
});

test('a second flush requested while a hand correction uploads drains both inserts', async () => {
  const next = { ...rep, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', rep_num: 2 };
  enqueueReps([rep]);
  const pushed = [];
  execute = q => {
    if (q.rows) {
      pushed.push(q.rows[0].id);
      if (pushed.length === 1) {
        enqueueReps([next]);
        flushQueue();
      }
    }
    return { data: [], error: null };
  };
  expect(await flushQueue()).toBe(2);
  expect(pushed).toEqual([rep.id, next.id]);
  expect(loadLS(LS_QUEUE_KEY)).toEqual([]);
});
