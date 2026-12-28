import test from 'node:test';
import assert from 'node:assert/strict';
import { searchLeads } from '../src/utils/leadSearch.ts';

const leads = [
  { fullName: 'Asha Sample', phone: '+91 90000 11111', email: 'asha@example.com' },
  { fullName: 'Ravi Example', phone: '+919000022222' }
];

test('finds a lead by name, email or phone digits', () => {
  assert.equal(searchLeads(leads, 'rav')[0].fullName, 'Ravi Example');
  assert.equal(searchLeads(leads, 'asha@')[0].fullName, 'Asha Sample');
  assert.equal(searchLeads(leads, '90000 22222')[0].fullName, 'Ravi Example');
});

test('an empty or unmatched search finds nothing', () => {
  assert.deepEqual(searchLeads(leads, '  '), []);
  assert.deepEqual(searchLeads(leads, 'zzz'), []);
});
