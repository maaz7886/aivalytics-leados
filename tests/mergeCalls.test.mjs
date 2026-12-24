import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCallActivities } from '../src/utils/mergeCalls.ts';

const row = (id, timestamp, leadId = 'lead-1') => ({ id, leadId, timestamp });

test('a call this browser saved is not listed again from the lead notes', () => {
  const merged = mergeCallActivities([row('call-1', 't1')], [row('note-1', 't1')]);
  assert.deepEqual(merged.map((c) => c.id), ['call-1']);
});

test('rows that were already doubled in the browser are cleaned up', () => {
  const merged = mergeCallActivities([row('note-1', 't1'), row('call-1', 't1')], [row('note-1', 't1')]);
  assert.deepEqual(merged.map((c) => c.id), ['call-1']);
});

test('calls made elsewhere or at another time are all kept', () => {
  const merged = mergeCallActivities(
    [row('call-1', 't1')],
    [row('note-2', 't2'), row('note-3', 't1', 'lead-2')]
  );
  assert.deepEqual(merged.map((c) => c.id), ['note-2', 'note-3', 'call-1']);
});
