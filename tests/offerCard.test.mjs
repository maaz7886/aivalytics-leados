import test from 'node:test';
import assert from 'node:assert/strict';
import { offerCardDetails } from '../src/utils/offerCard.ts';

test('the card carries only details the lead really has', () => {
  assert.deepEqual(offerCardDetails({ fullName: ' Sample Person ', currentRole: 'Analyst', yearsOfExperience: 0 }), {
    name: 'Sample Person',
    role: 'Analyst',
    experience: '',
    city: '',
    goal: '',
    challenge: ''
  });
});
