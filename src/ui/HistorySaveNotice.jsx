import React from 'react';
import { useLeaveWarning } from '../hooks/useLeaveWarning.js';
import { downloadHistoryBackup } from '../lib/historyPersistence.js';
import { Btn } from './components.jsx';
import { C } from './theme.js';

export function HistorySaveNotice({ status, issue, history, retry }) {
  const failed = status === 'failed';
  const copyOnly = issue === 'cache';
  const handMove = issue === 'hand_move';
  useLeaveWarning(failed && !copyOnly && !handMove);

  if (status === 'research_trimmed') return <div role="status" style={{ padding: 12, color: C.muted }}>
    Your workouts are saved. Research details were not saved on this device because storage is full.
  </div>;
  if (!failed) return null;
  if (handMove) return <div role="alert" style={{ padding: 16, color: C.yellow }}>
    The hand change couldn’t be saved. The original hand is still recorded. Please edit the hand again when storage is available.
  </div>;
  return <div role={copyOnly ? 'status' : 'alert'} style={{ padding: 16, color: copyOnly ? C.muted : C.yellow }}>
    {copyOnly
      ? 'Your workout history loaded from the cloud. This browser couldn’t save an offline copy.'
      : 'Your latest workout changes could not be saved on this device. Keep this page open and download a backup before reloading.'}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
      <Btn small onClick={retry}>Retry saving</Btn>
      <Btn small onClick={() => downloadHistoryBackup(history)}>Download backup</Btn>
    </div>
  </div>;
}
