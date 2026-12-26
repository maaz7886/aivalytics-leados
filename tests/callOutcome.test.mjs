import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionSummary, planCallOutcome } from '../src/utils/callOutcome.ts';

test('a missed call never moves a lead back from a later stage', () => {
  assert.deepEqual(planCallOutcome('Did Not Receive Call', 'New', 'New Lead', 0, false), { stage: 'Contacting' });
  assert.deepEqual(planCallOutcome('Did Not Receive Call', 'Pitched', 'Pitched', 0, false), { stage: 'Pitched' });
});

test('a connected call after the pitch counts as a follow-up', () => {
  assert.deepEqual(planCallOutcome('Need More Information', 'Follow-up', 'Follow-Up 1', 1, false), {
    stage: 'Follow-Up 2',
    followUpNumber: 2
  });
  assert.deepEqual(planCallOutcome('Interested', 'Contacting', 'Contacting', 0, true), { stage: 'Pitched' });
});

test('exit outcomes leave the funnel and other calls do not reopen it', () => {
  assert.equal(planCallOutcome('Not Interested', 'Qualified', 'Interested', 0, false).stage, 'Not Interested');
  assert.equal(planCallOutcome('Interested', 'Nurture', 'Nurture', 0, false).stage, 'Nurture');
});

test('only connected calls are counted', () => {
  const history = [
    { date: '2026-12-20T10:00:00Z', rawNotes: '[Outcome: Did Not Receive Call] x' },
    { date: '2026-12-19T10:00:00Z', rawNotes: '[Outcome: Interested] x' },
    { date: '2026-12-18T10:00:00Z', rawNotes: '[Outcome: Connected] x' },
    { date: '2026-12-21T10:00:00Z', rawNotes: 'A note' }
  ];
  assert.deepEqual(connectionSummary(history), { count: 2, lastAt: '2026-12-19T10:00:00Z' });
});

test('a connected call can carry several outcomes, a closing one stands alone', async () => {
  const { toggleOutcome, primaryOutcome } = await import('../src/utils/callOutcome.ts');
  let picked = toggleOutcome([], 'Details Sent on WhatsApp');
  picked = toggleOutcome(picked, 'Interested');
  assert.deepEqual(picked, ['Details Sent on WhatsApp', 'Interested']);
  assert.equal(primaryOutcome(picked), 'Interested');
  assert.deepEqual(toggleOutcome(picked, 'Interested'), ['Details Sent on WhatsApp']);
  assert.deepEqual(toggleOutcome(picked, 'Not Interested'), ['Not Interested']);
  assert.deepEqual(toggleOutcome(['Not Interested'], 'Qualified'), ['Qualified']);
});
