import test from 'node:test';
import assert from 'node:assert/strict';
import { getFollowUpMessages } from '../src/utils/offeringTemplates.ts';

test('follow-up messages are for days 3, 5 and 7 and greet by first name', () => {
  const messages = getFollowUpMessages('Sample Person');
  assert.deepEqual(messages.map((m) => m.day), [3, 5, 7]);
  assert.ok(messages.every((m) => m.text.startsWith('Hi Sample,')));
});

test('the simulation link is left blank for the caller', () => {
  assert.ok(getFollowUpMessages('Sample Person')[0].text.endsWith('Start here: '));
});

test('the offer quotes the booking amount and start date, but no seats or scholarship', () => {
  const offer = getFollowUpMessages('')[2].text;
  assert.match(offer, /₹8,999/);
  assert.match(offer, /9 January 2027/);
  assert.doesNotMatch(offer, /seats left|seats available|scholarship|LPA/i);
});
