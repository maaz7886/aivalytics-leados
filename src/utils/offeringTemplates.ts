// src/utils/offeringTemplates.ts

export const AI_PM_PROGRAM_FEE = 68999;
export const WORKSHOP_PROGRAM_FEE = 6999;

export function getProgramFee(
  programs: Array<{ id: string; price?: number }> | undefined,
  programId?: string | null
): number {
  const id = (programId || '').toLowerCase();
  const match = programs?.find((p) => p.id.toLowerCase() === id);
  if (match && typeof match.price === 'number' && match.price > 0) {
    return match.price;
  }
  if (id === 'workshop-3day' || id === 'ai-builder') {
    return WORKSHOP_PROGRAM_FEE;
  }
  return AI_PM_PROGRAM_FEE;
}

export function isEnrolledLead(lead: {
  crmStage?: string;
  paymentStatus?: string;
  leadStage?: string;
  paymentState?: string;
}): boolean {
  return (
    lead.crmStage === 'Converted' ||
    lead.paymentStatus === 'Paid' ||
    lead.leadStage === 'Paid / Enrolled' ||
    lead.paymentState === 'Paid in full'
  );
}

/**
 * Summarize revenue strictly from recorded payments (`amountPaid > 0`).
 * Never substitutes catalog program fees for missing payment records.
 */
export function summarizeRecordedRevenue(
  leads: Array<{
    amountPaid?: number | string | null;
    crmStage?: string;
    paymentStatus?: string;
    leadStage?: string;
    paymentState?: string;
  }>
): {
  totalRecorded: number;
  recordedCount: number;
  unrecordedEnrolledCount: number;
} {
  let totalRecorded = 0;
  let recordedCount = 0;
  let unrecordedEnrolledCount = 0;

  for (const lead of leads) {
    const paid = Number(lead.amountPaid || 0);
    const enrolled = isEnrolledLead(lead);
    if (paid > 0) {
      totalRecorded += paid;
      if (enrolled) recordedCount += 1;
    } else if (enrolled) {
      unrecordedEnrolledCount += 1;
    }
  }

  return { totalRecorded, recordedCount, unrecordedEnrolledCount };
}

/**
 * Calculate AI-PM 10% commission strictly from recorded `amountPaid` so
 * fee updates never retroactively inflate payouts on past enrollments.
 */
export function calculateAiPmCommission(amountPaid?: number | string | null): number {
  const paid = Number(amountPaid || 0);
  if (paid <= 0) return 0;
  return Math.round(paid * 0.1);
}

export interface OfferingDefinition {
  id: 'workshop-3day' | 'ai-pm';
  name: string;
  shortName: string;
  badge: string;
  duration: string;
  schedule: string;
  price: number;
  regularPrice: number;
  description: string;
  keyHighlights: string[];
  certifications?: string[];
  targetAudience: string;
}

export const CORE_OFFERINGS: Record<'workshop-3day' | 'ai-pm', OfferingDefinition> = {
  'workshop-3day': {
    id: 'workshop-3day',
    name: 'AI Native Builder Program',
    shortName: 'AI Builder',
    badge: 'Hands-on Sprint',
    duration: 'Weekend Sprint',
    schedule: 'Friday Evening (7:00 PM – 10:00 PM IST) • Saturday (10:00 AM – 6:00 PM IST) • Sunday (10:00 AM – 6:00 PM IST)',
    price: 6999,
    regularPrice: 9999,
    description: 'An intensive, hands-on sprint where professionals build production-ready autonomous AI agents from scratch.',
    keyHighlights: [
      'Build 3 live production AI agents (Research, Workflow Automation, Multi-Modal)',
      'Hands-on orchestration with n8n, Claude 3.5 Sonnet & OpenAI API',
      'Live code reviews & troubleshooting by senior AI engineers',
      'Community access & production agent templates repository'
    ],
    targetAudience: 'Working Professionals, Tech Enthusiasts, PMs, Engineers, Founders looking to build immediately.'
  },
  'ai-pm': {
    id: 'ai-pm',
    name: 'AI Native PM Program',
    shortName: 'AI-Native PM',
    badge: 'Flagship 3-Month Master Program',
    duration: '3 Months',
    schedule: 'Every Saturday & Sunday (10:00 AM – 1:00 PM IST) + Midweek Strategy Office Hours',
    price: AI_PM_PROGRAM_FEE,
    regularPrice: AI_PM_PROGRAM_FEE,
    description: 'The premier industry-accredited program designed to transform Product & Project Managers into elite AI-Native PMs through 4 recognized industry certifications.',
    certifications: [
      'Certification 1: AI-Native Product Ideation & PRD Engineering',
      'Certification 2: Multi-Agent Workflows & Autonomous PM Systems',
      'Certification 3: Data-Driven AI Product Metrics & Continuous Evaluation',
      'Certification 4: Production AI Agent Capstone & Executive Defense'
    ],
    keyHighlights: [
      '4 Industry-recognized certifications across 12 intensive weeks',
      '1-on-1 strategy sessions with Maaz & Senior AI Product Leaders',
      'Comprehensive Capstone Project deployed to production portfolio',
      'Executive career positioning, resume overhaul, and hiring partner referrals'
    ],
    targetAudience: 'Product Managers, Project Managers, Engineering Managers, Consultants, and Senior Leaders.'
  }
};

/**
 * 1. AI Builder Program (₹6,999): In-Call Direct Sale & WhatsApp
 */
export const WORKSHOP_DIRECT_SALE_SCRIPT = {
  hook: "Hi [Name], I noticed you recently registered interest in learning hands-on AI building. I'm calling directly because our upcoming cohort is capping seats soon!",
  valuePitch: "In our AI Native Builder Program, you will build 3 real autonomous AI agents from scratch with live guidance from our senior AI architects.",
  inCallClose: "The regular enrollment fee is ₹9,999, but while I have you on the call right now, I can lock in your seat at ₹6,999. Can I drop the official seat confirmation link to your WhatsApp?",
  objectionNoTime: "That's exactly why we designed it for weekend delivery—zero disruption to your weekday job. Plus, all recordings and builder repositories are yours with lifetime access.",
  objectionBudget: "At ₹6,999 for complete hands-on agent building with live mentors, you gain practical proficiency that immediately elevates your earning power."
};

export function getWorkshopDirectSaleWhatsApp(leadName: string, batchDate?: string): string {
  const firstName = leadName.split(' ')[0] || leadName;
  const timing = batchDate || 'Upcoming Weekend Cohort';
  return `Hi ${firstName}! Great speaking with you on the call just now.

Here are the confirmed details for your seat in the *AI Native Builder Program*:

📅 *Schedule (${timing})*:
• Friday Evening: 7:00 PM – 10:00 PM IST
• Saturday Full Day: 10:00 AM – 6:00 PM IST
• Sunday Full Day: 10:00 AM – 6:00 PM IST

🚀 *What You Will Build*:
1. Autonomous Research & Data Synthesis Agent
2. Multi-Step Workflow Automation Engine (n8n & LLMs)
3. Production Multi-Modal AI Assistant

💳 *Enrollment Fee*: ₹6,999 (Regular ₹9,999)
⚡ *Official Secure Seat Checkout*: https://pages.razorpay.com/aiv-ai-builder

Once your enrollment is completed, your onboarding checklist and community lounge access will be activated immediately. Let me know once done!`;
}

/**
 * 2. AI Builder: Webinar Flow & Replay (No-Show 2nd Chance)
 */
export const WEBINAR_INVITATION_SCRIPT = {
  transition: "Let me invite you to our upcoming Live AI Masterclass where you can see our live demos and curriculum first.",
  pitch: "In this 75-minute live masterclass, our Lead AI Architect walks through how modern AI agents work and demonstrates live workflows.",
  close: "Let me lock in your complimentary pass right now and send the joining link to your WhatsApp."
};

export function getWebinarInviteWhatsApp(leadName: string, webinarDate?: string, webinarLink?: string): string {
  const firstName = leadName.split(' ')[0] || leadName;
  const dateStr = webinarDate || 'Upcoming Wednesday • 8:00 PM IST';
  const linkStr = webinarLink || 'https://meet.google.com/aiv-free-masterclass';
  return `Hi ${firstName}! As agreed on our call, here is your confirmed guest pass for our upcoming *Free AI Masterclass*:

📅 *Date & Time*: ${dateStr}
⏱️ *Duration*: 75 Minutes (Live Interactive Masterclass)
🔗 *Joining Link*: ${linkStr}

Add this to your calendar. Looking forward to having you join us live!`;
}

// Backward compatibility aliases
export const FREE_WEBINAR_FALLBACK_SCRIPT = WEBINAR_INVITATION_SCRIPT;
export const getFreeWebinarWhatsApp = getWebinarInviteWhatsApp;

export function getWebinarNoShowReplayWhatsApp(leadName: string, nextWebinarDate?: string): string {
  const firstName = leadName.split(' ')[0] || leadName;
  const nextDate = nextWebinarDate || 'Next Sunday at 11:00 AM IST';
  return `Hi ${firstName}! Noticed you couldn't make it to the Live Masterclass earlier today.

No worries—here is the session replay access so you don't miss out:
▶️ *Replay*: https://aivalytics.io/replay/ai-masterclass

Also, I have reserved a 2nd chance seat for you in our next live session on *${nextDate}*. Reply *CONFIRM* if you want me to lock in this pass!`;
}

/**
 * 3. AI-Native PM Program (₹68,999): The 4 Attempts
 */
export const AI_PM_PROGRAM_SCRIPT = {
  hook: "Hi [Name], reaching out regarding your profile and career transition into AI Product Management.",
  valuePitch: "Our flagship AI-Native PM program spans 3 months and covers 4 comprehensive industry certifications: from AI PRD Engineering, to Multi-Agent Autonomous Architectures, Data-Driven Evaluation, up to an Executive Production Capstone defense.",
  mentorPitch: "Because this is an intensive cohort with limited seats, we recommend scheduling a 15-minute 1-on-1 strategy call with our founder & Lead Mentor, Maaz, to review your transition roadmap.",
  attempt1Hook: "Hi [Name], reaching out regarding your interest in AI Product Management. Our flagship 3-month AI Native PM program transforms PMs into elite AI product leaders with 4 industry certifications.",
  attempt1Close: "Tuition is ₹68,999, payable in full or in two installments. Can I share the enrollment link on your WhatsApp?",
  attempt2Mentor: "Because this program has high selective standards, let's set up a 15-minute 1-on-1 strategy call with our founder & Lead Mentor, Maaz, to review your transition roadmap.",
  attempt3Webinar: "If you'd like to see the complete curriculum defense and agent architectures first, join our 90-minute Zoom Masterclass this weekend.",
  attempt4Fallback: "If ₹68,999 or 3 months is too large a commitment right now, you can start with our weekend AI Native Builder Program for ₹6,999. It gives you immediate hands-on agent building skills and counts as credit toward AI-PM later."
};

export function getMentorMeetingWithMaazWhatsApp(leadName: string, meetingTime?: string): string {
  const firstName = leadName.split(' ')[0] || leadName;
  const timeStr = meetingTime || 'Tomorrow at 6:30 PM IST';
  return `Hi ${firstName}! As discussed, I've tentatively scheduled your 1-on-1 AI-PM strategy session with *Maaz* (Founder & Lead Mentor):

📅 *Date & Time*: ${timeStr}
⏱️ *Duration*: 15 Minutes
📍 *Google Meet Link*: https://meet.google.com/aiv-mentor-maaz

Agenda: Review your background, PM experience, and customized roadmap for transition into AI Product Leadership. See you then!`;
}

export function getAiPmFallbackToBuilderWhatsApp(leadName: string): string {
  const firstName = leadName.split(' ')[0] || leadName;
  return `Hi ${firstName}! Completely understand that the 3-month AI-PM Master Program (₹68,999) might be a larger commitment than you're looking for right now.

As discussed, you can start with our *AI Native Builder Weekend Program* for just *₹6,999*:
• Friday 7 PM – Sunday 6 PM IST
• Build 3 production AI agents in 1 weekend
• 100% of your ₹6,999 fee gets credited toward AI-PM if you choose to upgrade later!

👉 *Lock Your Seat (₹6,999)*: https://pages.razorpay.com/aiv-ai-builder

Let me know once enrolled and I'll confirm your seat!`;
}

export function getAiPmProgramWhatsApp(leadName: string): string {
  const firstName = leadName.split(' ')[0] || leadName;
  return `Hi ${firstName}! Thank you for your interest in our flagship *AI-Native Product Management (AI PM) Program*.

Here is the structural overview of the 3-Month curriculum and 4 Industry Certifications:

📜 *The 4 Industry Certifications*:
1. *AI-Native Product Ideation & PRD Engineering* (Custom GPTs, Claude 3.5, Context Windows)
2. *Multi-Agent Workflows & Autonomous PM Systems* (n8n, Multi-Agent Orchestration, Automation)
3. *Data-Driven AI Product Metrics & Continuous Evaluation* (Eval benchmarks, RAG metrics, latency/cost)
4. *Production AI Agent Capstone & Executive Defense* (Live deployed portfolio agent defense)

⏱️ *Duration*: 3 Months (Weekend Interactive Masterclasses + Midweek Strategy Office Hours)
🎓 *Mentorship*: Weekly 1-on-1 coaching with Maaz & Senior AI Product Leaders
💳 *Tuition*: ₹68,999 (payable in full or in two installments)

⚡ *Curriculum Brochure & Enrollment*: https://aivalytics.io/ai-pm-program
Or reply to this message to schedule your 1-on-1 mentor qualification session!`;
}

/**
 * 4. Post-Webinar Dual Proposal Follow-up
 */
export function getPostWebinarDualProposalWhatsApp(leadName: string): string {
  const firstName = leadName.split(' ')[0] || leadName;
  return `Hi ${firstName}! Thank you for attending our Live AI Masterclass yesterday!

As proposed in the session, you can take your next step with either of our two career tracks:

Option A: *3-Day AI Builder Workshop* (Weekend Sprint)
• Friday 7 PM – Sunday 6 PM IST
• Hands-on build of 3 production AI agents in 1 weekend
• Special Webinar Fee: ₹2,999 (Regular ₹5,999)
👉 *Enroll 3-Day*: https://pages.razorpay.com/aiv-3day-builder

Option B: *AI-Native PM Master Program* (3 Months / 4 Certifications)
• 4 comprehensive certifications in 12 weeks
• 1-on-1 executive mentorship + production capstone portfolio
• Comprehensive career transition to Senior AI PM roles
👉 *Apply AI-PM*: https://pages.razorpay.com/aiv-ai-pm-enroll

Which option aligns best with your current goals? Let me know and I'll confirm your seat!`;
}

/**
 * Lead Journey WhatsApp Templates (Copy & wa.me, no auto-send)
 */
export function getMissedCallWhatsApp(callerName: string): string {
  const repName = callerName || 'AIValytics Admissions';
  return `Hi, this is ${repName} from AIValytics. I just tried calling you about the AI-Native PM programme you showed interest in. When is a good time for a quick 5-minute call today?`;
}

export function getLastTryBeforeNurtureWhatsApp(): string {
  return `Hi, I've tried reaching you a few times about the AI-Native PM programme. I don't want to keep disturbing you, so this is my last message for now. If you're still interested, just reply "Yes" and I'll call you at a time that suits you.`;
}

export function getCloseTheFileWhatsApp(): string {
  return `Hi, I haven't heard back from you, so I'm guessing the timing isn't right, and that's completely fine.

Before I close your file, can you tell me which one fits best?
1. I want to join, please call me
2. I'm interested, but not for this batch
3. Not interested, thanks

Just reply 1, 2 or 3. Either way, thank you for your time.

AIValytics
7774978867`;
}

/**
 * Messages for later days of the journey, copied by the caller when each is due.
 */
export function getFollowUpMessages(fullName: string): Array<{ id: string; day: number; title: string; text: string }> {
  const firstName = (fullName || '').trim().split(/\s+/)[0] || 'there';
  return [
    {
      id: 'followup_day3',
      day: 3,
      title: 'Have you tried the simulation?',
      text: `Hi ${firstName}, have you tried the simulation yet? You step in as the Project Manager: talk to virtual stakeholders, find out what's really going wrong and decide what to do next.

Start here: `
    },
    {
      id: 'followup_day5',
      day: 5,
      title: 'How did it go?',
      text: `Hi ${firstName}, how did the simulation go? Which decision did you find hardest? Reply here and we'll go through it on a quick call.`
    },
    {
      id: 'followup_day7',
      day: 7,
      title: 'The offer',
      text: `Hi ${firstName}, the next AI-Native PM Programme session starts on 9 January 2027.

Programme fee: ₹68,999 (in full or in two instalments)
Booking amount: ₹8,999

Would you like to book your seat? Reply here and I'll help you with the next step.`
    }
  ];
}

/**
 * Messages sent right after a connected call, in the order they are sent.
 */
export function getAfterCallMessages(fullName: string): Array<{ id: string; title: string; text: string }> {
  const firstName = (fullName || '').trim().split(/\s+/)[0] || 'there';
  return [
    {
      id: 'after_call_project',
      title: 'What you will build',
      text: `Many people ask us: "What will I actually build in the AI-Native PM Programme?" Here's a real example 👇

First, the context
In the programme we learn from real AI-native companies. One case study we take is Wispr Flow, an AI voice-to-text tool.

* Valued at around $2 billion
* Only around 100 people work there
* Revenue grew 150%+ every quarter, four quarters in a row
* Sales and marketing run by a very small team

A traditional company growing this fast would hire hundreds of people. So how does Wispr do it? That's what we decode first. Then we look at how a company like this builds its own internal AI tool to manage sales, and that becomes your project.

How you learn
You earn 4 certifications: AI Fundamentals → AI Agents & Orchestration → Project Management → Product Management. You don't learn them as separate theory. You use all four together on one real project.

Your project: an internal AI sales tool for Wispr Flow (case study)

1️⃣ The problem
The CEO tells you: "Our sales team spends too much time finding the right customers. Build something to help us sell more."

2️⃣ Understand it
Before building anything, you find out what's really slowing the sales team down.

3️⃣ Talk to the people involved
* The sales team who will use it: what do they actually need?
* The tech team who will build it: what's possible, and how long will it take?
* The CEO and security team: what's the goal, and what must stay safe?

4️⃣ Plan it like a project manager
Project charter, small tasks, timelines, risks, and who is responsible for what.

5️⃣ Build it in 3 versions (no coding needed)
* Version 1: a simple visual prototype, to show the idea and get feedback
* Version 2: a working AI workflow, to prove the logic works
* Version 3: a complete internal tool the sales team can use every day

6️⃣ Get people to use it
Present it to the CEO, handle pushback from the team, run a small trial and measure the results.

The result
You do product management end to end, from a one-line business problem to a working product people actually use. And it goes into your portfolio, so in your next interview you can show it, not just talk about it.

This is just one of 10 practical projects you'll build with us.

Want to know which batch suits you best? Just reply here or call us.

AIValytics
7774978867`
    },
    {
      id: 'after_call_lms',
      title: 'LMS and simulation access',
      text: `Hi ${firstName},
We're giving you exclusive access to the AIValytics Learning Management System (LMS) to experience our AI-Native PM Program before enrolling.
The program is structured around four core certifications:

1. AI Fundamentals
2. AI Agents & Orchestration
3. AI-Native Project Management
4. AI-Native Product Management

Our learning approach combines live instructor-led sessions, hands-on projects and interactive business simulations.
In the simulation, you'll step into the role of a Project Manager, interact with virtual stakeholders, investigate business problems, make strategic decisions, and manage AI-powered projects from initiation to closure.
Throughout the program, you'll work on 10 hands-on projects and build your own professional portfolio.
Access the LMS: 
Explore the platform and experience how we make AI-Native Project Management practical and industry-relevant.`
    },
    {
      id: 'after_call_simulation',
      title: 'A taste of the simulation',
      text: `Hi ${firstName}, here is a taste of the simulation. You are the Project Manager.

CEO: "Our sales team spends too long finding the right customers. Fix it."
Sales Lead: "We don't need another dashboard. We need better leads."

What do you do first?
1. Start building
2. Talk to the sales team
3. Write the plan

Reply 1, 2 or 3 and tell me why.`
    }
  ];
}
