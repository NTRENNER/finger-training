import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { HistorySaveNotice } from '../HistorySaveNotice.jsx';
import { downloadHistoryBackup } from '../../lib/historyPersistence.js';

jest.mock('../../lib/historyPersistence.js', () => ({ downloadHistoryBackup: jest.fn() }));

const leave = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

test('a failed offline copy has its own message without warning of a lost edit', () => {
  const retry = jest.fn();
  render(<HistorySaveNotice status="failed" issue="cache" retry={retry} />);
  expect(screen.getByRole('status')).toHaveTextContent(/offline copy/);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(leave()).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: /retry saving/i }));
  expect(retry).toHaveBeenCalledTimes(1);
});

test('an unsaved edit protects even an idle tab and offers a backup of all rows until saved', () => {
  const history = [{ id: 'warmup' }, { id: 'new' }];
  const view = render(<HistorySaveNotice status="failed" issue="local" history={history} />);
  expect(screen.getByRole('alert')).toHaveTextContent(/keep this page open/i);
  expect(leave()).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /download backup/i }));
  expect(downloadHistoryBackup).toHaveBeenCalledWith(history);
  view.rerender(<HistorySaveNotice status="saved" />);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(leave()).toBe(false);
});

test('a rejected hand edit must be re-entered and cannot be applied by retrying the old history', () => {
  render(<HistorySaveNotice status="failed" issue="hand_move" />);
  expect(screen.getByRole('alert')).toHaveTextContent(/original hand/);
  expect(screen.queryByRole('button', { name: /retry saving/i })).toBeNull();
  expect(leave()).toBe(false);
});
