import test from 'node:test';
import assert from 'node:assert/strict';
import { offerCardDetails, printableSeats, startDateHasPassed } from '../src/utils/offerCard.ts';

test('the card carries only details the lead really has', () => {
  assert.deepEqual(offerCardDetails({ fullName: ' Sample Person ', currentRole: 'Analyst', yearsOfExperience: 0 }), {
    name: 'Sample Person',
    role: 'Analyst',
    experience: '',
    city: '',
    goal: ''
  });
});

test('import filler is left off and form codes are readable', () => {
  const filler = offerCardDetails({
    fullName: 'Sample Person',
    currentRole: 'Candidate',
    yearsOfExperience: 3,
    primaryGoal: 'increase_my_earning_potential'
  });
  assert.deepEqual([filler.role, filler.experience, filler.goal], ['', '', '']);
  const real = offerCardDetails({ currentRole: 'project_/_program_management' });
  assert.equal(real.role, 'Project / program management');
});

test('values the sheet sync fills into blank cells are left off', () => {
  const sheet = offerCardDetails({ currentRole: 'Professional', city: 'Bengaluru', yearsOfExperience: 3 });
  assert.deepEqual([sheet.role, sheet.city, sheet.experience], ['', '', '']);
  const real = offerCardDetails({ city: 'Pune', yearsOfExperience: 5 });
  assert.deepEqual([real.city, real.experience], ['Pune', '5 years']);
});

test('only possible seat counts are printed, and a past start date is noticed', () => {
  assert.deepEqual(['15', '45', '-3', '0', '', '2.5'].map(printableSeats), ['15', '', '', '', '', '']);
  assert.equal(startDateHasPassed('9 January 2027', new Date(2026, 11, 25)), false);
  assert.equal(startDateHasPassed('9 January 2027', new Date(2027, 0, 10)), true);
});
