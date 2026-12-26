import test from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, dueFollowUps, followUpAt } from '../src/utils/followUps.ts';

test('a follow-up stays on the day the user picked', () => {
  assert.equal(dayKey('2026-12-28 00:30'), '2026-12-28');
  assert.equal(dayKey('2026-12-28'), '2026-12-28');
  assert.equal(dayKey(new Date(2026, 11, 28)), '2026-12-28');
  assert.equal(dayKey(''), '');
});

test('the journey next step wins over an older follow-up date', () => {
  assert.equal(followUpAt({ nextStepAt: '2026-12-29 10:00', nextFollowUp: '2026-12-20' }), '2026-12-29 10:00');
});

test('due list separates missed days from today and orders by time', () => {
  const now = new Date(2026, 11, 26, 15, 0);
  const { missed, today } = dueFollowUps(
    [
      { id: 'later', nextFollowUp: '2026-12-26 18:00' },
      { id: 'earlier', nextStepAt: '2026-12-26 09:00' },
      { id: 'missed', nextFollowUp: '2026-12-24' },
      { id: 'future', nextFollowUp: '2026-12-28 11:00' },
      { id: 'none' }
    ],
    now
  );
  assert.deepEqual(missed.map((l) => l.id), ['missed']);
  assert.deepEqual(today.map((l) => l.id), ['earlier', 'later']);
});
