import test from 'node:test';
import assert from 'node:assert/strict';
import { latestSentMarks, SENT_ITEMS } from '../src/utils/sentMarks.ts';

test('there is a tick for the after-call messages, days 3, 5 and 7 and the card', () => {
  assert.deepEqual(SENT_ITEMS.map((i) => i.key), ['after_call', 'day3', 'day5', 'day7', 'offer_card']);
});

test('the newest saved row for each item wins', () => {
  const marks = latestSentMarks([
    { details: { key: 'day3', checked: false } },
    { details: { key: 'offer_card', checked: true } },
    { details: { key: 'day3', checked: true } },
    { details: null }
  ]);
  assert.deepEqual(marks, { day3: false, offer_card: true });
});
