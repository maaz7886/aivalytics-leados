import test from 'node:test';
import assert from 'node:assert/strict';
import { offerCardDetails, printableSeats, startDateHasPassed, offerPrice } from '../src/utils/offerCard.ts';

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

test('the discount follows the offered price and is never rounded up', () => {
  assert.deepEqual(offerPrice('68999'), { price: 68999, saving: 0, percentOff: 0 });
  assert.deepEqual(offerPrice('49999'), { price: 49999, saving: 19000, percentOff: 27 });
  assert.deepEqual(offerPrice('34,999'), { price: 34999, saving: 34000, percentOff: 49 });
  for (const bad of ['', 'abc', '8998', '69000', '40000.5']) assert.equal(offerPrice(bad), null);
});
