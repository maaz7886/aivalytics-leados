import test from 'node:test';
import assert from 'node:assert/strict';
import { latestSentMarks, sentLabels, sentMarksByLead, SENT_ITEMS } from '../src/utils/sentMarks.ts';

test('there is a tick for the after-call messages, days 3, 5 and 7 and the card', () => {
  assert.deepEqual(SENT_ITEMS.map((i) => i.key), ['after_call', 'day3', 'day5', 'day7', 'offer_card']);
});

test('the newest saved row for each item wins and keeps who ticked it', () => {
  const marks = latestSentMarks([
    { details: { key: 'day3', checked: false } },
    { details: { key: 'offer_card', checked: true }, performed_by_name: 'Sample Rep', created_at: '2026-12-25T10:00:00Z' },
    { details: { key: 'day3', checked: true } },
    { details: null }
  ]);
  assert.equal(marks.day3.checked, false);
  assert.deepEqual(marks.offer_card, { checked: true, by: 'Sample Rep', at: '2026-12-25T10:00:00Z' });
  assert.deepEqual(sentLabels(marks), ['Personalised card sent']);
});

test('ticks are counted separately for each lead', () => {
  const byLead = sentMarksByLead([
    { lead_id: 'a', details: { key: 'day3', checked: true } },
    { lead_id: 'b', details: { key: 'day5', checked: true } },
    { lead_id: 'a', details: { key: 'day7', checked: true } }
  ]);
  assert.equal(sentLabels(byLead.a).length, 2);
  assert.equal(sentLabels(byLead.b).length, 1);
  assert.deepEqual(sentLabels(byLead.c), []);
});
