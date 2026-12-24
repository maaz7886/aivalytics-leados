import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDbTimestamp, lastCallOutcome, toDbTimestamp } from '../src/utils/followUp.ts';

process.env.TZ = 'Asia/Kolkata';

test('follow-up time is sent to the database with its timezone', () => {
  assert.equal(toDbTimestamp('2027-01-05 11:30'), '2027-01-05T06:00:00.000Z');
  assert.equal(toDbTimestamp(undefined), null);
});

test('follow-up time reads back as the time that was typed', () => {
  assert.equal(fromDbTimestamp('2027-01-05T06:00:00+00:00'), '2027-01-05 11:30');
  assert.equal(fromDbTimestamp(null), undefined);
});

test('the newest logged call outcome is the selected one', () => {
  const history = [
    { rawNotes: 'A note without an outcome' },
    { rawNotes: '[Outcome: No answer] Direct outreach call placed' },
    { rawNotes: '[Outcome: Connected] Spoke' }
  ];
  assert.equal(lastCallOutcome(history), 'No answer');
  assert.equal(lastCallOutcome(undefined), null);
});
