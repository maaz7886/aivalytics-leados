import test from 'node:test';
import assert from 'node:assert/strict';
import { pastCallNotes } from '../src/utils/remarks.ts';

test('call notes keep what was written and drop the wrapping', () => {
  const [logged, empty, quick] = pastCallNotes([
    { id: 'a', rawNotes: '[Outcome: Interested] Wants the weekend batch\nAsked about EMI | Next: Call (2027-01-02 11:00)' },
    { id: 'b', rawNotes: '[Outcome: Did Not Receive Call] Direct outreach call placed' },
    { id: 'c', rawNotes: 'Call her after 6 PM' }
  ]);
  assert.equal(logged.outcome, 'Interested');
  assert.equal(logged.text, 'Wants the weekend batch\nAsked about EMI');
  assert.equal(logged.nextAt, '2027-01-02 11:00');
  assert.equal(empty.text, '');
  assert.equal(quick.outcome, undefined);
  assert.equal(quick.text, 'Call her after 6 PM');
});

test('a lead with no calls has no notes', () => {
  assert.deepEqual(pastCallNotes(undefined), []);
});

test('notes are listed by the date of the call, newest first', () => {
  const notes = pastCallNotes([
    { id: 'old', date: '2026-12-01T10:00:00.000Z', rawNotes: 'written up late' },
    { id: 'new', date: '2026-12-20T10:00:00.000Z', rawNotes: 'recent' }
  ]);
  assert.deepEqual(notes.map((n) => n.id), ['new', 'old']);
});

test('the other outcomes of a call are listed beside the main one', () => {
  const [note] = pastCallNotes([{ rawNotes: '[Outcome: Interested] [Also: Details sent] Sent the deck' }]);
  assert.equal(note.also, 'Details sent');
  assert.equal(note.text, 'Sent the deck');
});
