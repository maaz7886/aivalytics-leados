// src/utils/stageGuidance.ts
import { AI_PM_PROGRAM_FEE } from './offeringTemplates';

// What the caller does at each stage (from the "Lead Journey" doc).
export const STAGE_GUIDANCE: Record<number, string[]> = {
  1: [
    'Call at different times: morning, lunch, evening.',
    'After every missed call, send the no-answer WhatsApp.'
  ],
  2: [
    'Need: what is their gap, and the hardest part of their day?',
    `Budget: are they comfortable investing ₹${AI_PM_PROGRAM_FEE.toLocaleString('en-IN')} in their career?`,
    'Authority: do they decide, or does someone else (family, company)?',
    'Timeline: can they start in the next batch?'
  ],
  3: [
    `One pain from their day → one thing they will build → one mentor → the price (₹${AI_PM_PROGRAM_FEE.toLocaleString('en-IN')}) → stay quiet for 8 seconds.`,
    'Not yet? Book one with a date: recorded demo (callback in 24 hours), next live session, or 15 minutes with Maaz.'
  ],
  4: [
    'Follow-up 1: "What did you think of the demo or session?" Then ask again.',
    'Follow-up 2: answer their one real worry.',
    'Follow-up 3: the real deadline (batch start, seats, or the one discount).'
  ],
  5: [
    'Send the "close the file" WhatsApp and make one call.',
    'Give them permission to say no. No or silence moves them to Nurture.'
  ]
};
