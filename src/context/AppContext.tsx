// @ts-nocheck
// src/context/AppContext.tsx
import React, { createContext, useContext, useState, useEffect } from 'react';
import { AI_PM_PROGRAM_FEE, getProgramFee } from '../utils/offeringTemplates';
import { mergeCallActivities } from '../utils/mergeCalls';
import type {
  Lead,
  Task,
  Program,
  IntegrationItem,
  Stage,
  CallActivity,
  Salesperson,
  LeadLifecycleStage,
  ActivityOutcome,
  PaymentState,
  NextTask,
  ActivityRecord,
  PaymentRecord,
  MentorMeeting,
  DemoSession,
  DirectSale,
  OutreachCadence,
  TimelineEvent,
  SyncLog,
  CustomField,
  CustomFieldType,
  ContactFieldValue,
  Submission,
  QuestionAnswer,
  MappingTemplate,
  ImportBatch,
  ImportBatchConflict,
  QuestionBankItem,
  ScoringRule
} from '../types';
import { ingestLeadRows } from '../services/leadIngestionService';
import {
  supabase,
  fetchLeadsFromSupabase,
  insertBulkLeadsToSupabase,
  insertLeadToSupabase,
  updateLeadInSupabase,
  saveLeadNotesToSupabase,
  updateBulkLeadsInSupabase,
  updateLeadStageInSupabase,
  deleteLeadsWithResultFromSupabase,
  deleteBulkLeadsFromSupabase,
  fetchProgramsFromSupabase,
  upsertProgramInSupabase,
  fetchTasksFromSupabase,
  upsertTaskInSupabase,
  deleteTaskFromSupabase,
  insertTimelineEventToDb,
  fetchTimelineForLead,
  insertCallRecordToDb,
  insertStageHistoryToDb,
  fetchSyncLogsFromDb
} from '../lib/supabase';

export function mapCrmStageToLifecycle(crmStage: Stage): {
  leadStage: LeadLifecycleStage;
  activityOutcome?: ActivityOutcome;
  paymentState: PaymentState;
} {
  switch (crmStage) {
    case 'New Lead':
      return { leadStage: 'New', paymentState: 'No payment request' };
    case 'Contacting':
    case 'Call Pending':
    case 'Did Not Pick The Call':
    case 'Did Not Receive Call':
      return { leadStage: 'Contacting', activityOutcome: 'No answer', paymentState: 'No payment request' };
    case 'Connected':
      return { leadStage: 'Connected', activityOutcome: 'Connected', paymentState: 'No payment request' };
    case 'Interested':
      return { leadStage: 'Connected', activityOutcome: 'Interested', paymentState: 'No payment request' };
    case 'Details Sent on WhatsApp':
      return { leadStage: 'Connected', activityOutcome: 'WhatsApp sent', paymentState: 'No payment request' };
    case 'Call Later':
      return { leadStage: 'Contacting', activityOutcome: 'Call later', paymentState: 'No payment request' };
    case 'Follow-Up 1':
    case 'Follow-Up 2':
    case 'Follow-Up 3':
      return { leadStage: 'Contacting', activityOutcome: 'Follow-up scheduled', paymentState: 'No payment request' };
    case 'Qualified':
      return { leadStage: 'Qualified', activityOutcome: 'Connected', paymentState: 'No payment request' };
    case 'Pitched':
    case 'Payment Discussion':
    case 'Payment Pending':
      return { leadStage: 'Payment Pending', paymentState: 'Payment link sent' };
    case 'Nurture':
      return { leadStage: 'Nurture', activityOutcome: 'Follow-up scheduled', paymentState: 'No payment request' };
    case 'Mentor Session Scheduled':
      return { leadStage: 'Session Scheduled', activityOutcome: 'Follow-up scheduled', paymentState: 'No payment request' };
    case 'Demo Session Scheduled':
      return { leadStage: 'Session Scheduled', activityOutcome: 'WhatsApp sent', paymentState: 'No payment request' };
    case 'Joined Session':
      return { leadStage: 'Session Completed', activityOutcome: 'Connected', paymentState: 'No payment request' };
    case 'Converted':
      return { leadStage: 'Paid / Enrolled', paymentState: 'Paid in full' };
    case 'Not Interested':
    case 'Lost':
      return { leadStage: 'Closed Lost', activityOutcome: 'Not interested', paymentState: 'No payment request' };
    case 'Unqualified':
      return { leadStage: 'Unqualified', paymentState: 'No payment request' };
    default:
      return { leadStage: 'New', paymentState: 'No payment request' };
  }
}

export function isAiPmProgram(programId?: string, programName?: string): boolean {
  const pId = (programId || '').toLowerCase();
  const pName = (programName || '').toLowerCase();
  return (
    pId === 'ai-pm' ||
    pName.includes('ai-pm') ||
    pName.includes('ai pm') ||
    pName.includes('project management') ||
    pName.includes('product management')
  );
}

export function isAiBuilderWebinarProgram(programId?: string, programName?: string): boolean {
  const pId = (programId || '').toLowerCase();
  const pName = (programName || '').toLowerCase();
  return (
    pId === 'ai-builder' ||
    pId === 'workshop-3day' ||
    pName.includes('builder') ||
    pName.includes('webinar') ||
    pName.includes('workshop')
  );
}

export function migrateRepName(oldName?: string | null): string {
  if (!oldName) return 'Yameen';
  const clean = oldName.trim();
  if (clean === 'Alex Rivera' || clean.toLowerCase() === 'yamin') return 'Yameen';
  if (clean === 'Sarah Chen') return 'Hari';
  if (clean === 'Marcus Vance' || clean.toLowerCase() === 'qurrat') return 'Khurram';
  if (clean === 'Priya Sharma' || clean === 'David Kim' || clean === 'Sam Miller') return 'Jay';
  return clean;
}

export function canManageLeads(user?: Salesperson | null): boolean {
  if (!user) return false;
  if (user.role === 'Admin') return true;
  const name = (user.name || '').trim().toLowerCase();
  const email = (user.email || '').trim().toLowerCase();
  return name === 'yameen' || name === 'yamin' || email.startsWith('yameen@') || email.startsWith('yamin@');
}

export function normalizeLeadArchitecture(lead: Lead): Lead {
  const mapped = mapCrmStageToLifecycle(lead.crmStage || 'New Lead');
  const leadStage: LeadLifecycleStage = lead.leadStage || mapped.leadStage;
  const paymentState: PaymentState = lead.paymentState || mapped.paymentState;
  const lastActivityOutcome: ActivityOutcome = lead.lastActivityOutcome || mapped.activityOutcome || 'No answer';
  let assigned = migrateRepName(lead.assignedSalesperson || 'Yameen');

  // Strict Program Access Rule: AI Native PM leads only route to authorized reps (Yameen / Maaz)
  const isPm = isAiPmProgram(lead.programId, lead.programName);
  if (isPm && ['Hari', 'Jay', 'Khurram', 'Qurrat'].includes(assigned)) {
    assigned = 'Yameen';
  }

  // Ensure next task exists for active leads
  let nextTask = lead.nextTask;
  if (!nextTask && ['New', 'Contacting', 'Connected', 'Qualified', 'Payment Pending'].includes(leadStage)) {
    const due = lead.nextFollowUp || new Date(Date.now() + 86400000).toISOString().substring(0, 16).replace('T', ' ');
    nextTask = {
      id: `task-init-${lead.id}`,
      leadId: lead.id,
      owner: assigned,
      taskType: leadStage === 'New' ? 'Call' : leadStage === 'Payment Pending' ? 'Payment Follow-Up' : 'Call',
      dueDateTime: due,
      priority: lead.leadTemperature === 'Hot' ? 'Critical' : 'High',
      completionStatus: 'Pending',
      notes: leadStage === 'New' ? 'Initial Meta Lead Outreach' : 'Follow-up on inquiry'
    };
  }

  return {
    ...lead,
    assignedSalesperson: assigned,
    leadStage,
    paymentState,
    lastActivityOutcome,
    nextTask: nextTask || null,
    activities: lead.activities || []
  };
}

// Pre-populated realistic demo lead: Arjun Sample & Rahul Sharma
const initialLeads: Lead[] = [
  {
    id: 'lead-demo-arjun-sample',
    fullName: 'Arjun Sample',
    phone: '+919000000001',
    email: 'arjun.sample@example.com',
    city: 'Bengaluru',
    state: 'Karnataka',
    country: 'India',
    source: 'Meta Lead Ads Form',
    metaCampaign: 'AI-PM_Meta_Direct',
    metaAdSet: 'Project_Managers_5-8Yrs',
    metaAd: 'AI_Native_Workflow_Ad',
    campaignId: 'cmp_meta_pm_2026',
    dateCaptured: '2026-09-26 11:30',
    dateOfFillingForm: '2026-09-26',
    createdTime: '2026-09-26 11:30',
    programId: 'ai-pm',
    programName: 'AI-Native Project Management',
    professionalStatus: 'Working Professional',
    currentRole: 'project_/_program_management',
    currentCompany: 'Digital Operations',
    industry: 'Technology & Project Management',
    yearsOfExperience: 6,
    experience: '5–8_years',
    currentResponsibilities: 'Managing project workflows, sprint delivery, and team operations.',
    currentSkillSet: ['Project Management', 'Program Delivery', 'Stakeholder Management'],
    currentAiUsageLevel: 'i_am_not_using_ai_professionally_yet',
    aiUsage: 'i_am_not_using_ai_professionally_yet',
    primaryGoal: 'increase_my_earning_potential',
    goal: 'increase_my_earning_potential',
    desiredRole: 'AI-Native Project & Program Manager',
    expectedTimeline: 'immediately',
    mainChallenge: "i_don't_know_what_ai_skills_are_actually_relevant",
    blocker: "i_don't_know_what_ai_skills_are_actually_relevant",
    whyNow: 'Wants to increase earning potential immediately with relevant AI skills.',
    expectedOutcome: 'Build practical AI agent workflows and advance compensation.',
    comments: 'Form Qualification: 5–8 yrs experience. Not using AI yet. Goal: Increase earning potential. Blocker: irrelevant skills confusion. Investment: ₹34,999 budget objection. Preferred call time: 6 PM – 9 PM.',
    investment: '₹34,999_is_currently_outside_my_budget',
    education: 'Graduate / Professional',
    priority: 'P1',
    qualificationStatus: 'Qualified Prospect',
    objection: '₹34,999 is currently outside my budget',
    preferredBatch: 'Upcoming Cohort',
    preferredContactTime: '6_pm_–_9_pm',
    paymentLink: 'https://pages.razorpay.com/aivalytics-aipm-34999',
    aiRecommendation: 'Position two-installment payment option and focus on immediate earning potential uplift.',
    assignedSalesperson: 'Yameen',
    crmStage: 'New Lead',
    leadTemperature: 'Hot',
    lastContacted: 'Not Contacted',
    nextFollowUp: new Date(Date.now() + 86400000).toISOString().substring(0, 10) + ' 18:00',
    numberOfCalls: 0,
    numberOfFollowUps: 0,
    paymentStatus: 'Unpaid',
    amountPaid: 0,
    enrollmentStatus: 'Not Enrolled',
    fitScore: 92,
    intentScore: 90,
    leadScore: 91,
    leadHealthScore: 95,
    aiSummary: 'Arjun is a seasoned PM with 5–8 years experience looking to increase earning potential immediately. Main hurdle is understanding which AI skills are genuinely relevant, plus price sensitivity around the fee. Recommended approach: demonstrate tangible agentic PM workflows and offer payment in full or in two installments.',
    nextBestAction: 'Place call between 6 PM – 9 PM. Pitch ROI on earning potential and address relevance of AI skills for PMs.',
    conversionProbability: 88,
    temperature: 'Hot',
    fitScoreBreakdown: [
      { factor: 'Experience Fit', score: 95, reason: '5–8 years in project & program management is ideal target profile.' },
      { factor: 'Urgency Fit', score: 90, reason: 'Timeline stated as immediately.' }
    ],
    intentScoreBreakdown: [
      { factor: 'Career Urgency', score: 92, reason: 'Wants to increase earning potential immediately.' },
      { factor: 'Budget Objection', score: 70, reason: 'Mentions budget concern; offer two-installment option.' }
    ],
    likelyDesiredOutcome: 'Transition from traditional PM execution to AI-orchestrated delivery with 30-50% earning uplift.',
    recommendedPositioning: 'Position AI-PM as an ROI-generating career catalyst rather than an academic course.',
    recommendedOpening: 'Hi Arjun, saw you are leading program operations and looking to immediately boost your earning potential with practical AI skills. Calling to share how our PMs automate 40% of sprint reporting using agent workflows.',
    discoveryQuestions: [
      'Which daily PM tasks take up most of your bandwidth right now (sprint tracking, stakeholder updates, SOPs)?',
      'If you could automate manual status tracking and lead AI workflows, what salary or role tier are you targeting?'
    ],
    callNotesHistory: []
  },
  {
    id: 'lead-rahul-001',
    fullName: 'Rahul Sharma',
    phone: '+91 98765 43210',
    email: 'rahul.sharma@techcorp.io',
    city: 'Bengaluru',
    state: 'Karnataka',
    country: 'India',
    source: 'Meta Ads',
    metaCampaign: 'IN_PM_AI_Upskill_Q3',
    metaAdSet: 'Exp_7-12_Tech_PMs',
    metaAd: 'Ad_04_PM_Agentic_Workflows',
    campaignId: 'cmp_882391029',
    dateCaptured: '2026-09-12 14:32',
    programId: 'ai-pm',
    programName: 'AI-Native Project Management',
    professionalStatus: 'Working Professional',
    currentRole: 'Project Manager',
    currentCompany: 'TechCorp Solutions',
    industry: 'Technology / SaaS',
    yearsOfExperience: 10,
    currentResponsibilities: 'Managing enterprise software delivery teams, sprint planning, client communications, risk management.',
    currentSkillSet: ['Project Planning', 'Stakeholder Coordination', 'Agile / Scrum', 'Team Management', 'Risk Management'],
    currentAiUsageLevel: 'Intermediate',
    primaryGoal: 'Upskill + Switch Company',
    desiredRole: 'Senior AI Project Manager / Director of AI Operations',
    expectedTimeline: '3–6 months',
    mainChallenge: 'Traditional PM workflows are becoming obsolete. Needs practical AI agent orchestration experience to stay competitive for high-paying roles.',
    whyNow: 'Noticeably slower project cycles compared to AI-first teams in current industry.',
    expectedOutcome: 'Ability to orchestrate multi-agent PM workflows, automate reporting, and lead AI transformation initiatives.',
    comments: 'Super responsive on Meta ad lead form. Submitted full details.',
    investment: '',
        education: '',
        priority: 'P2',
        qualificationStatus: '',
        objection: '',
        preferredBatch: '',
        preferredContactTime: '',
        paymentLink: '',
        aiRecommendation: '',
    assignedSalesperson: 'Yameen',
    crmStage: 'Qualified',
    leadTemperature: 'Hot',
    lastContacted: '2026-09-13 10:15',
    nextFollowUp: '2026-09-14 11:00',
    numberOfCalls: 2,
    numberOfFollowUps: 3,
    paymentStatus: 'Unpaid',
    amountPaid: 0,
    enrollmentStatus: 'Not Enrolled',
    fitScore: 92,
    intentScore: 68,
    fitScoreBreakdown: [
      { factor: 'Career Relevance', score: 95, reason: '10 years PM experience directly maps to advanced AI-PM orchestration.' },
      { factor: 'Professional Background', score: 90, reason: 'SaaS tech background ensures quick grasp of prompt and SOP engineering.' },
      { factor: 'Goal Alignment', score: 92, reason: 'Looking to switch roles with AI positioning.' },
      { factor: 'AI Skill Gap', score: 90, reason: 'High gap between basic ChatGPT usage and agent workflow automation.' }
    ],
    intentScoreBreakdown: [
      { factor: 'Urgency & Timeline', score: 75, reason: '3-6 month window indicates active job search intent.' },
      { factor: 'Engagement Level', score: 85, reason: 'Filled detailed lead form and attended first discovery call.' },
      { factor: 'Objection Severity', score: 55, reason: 'Concerns about program depth vs YouTube self-learning.' },
      { factor: 'Buying Signals', score: 65, reason: 'Asked detailed questions about curriculum modules and practical projects.' }
    ],
    likelyDesiredOutcome: 'Rahul appears to be looking for a way to add AI execution capabilities to his existing project management experience so that he can either progress within his current organization or become more competitive for stronger external opportunities.',
    evidenceLeadProvided: [
      '10 years project management experience',
      'Wants to upskill and switch company',
      'Timeline set for 3-6 months'
    ],
    evidenceAiInterpretation: [
      'Career progression & competitive advantage are primary drivers over foundational PM education.',
      'AI capability will be positioned as an additional execution layer on top of 10 yrs domain experience.'
    ],
    recommendedPositioning: 'Do NOT position this as teaching Rahul project management from scratch. Position the program as adding an AI-native execution layer to the experience he already has.',
    recommendedOpening: 'Rahul, looking at your experience, I don\'t think your biggest requirement is learning project management again. The more interesting question is how you add AI, automation and AI-agent management to the project management experience you already have.',
    discoveryQuestions: [
      'How is AI currently affecting project delivery inside your organization?',
      'What would need to change professionally over the next 12 months for you to consider this year successful?',
      'Are you primarily looking for growth inside your current organization, or are you actively considering a switch?',
      'How frequently are you currently using AI in real project execution?',
      'What would prevent you from making that transition today?'
    ],
    existingSkills: [
      'Project Planning',
      'Stakeholder Coordination',
      'Team Management',
      'Delivery Execution',
      'Risk & Budget Management'
    ],
    aiSkillsToDevelop: [
      'AI-Assisted Project Planning',
      'Multi-Agent Workflow Design',
      'Agent Orchestration',
      'Workflow Automation',
      'SOP Engineering',
      'Automation Opportunity Identification',
      'Human + AI Delegation Models',
      'AI Guardrails & Compliance',
      'AI-Assisted Automated Reporting',
      'AI Transformation Management'
    ],
    whyProgramFits: 'This program is highly relevant because it is specifically designed to build AI execution, automation, and agent-management capabilities on top of existing professional experience rather than replacing previous career knowledge.',
    objections: [
      {
        objection: 'I already have significant PM experience.',
        whyExists: 'Prospect fears the course will waste time teaching basic Agile, Scrum, or PM 101 concepts.',
        recommendedResponse: 'Highlight that 80% of the program focuses on AI agent orchestration, automation tools, and Python/n8n workflow logic specifically designed for experienced managers.',
        questionToAsk: 'When you manage your projects right now, how much time is spent manually chasing status updates vs automated agent flows?'
      },
      {
        objection: 'Can I learn this from YouTube or free courses?',
        whyExists: 'Abundance of generic AI tips on social media creates an illusion of accessibility.',
        recommendedResponse: 'Emphasize production-grade, multi-agent frameworks, hands-on capstone projects, live feedback from AI architects, and cohort network.',
        questionToAsk: 'Have you built a working multi-agent system that autonomously audits a sprint board yet?'
      },
      {
        objection: 'Will this actually help me change jobs?',
        whyExists: 'Prospect needs assurance of market demand for AI-PM capability.',
        recommendedResponse: 'Explain positioning support: portfolio creation, resume optimization for AI-lead roles, and career placement guidance.',
        questionToAsk: 'If you were interviewing tomorrow, how would you demonstrate your AI project management framework?'
      }
    ],
    recommendedNextAction: 'Call within 30 minutes. Focus primarily on career transition and AI relevance. Do not spend excessive time explaining basic PM concepts. Verify whether Rahul is actively searching for another role.',
    callNotesHistory: [
      {
        id: 'note-01',
        date: '2026-09-13 10:15',
        salesperson: 'Yameen',
        rawNotes: 'Interested in switching within six months. Currently earning well. Main concern is whether the program will be advanced enough. Needs to discuss with spouse. Follow-up Saturday.',
        aiAnalysis: {
          trueDesiredOutcome: 'External career transition + AI upskilling',
          primaryMotivation: 'Remain relevant as project management becomes AI-enabled',
          primaryObjection: 'Program depth & technical rigor',
          secondaryObjection: 'Program investment & family alignment',
          decisionFactors: ['Advanced curriculum', 'Job transition support', 'Practical capstone implementation'],
          decisionMaker: 'Lead + spouse',
          purchaseIntent: 78,
          recommendedFollowUp: 'Saturday 11:00 AM',
          recommendedStrategy: 'Share advanced curriculum roadmap and practical project case studies rather than sending generic marketing brochures.'
        }
      }
    ]
  },
  {
    id: 'lead-priya-002',
    fullName: 'Priya Sundaram',
    phone: '+91 91234 56789',
    email: 'priya.s@gtmscale.com',
    city: 'Mumbai',
    state: 'Maharashtra',
    country: 'India',
    source: 'Meta Ads',
    metaCampaign: 'IN_GTM_AI_Campaign_Q3',
    metaAdSet: 'Marketing_Heads_SaaS',
    metaAd: 'Ad_02_AI_Outbound_Agents',
    campaignId: 'cmp_992102199',
    dateCaptured: '2026-09-12 18:10',
    programId: 'ai-pm',
    programName: 'AI-Native Project Management',
    professionalStatus: 'Working Professional',
    currentRole: 'Growth Marketing Lead',
    currentCompany: 'GTM Scale Studio',
    industry: 'Marketing / Growth',
    yearsOfExperience: 7,
    currentResponsibilities: 'User acquisition, paid campaigns, inbound funnel conversion, marketing team leadership.',
    currentSkillSet: ['Performance Marketing', 'Copywriting', 'Analytics', 'Funnel Optimization'],
    currentAiUsageLevel: 'Intermediate',
    primaryGoal: 'Learn Automation',
    desiredRole: 'Head of AI Growth & GTM',
    expectedTimeline: '1–3 months',
    mainChallenge: 'CAC is skyrocketing. Traditional outbound and content strategies are yielding diminishing returns.',
    whyNow: 'Wants to deploy autonomous AI agents for research, copywriting, and outbound lead enrichment.',
    expectedOutcome: 'Build an end-to-end automated GTM engine using AI agents and n8n workflows.',
    comments: 'Inquiry for AI-Native Project & Workflow Management.',
    investment: '',
    education: '',
    priority: 'P2',
    qualificationStatus: '',
    objection: '',
    preferredBatch: '',
    preferredContactTime: '',
    paymentLink: '',
    aiRecommendation: '',
    assignedSalesperson: 'Yameen',
    crmStage: 'Did Not Receive Call',
    leadTemperature: 'Warm',
    lastContacted: '2026-09-12 18:30',
    nextFollowUp: '2026-09-13 15:00',
    numberOfCalls: 1,
    numberOfFollowUps: 1,
    paymentStatus: 'Unpaid',
    amountPaid: 0,
    enrollmentStatus: 'Not Enrolled',
    fitScore: 88,
    intentScore: 74,
    fitScoreBreakdown: [
      { factor: 'Domain Alignment', score: 92, reason: 'GTM & Growth background directly matches AI-GTM tools.' },
      { factor: 'Immediate Applicability', score: 95, reason: 'Has live campaigns to apply AI agents immediately.' }
    ],
    intentScoreBreakdown: [
      { factor: 'Urgency', score: 85, reason: '1-3 month timeline for immediate deployment.' },
      { factor: 'Buying Signals', score: 70, reason: 'Requested program pricing brochure.' }
    ],
    likelyDesiredOutcome: 'Priya wants to automate high-volume outreach, content variation, and lead scoring using AI agents to lower acquisition costs and scale growth output.',
    evidenceLeadProvided: ['7 years growth experience', 'Wants fast 1-3 month automation timeline'],
    evidenceAiInterpretation: ['Needs fast proof-of-concept AI GTM workflows to demonstrate immediate ROI.'],
    recommendedPositioning: 'Position as a tactical unfair advantage for growth leaders to build high-scale AI outbound systems without hiring extra headcount.',
    recommendedOpening: 'Priya, instead of running traditional campaigns, let\'s discuss how top GTM leads build autonomous enrichment and outreach agent pipelines.',
    discoveryQuestions: [
      'What is your current cost per acquired pipeline SQL?',
      'How much time does your team spend manually researching leads before outreach?'
    ],
    existingSkills: ['Performance Marketing', 'Campaign Analytics', 'Funnel Optimization'],
    aiSkillsToDevelop: ['AI Outbound Agent Pipelines', 'n8n & Clay Lead Enrichment', 'AI Persona Generation'],
    whyProgramFits: 'Ideal fit for automating GTM workflows and scaling pipeline generation using cutting-edge AI stack.',
    objections: [
      {
        objection: 'Will these AI agents look spammy to target leads?',
        whyExists: 'Fear of brand reputation damage.',
        recommendedResponse: 'Demonstrate deep context-aware personalization agents that research lead LinkedIn activity before drafting emails.',
        questionToAsk: 'Have you seen how multi-turn agent verification prevents generic outbound messages?'
      }
    ],
    recommendedNextAction: 'Send GTM Agent Workflow demo video over WhatsApp then follow up with a quick call.',
    callNotesHistory: [],
    leadScore: 76,
    leadHealthScore: 78,
    aiSummary: '',
    nextBestAction: 'Follow up with GTM demo & schedule Q&A call',
    conversionProbability: 70,
    temperature: 'Warm'
  },
  {
    id: 'lead-vikram-003',
    fullName: 'Vikram Mehta',
    phone: '+91 99887 76655',
    email: 'vikram@mehtaconsulting.com',
    city: 'Delhi NCR',
    state: 'Delhi',
    country: 'India',
    source: 'Meta Ads',
    metaCampaign: 'IN_Fellowship_Q3',
    metaAdSet: 'Founders_Execs',
    metaAd: 'Ad_01_AI_Transformation_Leader',
    campaignId: 'cmp_771239102',
    dateCaptured: '2026-09-11 09:15',
    programId: 'ai-pm',
    programName: 'AI-Native Project Management',
    professionalStatus: 'Founder',
    currentRole: 'Managing Director',
    currentCompany: 'Mehta Consulting Group',
    industry: 'Management Consulting',
    yearsOfExperience: 14,
    currentResponsibilities: 'Executive advisory, operations, strategic client consulting.',
    currentSkillSet: ['Business Strategy', 'Executive Management', 'Client Advisory'],
    currentAiUsageLevel: 'Beginner',
    primaryGoal: 'Start a Business',
    desiredRole: 'AI Transformation Advisory Founder',
    expectedTimeline: 'Immediately',
    mainChallenge: 'Consulting clients are asking for AI transformation roadmap, but firm lacks internal technical AI agent expertise.',
    whyNow: 'Wants to launch an AI advisory arm for existing enterprise client base.',
    expectedOutcome: 'Master enterprise AI architecture, governance, and custom agent deployment.',
    comments: 'High net worth lead. Extremely interested in peer executive network.',
    investment: '',
    education: '',
    priority: 'P2',
    qualificationStatus: '',
    objection: '',
    preferredBatch: '',
    preferredContactTime: '',
    paymentLink: '',
    aiRecommendation: '',
    assignedSalesperson: 'Yameen',
    crmStage: 'Payment Pending',
    leadTemperature: 'Hot',
    lastContacted: '2026-09-13 09:30',
    nextFollowUp: '2026-09-13 17:00',
    numberOfCalls: 3,
    numberOfFollowUps: 4,
    paymentStatus: 'Unpaid',
    amountPaid: 0,
    enrollmentStatus: 'Reserved',
    fitScore: 96,
    intentScore: 91,
    fitScoreBreakdown: [
      { factor: 'Executive Status', score: 98, reason: 'Perfect profile for elite AI Fellowship executive network.' },
      { factor: 'Client Access', score: 95, reason: 'Can immediately deploy fellowship projects with paying consulting clients.' }
    ],
    intentScoreBreakdown: [
      { factor: 'Immediate Timeline', score: 95, reason: 'Ready to enroll in upcoming cohort starting this month.' },
      { factor: 'Payment Link Issued', score: 90, reason: 'Payment link opened twice; pending final confirmation.' }
    ],
    likelyDesiredOutcome: 'Vikram wants high-level strategic mastery and working architecture templates to offer $50k+ AI Transformation packages to his consulting clients.',
    evidenceLeadProvided: ['14 years executive experience', 'Founder of consulting firm'],
    evidenceAiInterpretation: ['Focus should be on executive credibility, peer network quality, and strategic consulting deliverables.'],
    recommendedPositioning: 'Position the Fellowship as an executive peer-group & venture lab for transformation leaders.',
    recommendedOpening: 'Vikram, the key differentiator for your firm will be delivering validated AI architecture frameworks rather than standard PowerPoint recommendations.',
    discoveryQuestions: [
      'What percentage of your enterprise clients are actively requesting AI transformation audits?'
    ],
    existingSkills: ['Executive Management', 'Strategic Advisory', 'Client Development'],
    aiSkillsToDevelop: ['Enterprise AI Governance', 'Custom LLM Orchestration', 'AI Audit Frameworks'],
    whyProgramFits: 'Designed for senior leaders and founders building AI advisory practices or enterprise transformation units.',
    objections: [
      {
        objection: 'What is the weekly time commitment required?',
        whyExists: 'Busy founder schedule.',
        recommendedResponse: 'Flexible weekend workshops and asynchronous project reviews designed for active executives.',
        questionToAsk: 'How many hours per week do you currently invest in R&D for your firm?'
      }
    ],
    recommendedNextAction: 'Send final fee payment link reminder and confirm seat reservation for upcoming batch.',
    callNotesHistory: [
      {
        id: 'note-vikram-01',
        date: '2026-09-13 09:30',
        salesperson: 'Qurrat',
        rawNotes: 'Confirmed budget approval. Requested company GST invoice format. Sent payment link.',
        aiAnalysis: {
          trueDesiredOutcome: 'New AI revenue stream for consulting practice',
          primaryMotivation: 'Market expansion and client retention',
          primaryObjection: 'Time commitment vs business management',
          secondaryObjection: 'Invoice tax compliance',
          decisionFactors: ['Curriculum depth', 'Executive cohort tier'],
          decisionMaker: 'Self (Founder)',
          purchaseIntent: 91,
          recommendedFollowUp: 'Today 5:00 PM',
          recommendedStrategy: 'Assist with GST invoice documentation to assist immediate payment closure.'
        }
      }
    ]
  }
];

const initialTasks: Task[] = [
  {
    id: 'task-101',
    leadId: 'lead-rahul-001',
    leadName: 'Rahul Sharma',
    type: 'Call',
    dueDate: 'Today 11:00 AM',
    priority: 'Critical',
    status: 'Pending',
    description: 'Discovery Call: Address PM experience vs AI agent execution layer positioning.',
    assignedTo: 'Yameen'
  },
  {
    id: 'task-102',
    leadId: 'lead-priya-002',
    leadName: 'Priya Sundaram',
    type: 'WhatsApp',
    dueDate: 'Today 3:00 PM',
    priority: 'High',
    status: 'Pending',
    description: 'Send GTM AI Agent Outbound demo video over WhatsApp.',
    assignedTo: 'Hari'
  },
  {
    id: 'task-103',
    leadId: 'lead-vikram-003',
    leadName: 'Vikram Mehta',
    type: 'Payment Follow-Up',
    dueDate: 'Today 5:00 PM',
    priority: 'Critical',
    status: 'Pending',
    description: 'Verify Razorpay seat reservation payment link status & share GST invoice.',
    assignedTo: 'Qurrat'
  }
];

const initialPrograms: Program[] = [
  {
    id: 'workshop-3day',
    name: '3-Day AI Builder Workshop',
    duration: '3 Days (Weekend)',
    price: 2999,
    structure: [
      { month: 'Day 1 (Friday 7-10 PM)', title: 'AI Foundations & Autonomous Agent Architecture', topics: ['Prompt Engineering & System Prompts', 'LLM Function Calling & Contexts', 'Hands-on Agent Framework Setup'] },
      { month: 'Day 2 (Saturday 10 AM-6 PM)', title: 'Building Autonomous Research & Workflow Automation Engines', topics: ['n8n Autonomous Pipelines', 'Web Scraper & Lead Enrichment Agent', 'Automated QA & Evaluation Loops'] },
      { month: 'Day 3 (Sunday 10 AM-6 PM)', title: 'Production Multi-Modal Agent, Deployment & Showcase', topics: ['Multi-Modal Voice & Vision Assistant', 'Cloud Deployment & Webhook Integration', 'Live Capstone Project Showcase'] }
    ],
    eligibility: 'Open to all working professionals, engineers, PMs, consultants, and founders wanting immediate practical AI building skills.',
    placementSupport: 'Direct production project repository, builder certificate, and exclusive alumni AI network.',
    outcomes: [
      'Build and deploy 3 production-grade autonomous AI agents in 1 intensive weekend',
      'Orchestrate complex workflows using n8n, Claude 3.5 Sonnet, and OpenAI APIs',
      'Direct in-call closing pathway (₹2,999) or free webinar masterclass fallback'
    ],
    projects: [
      'Autonomous Market Research & Lead Enrichment Agent',
      'Enterprise Sprint Review & Workflow Orchestration Agent',
      'Multi-Modal Customer Intelligence Bot'
    ],
    batchTiming: 'Every Friday Evening (7:00-10:00 PM), Saturday (10:00 AM-6:00 PM), Sunday (10:00 AM-6:00 PM IST)',
    faqs: [
      { question: 'What is the schedule?', answer: 'Happens every weekend: Friday evening (7 PM - 10 PM), Saturday full day (10 AM - 6 PM), and Sunday full day (10 AM - 6 PM IST).' },
      { question: 'Is prior coding required?', answer: 'No coding required. We build production systems with low-code and modern AI APIs.' }
    ]
  },
  {
    id: 'ai-pm',
    name: 'AI-Native Product Management (4 Certifications in 3 Months)',
    duration: '3 Months',
    price: AI_PM_PROGRAM_FEE,
    structure: [
      { month: 'Month 1', title: 'Certification 1: AI-Native Product Ideation & PRD Engineering', topics: ['AI PRD Engineering', 'Custom GPTs & Claude 3.5 Workflows', 'Competitive AI Benchmarking'] },
      { month: 'Month 2', title: 'Certification 2: Multi-Agent Workflows & Autonomous PM Systems', topics: ['Multi-Agent Architecture for PMs', 'n8n & Zapier Central Orchestration', 'Automated Sprint Risk Auditing'] },
      { month: 'Month 3', title: 'Certifications 3 & 4: Data-Driven AI Product Metrics & Production Capstone Defense', topics: ['RAG Benchmarks & Latency/Cost Optimization', 'Executive Defense & Portfolio Presentation', '4 Industry Certifications Awarded'] }
    ],
    eligibility: '3+ years experience in PM, Operations, Tech, Consulting, or Business Delivery',
    placementSupport: 'Resume overhaul, 1-on-1 executive coaching, portfolio defense, and top AI hiring partner referrals',
    outcomes: [
      'Earn 4 recognized industry certifications in 12 intensive weeks',
      'Build multi-agent workflow systems that automate 50% of routine PM tasks',
      'Position yourself for elite AI Product Manager & Transformation Lead roles'
    ],
    projects: [
      'Autonomous Sprint Status & Risk Auditor Agent',
      'AI-Powered PRD & User Story Generator Workflow',
      'Enterprise AI Transformation Readiness Roadmap'
    ],
    batchTiming: 'Saturdays & Sundays (10:00 AM - 1:00 PM IST) + Midweek Strategy Office Hours',
    faqs: [
      { question: 'What certifications are included?', answer: 'The program includes 4 industry certifications: 1. AI PRD Engineering, 2. Autonomous PM Systems, 3. AI Product Metrics, 4. Production AI Agent Capstone.' },
      { question: 'Can this be paid in installments?', answer: 'Yes, the ₹68,999 fee can be paid in full or in two installments.' }
    ]
  },
  {
    id: 'ai-gtm',
    name: 'AI-Native GTM & Growth',
    duration: '3 Months',
    price: 54999,
    structure: [
      { month: 'Month 1', title: 'AI Inbound & Content Engines', topics: ['SEO Automation', 'LLM Copywriting Systems', 'Multi-Platform Asset Generation'] },
      { month: 'Month 2', title: 'AI Outbound & Lead Enrichment Agents', topics: ['Clay & n8n Enrichment Pipelines', 'LinkedIn AI Research Agents', 'Hyper-Personalized Outreach'] },
      { month: 'Month 3', title: 'Full-Stack GTM Automation Capstone', topics: ['Autonomous Growth Loops', 'Customer Data AI Analysis', 'GTM Stack Deployment'] }
    ],
    eligibility: 'Marketing Leads, Growth Managers, Founders, Product Marketers',
    placementSupport: 'GTM Portfolio build, growth advisory network, career referral network',
    outcomes: ['Scale qualified lead volume 3x while cutting manual research time by 70%'],
    projects: ['Autonomous Outbound Lead Enrichment & Prospecting Agent'],
    batchTiming: 'Saturdays & Sundays (2:00 PM - 5:00 PM IST)',
    faqs: [{ question: 'Will this help with B2B SaaS growth?', answer: 'Yes, specifically designed for B2B pipeline acceleration.' }]
  },
  {
    id: 'ai-fellowship',
    name: 'AI Leadership Fellowship',
    duration: '4 Months',
    price: 99999,
    structure: [
      { month: 'Month 1-2', title: 'Enterprise AI Architecture & Strategy', topics: ['Custom LLMs vs RAG', 'AI Governance & Security', 'Venture Business Models'] },
      { month: 'Month 3-4', title: 'AI Venture & Transformation Capstone', topics: ['Deploying Enterprise Agents', 'Boardroom Positioning', 'Peer Masterminds'] }
    ],
    eligibility: 'Founders, Directors, VP/CXOs, Management Consultants (10+ yrs exp)',
    placementSupport: 'Executive network access, investor demo day, corporate transformation board referrals',
    outcomes: ['Launch AI business unit or consulting offering with validated architecture'],
    projects: ['Full Enterprise AI Audit & Agent Deployment Architecture'],
    batchTiming: 'Alternate Weekends & Mastermind Dinners',
    faqs: [{ question: 'Is this suitable for non-technical executives?', answer: 'Yes, focuses on architectural strategy, ROI evaluation, and governance.' }]
  }
];

const initialIntegrations: IntegrationItem[] = [
  { id: 'meta', name: 'Meta Lead Ads', category: 'Lead Generation', description: 'Automated instant lead ingestion from Facebook & Instagram ad forms.', connected: true, status: 'Active', icon: '⚡' },
  { id: 'openai', name: 'OpenAI API', category: 'AI Intelligence', description: 'Powers lead profiling, objection prediction, and call analysis models.', connected: true, status: 'Active', icon: '🧠' },
  { id: 'n8n', name: 'n8n Automation Engine', category: 'Workflows', description: 'Orchestrates lead routing, notification triggers, and multi-app webhooks.', connected: true, status: 'Active', icon: '🔄' },
  { id: 'whatsapp', name: 'WhatsApp Business API', category: 'Messaging', description: 'Automated immediate response and follow-up templates.', connected: false, status: 'Placeholder', icon: '💬' },
  { id: 'gmail', name: 'Gmail Integration', category: 'Email', description: 'Sync sales email threads directly to lead profile timelines.', connected: false, status: 'Placeholder', icon: '✉️' },
  { id: 'calendar', name: 'Google Calendar', category: 'Scheduling', description: 'Auto-schedule discovery calls and sync follow-up reminders.', connected: false, status: 'Placeholder', icon: '📅' },
  { id: 'razorpay', name: 'Razorpay Payment Gateway', category: 'Payments', description: 'Generate instant seat reservation payment links with webhooks.', connected: true, status: 'Active', icon: '💳' }
];

const generateInitialCallActivities = (): CallActivity[] => {
  const now = new Date();
  const makeTime = (hoursAgo: number, minutesAgo: number = 0) => {
    const d = new Date(now.getTime() - (hoursAgo * 60 + minutesAgo) * 60 * 1000);
    return d.toISOString();
  };

  return [
    {
      id: 'call-seed-1',
      leadId: 'lead-ashutosh-01',
      leadName: 'Ashutosh',
      leadPhone: '+91 98765 12340',
      programName: 'AI-Native Project Management',
      timestamp: makeTime(0, 35),
      outcome: 'Connected',
      notes: 'Spoke regarding Saturday cohort syllabus depth, fee structure, and AI-PM hands-on project deliverables. Very positive conversation.',
      durationSeconds: 240,
      salesperson: 'Yameen'
    },
    {
      id: 'call-seed-2',
      leadId: 'lead-rahul-001',
      leadName: 'Rahul Sharma',
      leadPhone: '+91 98765 43210',
      programName: 'AI-Native Project Management',
      timestamp: makeTime(1, 15),
      outcome: 'Interested',
      notes: 'Reviewed current role as PM at TechCorp. Discussed transition timeline for next 3-6 months. Scheduled Follow-Up 1.',
      durationSeconds: 180,
      salesperson: 'Yameen'
    },
    {
      id: 'call-seed-3',
      leadId: 'lead-priya-002',
      leadName: 'Priya Patel',
      leadPhone: '+91 98112 23344',
      programName: 'AI-Native Go-To-Market',
      timestamp: makeTime(2, 5),
      outcome: 'Did Not Pick The Call',
      notes: 'Rang 4 times with no answer. Sent cohort brochure and introductory video via WhatsApp.',
      durationSeconds: 45,
      salesperson: 'Hari'
    },
    {
      id: 'call-seed-4',
      leadId: 'lead-vikram-003',
      leadName: 'Vikram Mehta',
      leadPhone: '+91 99887 76655',
      programName: 'AI Leadership Fellowship',
      timestamp: makeTime(2, 45),
      outcome: 'Call Later',
      notes: 'In executive meeting. Requested callback around 4:30 PM. Marked as callback.',
      durationSeconds: 60,
      salesperson: 'Qurrat'
    },
    {
      id: 'call-seed-5',
      leadId: 'lead-satyam-04',
      leadName: 'Satyam',
      leadPhone: '+91 97711 55667',
      programName: 'AI-Native Project Management',
      timestamp: makeTime(3, 30),
      outcome: 'Connected',
      notes: 'Reviewed budget and sponsorship. Wants invoice sent to HR department for upskilling reimbursement.',
      durationSeconds: 310,
      salesperson: 'Jay'
    },
    {
      id: 'call-seed-6',
      leadId: 'lead-sneha-05',
      leadName: 'Sneha Verma',
      leadPhone: '+91 96655 44332',
      programName: 'AI-Native Project Management',
      timestamp: makeTime(4, 10),
      outcome: 'Qualified',
      notes: '11 years exp, lead PM in healthcare tech. Fits the criteria for AI transformation lead perfectly.',
      durationSeconds: 260,
      salesperson: 'Yameen'
    },
    {
      id: 'call-seed-7',
      leadId: 'lead-rohit-06',
      leadName: 'Rohit Sharma',
      leadPhone: '+91 95544 33221',
      programName: 'AI-Native Go-To-Market',
      timestamp: makeTime(5, 0),
      outcome: 'Did Not Pick The Call',
      notes: 'Unanswered call. Follow-up 1 queued for tomorrow morning.',
      durationSeconds: 30,
      salesperson: 'Hari'
    }
  ];
};

export const adminUser: Salesperson = {
  id: 'admin-maaz',
  name: 'Maaz Patel',
  email: 'maazapatel123@gmail.com',
  phone: '+91 99999 88888',
  role: 'Admin',
  title: 'Founder & Head of Admissions (AI Native PM)',
  status: 'Active',
  dailyCallTarget: 50,
  dailyLeadCapacity: 100,
  avatarColor: 'bg-[#3B4BDB]',
  joinedDate: '2025-11-01',
  bio: 'Full management access across all sales reps, lead pools, and program ecosystem routing.',
  programFocus: 'All',
  allowedPrograms: ['ai-pm', 'ai-builder']
};

export const naeemAdminUser: Salesperson = {
  id: 'admin-naeem',
  name: 'Naeem Naikwadi',
  email: 'naeemnaikwadi32@gmail.com',
  phone: '+91 99999 88889',
  role: 'Admin',
  title: 'Administrator (LeadOS Operations)',
  status: 'Active',
  dailyCallTarget: 50,
  dailyLeadCapacity: 100,
  avatarColor: 'bg-[#17673A]',
  joinedDate: '2026-12-22',
  bio: 'Full management access across all sales reps, lead pools, integrations, and program ecosystem routing.',
  programFocus: 'All',
  allowedPrograms: ['ai-pm', 'ai-builder']
};

export const adminUsers: Salesperson[] = [adminUser, naeemAdminUser];

export function resolveAdminProfile(email?: string | null): Salesperson {
  const normalized = (email || '').trim().toLowerCase();
  if (normalized === 'naeemnaikwadi32@gmail.com') {
    return { ...naeemAdminUser, email: normalized };
  }
  if (normalized === 'maazapatel123@gmail.com' || normalized === 'maazpatel123@gmail.com') {
    return { ...adminUser, email: normalized };
  }
  return {
    ...adminUser,
    id: `admin-${normalized || 'owner'}`,
    email: normalized || adminUser.email
  };
}

export const initialSalespeople: Salesperson[] = [
  {
    id: 'rep-yameen',
    name: 'Yameen',
    email: 'yameen@aivalytics.io',
    phone: '+91 98765 43210',
    role: 'Salesperson',
    title: 'Admissions Specialist — AI Native PM',
    status: 'Active',
    dailyCallTarget: 30,
    dailyLeadCapacity: 35,
    avatarColor: 'bg-emerald-600',
    joinedDate: '2026-01-15',
    bio: 'Dedicated to AI-Native Project Management (AI Native PM) candidate conversions.',
    programFocus: 'AI-PM',
    allowedPrograms: ['ai-pm']
  },
  {
    id: 'rep-hari',
    name: 'Hari',
    email: 'hari@aivalytics.io',
    phone: '+91 98765 43211',
    role: 'Salesperson',
    title: 'Admissions & Growth Lead — AI Native Builder (Webinar)',
    status: 'Active',
    dailyCallTarget: 25,
    dailyLeadCapacity: 30,
    avatarColor: 'bg-purple-600',
    joinedDate: '2026-02-01',
    bio: 'Specialist in AI Native Builder admissions and free webinar attendee follow-ups.',
    programFocus: 'AI-Builder',
    allowedPrograms: ['ai-builder']
  },
  {
    id: 'rep-khurram',
    name: 'Khurram',
    email: 'khurram@aivalytics.io',
    phone: '+91 98765 43212',
    role: 'Salesperson',
    title: 'Career Consultant — AI Native Builder (Webinar)',
    status: 'Active',
    dailyCallTarget: 25,
    dailyLeadCapacity: 30,
    avatarColor: 'bg-blue-600',
    joinedDate: '2026-02-15',
    bio: 'Dedicated to AI Native Builder webinar conversions and fast-track enrollments.',
    programFocus: 'AI-Builder',
    allowedPrograms: ['ai-builder']
  },
  {
    id: 'rep-jay',
    name: 'Jay',
    email: 'jay@aivalytics.io',
    phone: '+91 98765 43213',
    role: 'Salesperson',
    title: 'Admissions Executive — AI Native Builder (Webinar)',
    status: 'Active',
    dailyCallTarget: 30,
    dailyLeadCapacity: 35,
    avatarColor: 'bg-rose-600',
    joinedDate: '2026-03-01',
    bio: 'Dedicated to AI Native Builder free webinar participant outreach and closing.',
    programFocus: 'AI-Builder',
    allowedPrograms: ['ai-builder']
  },
  {
    id: 'rep-maaz-sales',
    name: 'Maaz Sales',
    email: 'maazaivalytics@gmail.com',
    phone: '+91 98765 43214',
    role: 'Salesperson',
    title: 'Admissions Specialist — AI Native PM & Builder',
    status: 'Active',
    dailyCallTarget: 30,
    dailyLeadCapacity: 35,
    avatarColor: 'bg-indigo-600',
    joinedDate: '2026-12-13',
    bio: 'Sales outreach and admissions conversion specialist.',
    programFocus: 'All',
    allowedPrograms: ['ai-pm', 'ai-builder']
  }
];

// ==========================================
// STEP 2C SEED DATA
// ==========================================

export const initialCustomFields: CustomField[] = [
  {
    id: 'cf-linkedin',
    key: 'linkedin_url',
    label: 'LinkedIn URL',
    type: 'url',
    programScope: 'All',
    active: true,
    createdAt: '2026-01-01'
  },
  {
    id: 'cf-current-ctc',
    key: 'current_ctc',
    label: 'Current CTC (LPA)',
    type: 'number',
    programScope: 'AI-PM',
    active: true,
    createdAt: '2026-01-01'
  },
  {
    id: 'cf-preferred-payment',
    key: 'preferred_payment',
    label: 'Payment Preference',
    type: 'single select',
    options: ['Pay in full (₹68,999)', 'Pay in two installments', 'Company Sponsored'],
    programScope: 'AI-PM',
    active: true,
    createdAt: '2026-01-01'
  },
  {
    id: 'cf-laptop-specs',
    key: 'laptop_specs',
    label: 'Laptop Configuration',
    type: 'single select',
    options: ['Mac M1/M2/M3 (16GB+)', 'Windows i7/Ryzen 7 (16GB+)', 'Under 16GB RAM', 'No Laptop'],
    programScope: 'AI Builder',
    active: true,
    createdAt: '2026-01-01'
  },
  {
    id: 'cf-ai-tools',
    key: 'ai_tools_used',
    label: 'AI Tools Familiarity',
    type: 'multi select',
    options: ['ChatGPT', 'Cursor', 'Claude', 'Midjourney', 'GitHub Copilot', 'None'],
    programScope: 'All',
    active: true,
    createdAt: '2026-01-01'
  }
];

export const initialQuestionBank: QuestionBankItem[] = [
  // AI-PM Seed
  {
    id: 'qb-pm-1',
    programScope: 'AI-PM',
    questionText: "What is your current role/designation?",
    questionKey: 'current_role',
    type: 'single select',
    options: ['Product Manager', 'Software Engineer/Dev', 'Consultant/Analyst', 'Operations/Project Manager', 'Founder/Leader', 'Other'],
    order: 1,
    requiredBeforePaymentLink: true
  },
  {
    id: 'qb-pm-2',
    programScope: 'AI-PM',
    questionText: "How many years of professional experience do you have?",
    questionKey: 'years_of_experience',
    type: 'number',
    order: 2,
    requiredBeforePaymentLink: true
  },
  {
    id: 'qb-pm-3',
    programScope: 'AI-PM',
    questionText: "Which company and industry are you currently working in?",
    questionKey: 'company_industry',
    type: 'text',
    order: 3,
    requiredBeforePaymentLink: false
  },
  {
    id: 'qb-pm-4',
    programScope: 'AI-PM',
    questionText: "What is your primary career goal with this cohort?",
    questionKey: 'primary_goal',
    type: 'single select',
    options: ['Switch to Product Management', 'Grow/Advance in PM role', 'Build & ship AI products', 'Hike earning potential'],
    order: 4,
    requiredBeforePaymentLink: true
  },
  {
    id: 'qb-pm-5',
    programScope: 'AI-PM',
    questionText: "What is your preferred payment structure?",
    questionKey: 'preferred_payment',
    type: 'single select',
    options: ['Pay in full (₹68,999)', 'Pay in two installments', 'Employer reimbursement'],
    order: 5,
    requiredBeforePaymentLink: true
  },
  {
    id: 'qb-pm-6',
    programScope: 'AI-PM',
    questionText: "When are you planning to start your transition?",
    questionKey: 'expected_timeline',
    type: 'single select',
    options: ['Immediate (Next cohort)', 'Next month', 'Exploring options'],
    order: 6,
    requiredBeforePaymentLink: false
  },
  // AI Builder Seed
  {
    id: 'qb-b-1',
    programScope: 'AI Builder',
    questionText: "What is your current role/background?",
    questionKey: 'current_role',
    type: 'text',
    order: 1,
    requiredBeforePaymentLink: true
  },
  {
    id: 'qb-b-2',
    programScope: 'AI Builder',
    questionText: "Have you built anything with AI before?",
    questionKey: 'built_with_ai',
    type: 'yes/no',
    order: 2,
    requiredBeforePaymentLink: true
  },
  {
    id: 'qb-b-3',
    programScope: 'AI Builder',
    questionText: "Do you have a working laptop available for live workshop labs?",
    questionKey: 'laptop_available',
    type: 'yes/no',
    order: 3,
    requiredBeforePaymentLink: true
  },
  {
    id: 'qb-b-4',
    programScope: 'AI Builder',
    questionText: "Can you attend all sessions during the Friday–Sunday timing?",
    questionKey: 'can_attend_timing',
    type: 'yes/no',
    order: 4,
    requiredBeforePaymentLink: true
  }
];

export const initialScoringRules: ScoringRule[] = [
  {
    id: 'sr-1',
    name: 'Experienced Pro + Immediate -> Hot',
    programScope: 'AI-PM',
    conditions: [
      { fieldKey: 'yearsOfExperience', operator: 'gte', value: 3 },
      { fieldKey: 'expectedTimeline', operator: 'equals', value: 'immediately' }
    ],
    resultingTemperature: 'Hot',
    active: true
  },
  {
    id: 'sr-2',
    name: 'Student + Later -> Cold',
    programScope: 'All',
    conditions: [
      { fieldKey: 'professionalStatus', operator: 'equals', value: 'Student' },
      { fieldKey: 'expectedTimeline', operator: 'equals', value: 'later' }
    ],
    resultingTemperature: 'Cold',
    active: true
  },
  {
    id: 'sr-3',
    name: 'High Intent Earning Goal -> Hot',
    programScope: 'AI-PM',
    conditions: [
      { fieldKey: 'primaryGoal', operator: 'equals', value: 'increase_my_earning_potential' }
    ],
    resultingTemperature: 'Hot',
    active: true
  }
];

export const initialMappingTemplates: MappingTemplate[] = [
  {
    id: 'mt-1',
    name: 'Meta Form – AI-PM Lead Ad',
    sourceType: 'Meta form',
    mappings: {
      'full_name': { targetType: 'core', targetKey: 'fullName' },
      'phone_number': { targetType: 'core', targetKey: 'phone' },
      'email': { targetType: 'core', targetKey: 'email' },
      'city': { targetType: 'core', targetKey: 'city' },
      "what's_your_current_role?": { targetType: 'core', targetKey: 'currentRole' },
      'years_of_experience': { targetType: 'core', targetKey: 'yearsOfExperience' }
    },
    updatedAt: '2026-02-01'
  },
  {
    id: 'mt-2',
    name: 'Meta Form – AI Builder Workshop',
    sourceType: 'Meta form',
    mappings: {
      'full_name': { targetType: 'core', targetKey: 'fullName' },
      'phone_number': { targetType: 'core', targetKey: 'phone' },
      'email': { targetType: 'core', targetKey: 'email' },
      'city': { targetType: 'core', targetKey: 'city' }
    },
    updatedAt: '2026-02-01'
  },
  {
    id: 'mt-3',
    name: 'College Placement List CSV',
    sourceType: 'CSV import',
    mappings: {
      'Student Name': { targetType: 'core', targetKey: 'fullName' },
      'Contact No': { targetType: 'core', targetKey: 'phone' },
      'Email ID': { targetType: 'core', targetKey: 'email' },
      'College': { targetType: 'core', targetKey: 'currentCompany' }
    },
    updatedAt: '2026-02-01'
  }
];

export const initialImportBatches: ImportBatch[] = [
  {
    id: 'batch-init-01',
    importedBy: 'Maaz Patel',
    importedAt: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
    source: 'CSV import',
    filename: 'Meta_Leads_PM_Cohort_Nov.csv',
    counts: {
      total: 45,
      new: 38,
      updated: 7,
      duplicate: 0,
      invalid: 0,
      skipped: 0
    },
    conflicts: [],
    errors: [],
    status: 'completed',
    undoAvailableUntil: new Date(Date.now() + 20 * 3600 * 1000).toISOString()
  }
];

interface AppContextType {
  leads: Lead[];
  allLeads: Lead[];
  adminWitnessRep: string | null;
  setAdminWitnessRep: (rep: string | null) => void;
  selectedLeadId: string;
  setSelectedLeadId: (id: string) => void;
  tasks: Task[];
  programs: Program[];
  integrations: IntegrationItem[];
  callActivities: CallActivity[];
  todayCallsCount: number;
  todayCallActivities: CallActivity[];
  dailyCallGoal: number;
  setDailyCallGoal: (goal: number) => void;
  logCall: (
    leadId: string,
    outcome?: string,
    notes?: string,
    nextActionData?: {
      action: string;
      dueDateTime: string;
      notes?: string;
    },
    telephony?: {
      provider?: string;
      durationSeconds?: number;
      recordingUrl?: string;
      providerCallId?: string;
    },
    extraUpdates?: Partial<Lead>,
    journeyEvent?: {
      eventType: 'journey_status_changed' | 'whatsapp_logged' | 'bant_captured' | 'discount_offered' | 'journey_exited';
      details: Record<string, any>;
    },
    calledAt?: string
  ) => void;
  logTimelineEvent: (leadId: string, eventType: string, title: string, description: string, details?: any) => Promise<void>;
  fetchLeadTimeline: (leadId: string) => Promise<TimelineEvent[]>;
  logJourneyWhatsapp: (leadId: string, templateType: string) => void;
  recordJourneyEvent: (
    leadId: string,
    eventType: 'journey_status_changed' | 'whatsapp_logged' | 'bant_captured' | 'discount_offered' | 'journey_exited',
    details: Record<string, any>,
    updates?: Partial<Lead>
  ) => void;
  syncLogs: SyncLog[];
  triggerManualSync: () => Promise<{ success: boolean; message: string; rowsProcessed?: number }>;
  addLead: (lead: Lead) => void;
  updateLead: (id: string, updates: Partial<Lead>) => void;
  saveLeadRemarks: (id: string, comments: string) => Promise<boolean>;
  bulkAddLeads: (leads: Lead[]) => void;
  updateLeadStage: (id: string, stage: Stage) => void;
  deleteLead: (id: string) => Promise<{ success: boolean; deletedCount: number; error?: string }>;
  deleteBulkLeads: (ids: string[]) => Promise<{ success: boolean; deletedCount: number; error?: string }>;
  bulkUpdateStage: (ids: string[], stage: Stage) => void;
  addCallNote: (leadId: string, rawNotes: string) => void;
  updateLeadFollowUp: (leadId: string, stage: Stage, nextFollowUpDate: string, note?: string) => void;
  toggleTaskStatus: (taskId: string) => void;
  addTask: (task: Task) => void;
  updateProgram: (program: Program) => void;
  addProgram: (program: Program) => void;
  toggleIntegration: (id: string) => void;
  simulateAiPrep: (leadId: string) => void;
  // Sales Team & Role Management
  salespeople: Salesperson[];
  currentUser: Salesperson | null;
  authReady: boolean;
  authAccessDenied: boolean;
  setCurrentUser: (user: Salesperson | null) => void;
  salespersonFilter: string;
  setSalespersonFilter: (filter: string) => void;
  roundRobinEnabled: boolean;
  setRoundRobinEnabled: (enabled: boolean) => void;
  assignLead: (leadId: string, salespersonName: string) => void;
  bulkAssignLeads: (leadIds: string[], salespersonName: string) => void;
  autoDistributeRoundRobin: (leadIds?: string[]) => void;
  addSalesperson: (rep: Omit<Salesperson, 'id'>) => void;
  updateSalesperson: (id: string, updates: Partial<Salesperson>) => void;
  deleteSalesperson: (id: string) => void;
  // Decoupled Architecture Operations
  recordActivity: (
    leadId: string,
    activityType: 'Call' | 'WhatsApp' | 'Note' | 'Stage Change',
    outcome: ActivityOutcome | string,
    notes: string,
    nextTaskData?: {
      taskType: 'Call' | 'WhatsApp' | 'Session' | 'Payment Follow-Up' | 'Review';
      dueDateTime: string;
      notes?: string;
    },
    durationSeconds?: number
  ) => void;
  updateLeadLifecycleStage: (leadId: string, stage: LeadLifecycleStage) => void;
  updatePaymentState: (
    leadId: string,
    paymentState: PaymentState,
    amount?: number,
    transactionRef?: string
  ) => void;
  createNextTask: (task: Omit<NextTask, 'id'>) => void;
  completeNextTask: (leadId: string, taskId: string) => void;
  // 3 Core Conversion Pathways & Cadence
  scheduleMentorMeeting: (
    leadId: string,
    meetingData: Omit<MentorMeeting, 'id' | 'createdAt'>,
    callDurationSeconds?: number,
    callNotes?: string
  ) => void;
  inviteDemoSession: (
    leadId: string,
    demoData: Omit<DemoSession, 'id' | 'createdAt'>,
    callDurationSeconds?: number,
    callNotes?: string
  ) => void;
  initiateDirectSale: (
    leadId: string,
    saleData: Omit<DirectSale, 'id' | 'createdAt'>,
    callDurationSeconds?: number,
    callNotes?: string
  ) => void;
  incrementCadenceTouch: (leadId: string, touchType: 'Call' | 'WhatsApp') => void;

  // Step 2C: Flexible Fields, Ingestion & Q&A
  customFields: CustomField[];
  submissions: Submission[];
  questionAnswers: QuestionAnswer[];
  mappingTemplates: MappingTemplate[];
  importBatches: ImportBatch[];
  questionBank: QuestionBankItem[];
  scoringRules: ScoringRule[];
  ingestImportBatch: (rows: Record<string, any>[], options: any) => any;
  undoImportBatch: (batchId: string) => boolean;
  resolveConflict: (batchId: string, conflictId: string, useNewValue: boolean) => void;
  addCustomField: (field: Omit<CustomField, 'id' | 'createdAt'>) => CustomField;
  updateCustomField: (id: string, updates: Partial<CustomField>) => void;
  archiveCustomField: (id: string, activeState?: boolean) => void;
  addQuestionBankItem: (item: Omit<QuestionBankItem, 'id'>) => QuestionBankItem;
  updateQuestionBankItem: (id: string, updates: Partial<QuestionBankItem>) => void;
  deleteQuestionBankItem: (id: string) => void;
  saveScoringRule: (rule: ScoringRule) => void;
  saveMappingTemplate: (template: Omit<MappingTemplate, 'id' | 'updatedAt'>) => MappingTemplate;
  promoteQuestionToCustomField: (questionKey: string, label: string, type?: CustomFieldType, options?: string[]) => CustomField;
}


const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [masterLeads, setMasterLeads] = useState<Lead[]>([]);

  const [adminWitnessRep, setAdminWitnessRep] = useState<string | null>(null);

  const [selectedLeadId, setSelectedLeadId] = useState<string>('lead-rahul-001');

  const [tasks, setTasks] = useState<Task[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_TASKS');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        console.error('Error loading saved tasks:', e);
      }
    }
    return initialTasks;
  });

  const [programs, setPrograms] = useState<Program[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_PROGRAMS');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        console.error('Error loading saved programs:', e);
      }
    }
    return initialPrograms;
  });

  const [integrations, setIntegrations] = useState<IntegrationItem[]>(initialIntegrations);

  const [callActivities, setCallActivities] = useState<CallActivity[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_CALL_ACTIVITIES');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        console.error('Error loading saved call activities:', e);
      }
    }
    return generateInitialCallActivities();
  });

  const [dailyCallGoal, setDailyCallGoal] = useState<number>(() => {
    const saved = localStorage.getItem('AIVALYTICS_DAILY_CALL_GOAL');
    return saved ? Number(saved) : 40;
  });

  const [syncLogs, setSyncLogs] = useState<SyncLog[]>([]);

  // Sales Team & Role State
  const [salespeople, setSalespeople] = useState<Salesperson[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_SALESPEOPLE');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const hasOld = parsed.some(
            (p: any) =>
              p.name === 'Alex Rivera' ||
              p.name === 'Sarah Chen' ||
              p.name === 'Marcus Vance' ||
              p.name === 'Priya Sharma' ||
              p.name === 'David Kim' ||
              p.id === 'rep-alex-rivera'
          );
          if (!hasOld) {
            const hydrated = parsed.map((p: any) => {
              if (p.allowedPrograms && Array.isArray(p.allowedPrograms) && p.allowedPrograms.length > 0) {
                return p;
              }
              const defaultAllowed = p.name === 'Yameen' ? ['ai-pm'] : ['ai-builder'];
              return { ...p, allowedPrograms: defaultAllowed };
            });
            // Ensure newly added default reps (e.g., Maaz Sales) are merged into existing cached rosters
            const existingIds = new Set(hydrated.map((p: any) => p.id));
            const missingDefaults = initialSalespeople.filter((d) => !existingIds.has(d.id));
            if (missingDefaults.length > 0) {
              const merged = [...hydrated, ...missingDefaults];
              localStorage.setItem('AIVALYTICS_SALESPEOPLE', JSON.stringify(merged));
              return merged;
            }
            return hydrated;
          }
        }
      } catch (e) {
        console.error('Error loading saved salespeople:', e);
      }
    }
    localStorage.setItem('AIVALYTICS_SALESPEOPLE', JSON.stringify(initialSalespeople));
    return initialSalespeople;
  });

  const [currentUser, setCurrentUserState] = useState<Salesperson | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authAccessDenied, setAuthAccessDenied] = useState(false);
  const salespeopleRef = React.useRef(salespeople);
  salespeopleRef.current = salespeople;

  useEffect(() => {
    let revision = 0;
    let active = true;

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') return;
      const request = ++revision;
      // Auth locks must be released before using the Supabase client again.
      setTimeout(async () => {
        if (!active || request !== revision) return;
        let user = null;

        if (session?.user?.email) {
          try {
            const { data, error } = await supabase.rpc('current_leados_access').maybeSingle();
            if (!error && data?.user_role === 'admin') {
              user = resolveAdminProfile(session.user.email);
            } else if (!error && data?.user_role === 'sales') {
              const name = data.salesperson?.trim().toLowerCase();
              const rep = salespeopleRef.current.find((person) => person.name.trim().toLowerCase() === name);
              if (rep) user = { ...rep, email: session.user.email, role: 'Salesperson' };
            }
          } catch {
            // Leave access closed until the verified session and roster can be read.
          }
        }

        if (!active || request !== revision) return;
        setCurrentUserState(user);
        setAuthAccessDenied(Boolean(session && !user));
        setAuthReady(true);
      }, 0);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const [salespersonFilter, setSalespersonFilter] = useState<string>('All');

  // Compute authorized leads pool based on program ecosystem permissions:
  // Admin Maaz has full access. Yameen has AI Native PM access.
  // Hari, Jay, and Khurram have AI Native Builder access (until Admin grants PM access).
  const authorizedAllLeads = React.useMemo(() => {
    let repToCheck: Salesperson | undefined;
    if (currentUser?.role === 'Salesperson') {
      repToCheck = salespeople.find((s) => s.id === currentUser.id || s.name === currentUser.name) || currentUser;
    } else if (currentUser?.role === 'Admin' && adminWitnessRep) {
      repToCheck = salespeople.find((s) => s.name === adminWitnessRep);
    }

    // If Admin in general view (not witnessing a specific rep), admin has complete visibility over all programs
    if (!repToCheck) {
      return currentUser?.role === 'Admin' ? masterLeads : [];
    }

    const allowed = repToCheck.allowedPrograms && repToCheck.allowedPrograms.length > 0
      ? repToCheck.allowedPrograms
      : (repToCheck.name === 'Yameen' ? ['ai-pm'] : ['ai-builder']);
    const hasAiPm = allowed.includes('ai-pm');
    const hasAiBuilder = allowed.includes('ai-builder');

    return masterLeads.filter((l) => {
      const isPm = isAiPmProgram(l.programId, l.programName);
      if (isPm) {
        return hasAiPm;
      }
      const isBuilder = isAiBuilderWebinarProgram(l.programId, l.programName);
      if (isBuilder) {
        return hasAiBuilder;
      }
      return hasAiBuilder;
    });
  }, [masterLeads, currentUser, adminWitnessRep, salespeople]);

  // Dynamically compute scoped leads based on logged-in salesperson or admin witness mode
  const leads = React.useMemo(() => {
    // 1. If logged in as Salesperson, strictly isolate to their assigned leads from authorized pool
    if (currentUser?.role === 'Salesperson') {
      return authorizedAllLeads.filter((l) => l.assignedSalesperson === currentUser.name);
    }
    // 2. If logged in as Admin and in Witness Mode for a rep
    if (currentUser?.role === 'Admin' && adminWitnessRep) {
      return authorizedAllLeads.filter((l) => l.assignedSalesperson === adminWitnessRep);
    }
    // 3. If Admin selected a rep filter in team/kanban
    if (salespersonFilter && salespersonFilter !== 'All') {
      return authorizedAllLeads.filter((l) => l.assignedSalesperson === salespersonFilter);
    }
    // 4. Default: all authorized leads (all leads for admin)
    return authorizedAllLeads;
  }, [authorizedAllLeads, currentUser, adminWitnessRep, salespersonFilter]);

  // Context-level allLeads:
  // "all leads should not be visible for all sales people. It should be only visible to the admin itself."
  // Exception: Yameen is granted access to add and assign leads.
  const contextAllLeads = React.useMemo(() => {
    if (canManageLeads(currentUser)) {
      return authorizedAllLeads;
    }
    if (currentUser?.role === 'Salesperson') {
      return leads;
    }
    return authorizedAllLeads;
  }, [currentUser, leads, authorizedAllLeads]);

  // Keep selectedLeadId pointing to an available lead in current scope
  useEffect(() => {
    if (leads.length > 0 && !leads.some((l) => l.id === selectedLeadId)) {
      setSelectedLeadId(leads[0].id);
    }
  }, [leads, selectedLeadId]);

  const [roundRobinEnabled, setRoundRobinEnabledState] = useState<boolean>(() => {
    const saved = localStorage.getItem('AIVALYTICS_ROUND_ROBIN');
    return saved !== null ? saved === 'true' : true;
  });

  // Step 2C: Flexible Fields, Ingestion & Q&A States
  const [customFields, setCustomFields] = useState<CustomField[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_CUSTOM_FIELDS');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return initialCustomFields;
  });

  const [submissions, setSubmissions] = useState<Submission[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_SUBMISSIONS');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      } catch {}
    }
    return [];
  });

  const [questionAnswers, setQuestionAnswers] = useState<QuestionAnswer[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_QUESTION_ANSWERS');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      } catch {}
    }
    return [];
  });

  const [mappingTemplates, setMappingTemplates] = useState<MappingTemplate[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_MAPPING_TEMPLATES');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return initialMappingTemplates;
  });

  const [importBatches, setImportBatches] = useState<ImportBatch[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_IMPORT_BATCHES');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return initialImportBatches;
  });

  const [questionBank, setQuestionBank] = useState<QuestionBankItem[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_QUESTION_BANK');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return initialQuestionBank;
  });

  const [scoringRules, setScoringRulesState] = useState<ScoringRule[]>(() => {
    const saved = localStorage.getItem('AIVALYTICS_SCORING_RULES');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return initialScoringRules;
  });

  const setRoundRobinEnabled = (val: boolean) => {
    setRoundRobinEnabledState(val);
    localStorage.setItem('AIVALYTICS_ROUND_ROBIN', String(val));
  };

  const setCurrentUser = (user: Salesperson | null) => {
    setCurrentUserState(user);
  };

  const addSalesperson = (repData: Omit<Salesperson, 'id'>) => {
    const newRep: Salesperson = {
      ...repData,
      id: `rep-${Date.now()}`
    };
    setSalespeople((prev) => {
      const updated = [...prev, newRep];
      localStorage.setItem('AIVALYTICS_SALESPEOPLE', JSON.stringify(updated));
      return updated;
    });
  };

  const updateSalesperson = (id: string, updates: Partial<Salesperson>) => {
    setSalespeople((prev) => {
      const updated = prev.map((s) => (s.id === id ? { ...s, ...updates } : s));
      localStorage.setItem('AIVALYTICS_SALESPEOPLE', JSON.stringify(updated));
      return updated;
    });
    if (currentUser && currentUser.id === id) {
      setCurrentUser({ ...currentUser, ...updates });
    }
  };

  const deleteSalesperson = (id: string) => {
    setSalespeople((prev) => {
      const updated = prev.filter((s) => s.id !== id);
      localStorage.setItem('AIVALYTICS_SALESPEOPLE', JSON.stringify(updated));
      return updated;
    });
  };

  const assignLead = (leadId: string, salespersonName: string) => {
    // Authority Rule: Admin and Yameen have authority to assign/reassign leads
    if (!canManageLeads(currentUser)) {
      console.warn('Unauthorized: Only Admin or authorized lead managers can assign leads.');
      return;
    }
    const now = new Date().toISOString();
    const performer = currentUser?.name || 'Admin';
    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const updated = { ...l, assignedSalesperson: salespersonName, assignedAt: now };
          updateLeadInSupabase(updated);
          insertTimelineEventToDb({
            leadId,
            eventType: 'lead_assigned',
            performedByName: performer,
            details: {
              title: 'Lead Assigned',
              description: `Assigned to ${salespersonName} by ${performer}`
            }
          });
          return updated;
        }
        return l;
      })
    );
  };

  const bulkAssignLeads = (leadIds: string[], salespersonName: string) => {
    // Authority Rule: Admin and Yameen have authority to bulk assign leads
    if (!canManageLeads(currentUser)) {
      console.warn('Unauthorized: Only Admin or authorized lead managers can bulk assign leads.');
      return;
    }
    const now = new Date().toISOString();
    const performer = currentUser?.name || 'Admin';
    const toUpdate: Lead[] = [];
    setMasterLeads((prev) => {
      const nextLeads = prev.map((l) => {
        if (leadIds.includes(l.id)) {
          const updated = { ...l, assignedSalesperson: salespersonName, assignedAt: now };
          toUpdate.push(updated);
          insertTimelineEventToDb({
            leadId: l.id,
            eventType: 'lead_assigned',
            performedByName: performer,
            details: {
              title: 'Lead Bulk Assigned',
              description: `Bulk assigned to ${salespersonName} by ${performer}`
            }
          });
          return updated;
        }
        return l;
      });
      if (toUpdate.length > 0) {
        updateBulkLeadsInSupabase(toUpdate);
      }
      return nextLeads;
    });
  };

  const autoDistributeRoundRobin = (leadIds?: string[]) => {
    const activeReps = salespeople.filter((s) => s.status === 'Active');
    if (activeReps.length === 0) return;

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    // Count assignments made today per rep
    const assignedTodayCount: Record<string, number> = {};
    activeReps.forEach((r) => { assignedTodayCount[r.name] = 0; });

    masterLeads.forEach((l) => {
      if (l.assignedSalesperson && assignedTodayCount[l.assignedSalesperson] !== undefined) {
        if (l.assignedAt && new Date(l.assignedAt) >= todayStart) {
          assignedTodayCount[l.assignedSalesperson]++;
        }
      }
    });

    const now = new Date().toISOString();
    const performer = currentUser?.name || 'Admin Program Router';
    const toUpdate: Lead[] = [];

    let pmIdx = 0;
    let builderIdx = 0;

    setMasterLeads((prev) => {
      const nextLeads = prev.map((l) => {
        const shouldAssign = leadIds
          ? leadIds.includes(l.id)
          : (!l.assignedSalesperson || l.assignedSalesperson === 'Unassigned');
        if (shouldAssign) {
          const isPm = isAiPmProgram(l.programId, l.programName);

          // Filter eligible reps who have access to this program ecosystem
          const eligibleReps = activeReps.filter((r) => {
            const allowed = r.allowedPrograms || (r.name === 'Yameen' ? ['ai-pm'] : ['ai-builder']);
            return isPm ? allowed.includes('ai-pm') : allowed.includes('ai-builder');
          });

          const candidatePool = eligibleReps.length > 0 ? eligibleReps : activeReps;
          const currentIdx = isPm ? pmIdx : builderIdx;

          // Find candidate with capacity available
          let chosenRep = candidatePool[currentIdx % candidatePool.length];
          for (let i = 0; i < candidatePool.length; i++) {
            const candidate = candidatePool[(currentIdx + i) % candidatePool.length];
            const cap = candidate.dailyLeadCapacity || 30;
            const count = assignedTodayCount[candidate.name] || 0;
            if (count < cap) {
              chosenRep = candidate;
              if (isPm) pmIdx = pmIdx + i;
              else builderIdx = builderIdx + i;
              break;
            }
          }

          if (isPm) pmIdx++;
          else builderIdx++;

          assignedTodayCount[chosenRep.name] = (assignedTodayCount[chosenRep.name] || 0) + 1;
          const updated = { ...l, assignedSalesperson: chosenRep.name, assignedAt: now };
          toUpdate.push(updated);
          insertTimelineEventToDb({
            leadId: l.id,
            eventType: 'lead_assigned',
            performedByName: performer,
            details: {
              title: `Assigned to ${chosenRep.name}`,
              description: `Program access routing: ${isPm ? 'AI Native PM' : 'AI Native Builder (Webinar)'} assigned to ${chosenRep.name}`
            }
          });
          return updated;
        }
        return l;
      });
      if (toUpdate.length > 0) {
        updateBulkLeadsInSupabase(toUpdate);
      }
      return nextLeads;
    });
  };

  useEffect(() => {
    localStorage.setItem('AIVALYTICS_PROGRAMS', JSON.stringify(programs));
  }, [programs]);

  useEffect(() => {
    localStorage.setItem('AIVALYTICS_TASKS', JSON.stringify(tasks));
  }, [tasks]);

  useEffect(() => {
    localStorage.setItem('AIVALYTICS_CALL_ACTIVITIES', JSON.stringify(callActivities));
  }, [callActivities]);

  useEffect(() => {
    localStorage.setItem('AIVALYTICS_DAILY_CALL_GOAL', String(dailyCallGoal));
  }, [dailyCallGoal]);

  // Refresh the lead pool only for the verified account.
  const signedInEmail = currentUser?.email;
  useEffect(() => {
    setMasterLeads([]);
    if (!signedInEmail) return;
    let active = true;

    async function syncSupabaseOnBoot() {
      const dbLeads = await fetchLeadsFromSupabase();
      if (!active) return;
      if (dbLeads) {
        setMasterLeads(dbLeads);

        // Reconstruct call activities from dbLeads callNotesHistory
        const dbActivities: CallActivity[] = [];
        dbLeads.forEach((lead) => {
          if (lead.callNotesHistory && Array.isArray(lead.callNotesHistory)) {
            lead.callNotesHistory.forEach((note: any) => {
              let ts = new Date().toISOString();
              try {
                if (note.date) {
                  const d = new Date(note.date);
                  if (!isNaN(d.getTime())) ts = d.toISOString();
                }
              } catch {}

              dbActivities.push({
                id: note.id || `call-${lead.id}-${Math.random().toString(36).substr(2, 4)}`,
                leadId: lead.id,
                leadName: lead.fullName,
                leadPhone: lead.phone,
                programName: lead.programName,
                timestamp: ts,
                outcome: note.rawNotes?.includes('[Outcome:')
                  ? note.rawNotes.split('[Outcome:')[1].split(']')[0].trim()
                  : (lead.crmStage || 'Connected'),
                notes: note.rawNotes || 'Call logged',
                salesperson: note.salesperson || 'Yameen'
              });
            });
          }
        });

        if (dbActivities.length > 0) {
          setCallActivities((prev) => mergeCallActivities(prev, dbActivities));
        }
      }

      const dbPrograms = await fetchProgramsFromSupabase();
      if (dbPrograms && dbPrograms.length > 0) {
        setPrograms(dbPrograms);
        localStorage.setItem('AIVALYTICS_PROGRAMS', JSON.stringify(dbPrograms));
      }

      const dbTasks = await fetchTasksFromSupabase();
      if (dbTasks && dbTasks.length > 0) {
        setTasks(dbTasks);
        localStorage.setItem('AIVALYTICS_TASKS', JSON.stringify(dbTasks));
      }

      const dbSyncLogs = await fetchSyncLogsFromDb();
      if (dbSyncLogs && dbSyncLogs.length > 0) {
        setSyncLogs(dbSyncLogs);
      }
    }
    syncSupabaseOnBoot();
    return () => { active = false; };
  }, [signedInEmail]);

  // Real-time cross-platform database subscription
  useEffect(() => {
    if (!signedInEmail) return;
    let active = true;
    const channel = supabase
      .channel('schema-db-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'leads' },
        async () => {
          const freshLeads = await fetchLeadsFromSupabase();
          if (active && freshLeads) {
            setMasterLeads(freshLeads);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tasks' },
        async () => {
          const freshTasks = await fetchTasksFromSupabase();
          if (freshTasks && freshTasks.length > 0) {
            setTasks(freshTasks);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'programs' },
        async () => {
          const freshPrograms = await fetchProgramsFromSupabase();
          if (freshPrograms && freshPrograms.length > 0) {
            setPrograms(freshPrograms);
          }
        }
      )
      .subscribe();

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [signedInEmail]);

  const bulkAddLeads = (newLeads: Lead[]) => {
    setMasterLeads((prev) => [...newLeads, ...prev]);
    insertBulkLeadsToSupabase(newLeads);
  };

  const addLead = (newLead: Lead) => {
    setMasterLeads((prev) => [newLead, ...prev]);
    insertLeadToSupabase(newLead);
  };

  const updateLead = (id: string, updates: Partial<Lead>) => {
    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === id) {
          const updated = { ...l, ...updates };
          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );
  };

  const warnNoteNotSaved = () =>
    window.alert('Your note was NOT saved to the database. Copy it, refresh the page and sign in again.');

  const saveCallNotes = async (leadId: string, history: unknown[]) => {
    if (!(await saveLeadNotesToSupabase(leadId, { call_notes_history: history }))) warnNoteNotSaved();
  };

  // Writes only the remarks, so it cannot overwrite anything else on the lead
  const saveLeadRemarks = async (id: string, comments: string) => {
    setMasterLeads((prev) => prev.map((l) => (l.id === id ? { ...l, comments } : l)));
    const ok = await saveLeadNotesToSupabase(id, { comments });
    if (!ok) warnNoteNotSaved();
    return ok;
  };

  const updateLeadStage = (id: string, stage: Stage) => {
    const existing = masterLeads.find((l) => l.id === id);
    const prevStage = existing?.crmStage || 'New Lead';
    const actor = currentUser?.name || 'System';
    const isExitStage = ['Lost', 'Unqualified', 'Not Interested', 'Nurture', 'Converted'].includes(stage);

    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l;
        const updated: Lead = {
          ...l,
          crmStage: stage,
          ...(isExitStage
            ? {
                exitedAt: l.exitedAt || new Date().toISOString(),
                nextStep: undefined,
                nextStepAt: undefined,
                nextStepType: undefined,
                nextTask: undefined,
                nextFollowUp: undefined,
                ...(stage === 'Converted'
                  ? { paymentStatus: 'Paid', enrollmentStatus: 'Enrolled' }
                  : {})
              }
            : {})
        };
        updateLeadInSupabase(updated);
        return updated;
      })
    );
    updateLeadStageInSupabase(id, stage);

    if (prevStage !== stage) {
      insertTimelineEventToDb({
        leadId: id,
        eventType: 'journey_status_changed',
        performedByName: actor,
        details: { fromStage: prevStage, toStage: stage }
      });
      insertStageHistoryToDb({
        leadId: id,
        fromStage: prevStage,
        toStage: stage,
        changedByName: actor
      });
    }
  };

  const deleteBulkLeads = async (ids: string[]): Promise<{ success: boolean; deletedCount: number; error?: string }> => {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) {
      return { success: true, deletedCount: 0 };
    }

    const result = await deleteLeadsWithResultFromSupabase(uniqueIds);
    const idsToRemove = new Set(result.success ? uniqueIds : result.deletedIds);

    if (idsToRemove.size > 0) {
      setMasterLeads((prev) => prev.filter((l) => !idsToRemove.has(l.id)));
      setTasks((prev) => prev.filter((t) => !t.leadId || !idsToRemove.has(t.leadId)));
      setCallActivities((prev) => prev.filter((c) => !idsToRemove.has(c.leadId)));
    }

    if (!result.success) {
      // Re-sync from Supabase so UI never diverges from database state
      const fresh = await fetchLeadsFromSupabase();
      if (fresh) setMasterLeads(fresh);
      return {
        success: false,
        deletedCount: result.deletedIds.length,
        error: result.error || 'Failed to delete selected leads from database.'
      };
    }

    return { success: true, deletedCount: result.deletedIds.length || uniqueIds.length };
  };

  const deleteLead = async (id: string) => {
    return deleteBulkLeads([id]);
  };

  const bulkUpdateStage = (ids: string[], stage: Stage) => {
    setMasterLeads((prev) =>
      prev.map((l) => (ids.includes(l.id) ? { ...l, crmStage: stage } : l))
    );
    ids.forEach((id) => updateLeadStageInSupabase(id, stage));
  };

  const addCallNote = (leadId: string, rawNotes: string) => {
    const callerName = currentUser?.name || 'Yameen';
    const newNote = {
      id: `note-${Date.now()}`,
      date: new Date().toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }),
      salesperson: callerName,
      rawNotes,
      aiAnalysis: {
        trueDesiredOutcome: 'Career transition into AI-enabled operational roles with salary growth',
        primaryMotivation: 'Fear of obsolescence + desire for competitive edge in market',
        primaryObjection: 'Verifying course technical depth vs self-guided YouTube learning',
        secondaryObjection: 'Program scheduling / timing flexibility',
        decisionFactors: ['Practical Agent Projects', 'Resume & Career Support', 'Cohort Peer Quality'],
        decisionMaker: 'Lead (Individual Decision)',
        purchaseIntent: Math.min(95, Math.floor(Math.random() * 20) + 75),
        recommendedFollowUp: 'Within 48 hours',
        recommendedStrategy: 'Send live project demo links and invite to weekend executive preview session.'
      }
    };

    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const updatedHistory = [newNote, ...(l.callNotesHistory || [])];
          const updatedLead = {
            ...l,
            callNotesHistory: updatedHistory,
            intentScore: newNote.aiAnalysis.purchaseIntent
          };
          updateLeadInSupabase(updatedLead);
          saveCallNotes(leadId, updatedHistory);
          return updatedLead;
        }
        return l;
      })
    );
  };

  const updateLeadFollowUp = (
    leadId: string,
    stage: Stage,
    nextFollowUpDate: string,
    note?: string
  ) => {
    const todayStr = new Date().toISOString().substring(0, 10);
    const callerName = currentUser?.name || 'Yameen';
    const newNote = note?.trim()
      ? {
          id: `note-${Date.now()}`,
          date: new Date().toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }),
          salesperson: callerName,
          rawNotes: `[${stage} scheduled for ${nextFollowUpDate}] ${note.trim()}`,
          aiAnalysis: {
            trueDesiredOutcome: 'Follow-up discussion scheduled',
            primaryMotivation: 'Program details and enrollment discussion',
            primaryObjection: 'Evaluating options',
            secondaryObjection: 'Scheduling',
            decisionFactors: ['Cohort curriculum', 'Timings', 'Fees'],
            decisionMaker: 'Lead',
            purchaseIntent: 80,
            recommendedFollowUp: nextFollowUpDate,
            recommendedStrategy: `Prepare tailored discussion for ${stage}.`
          }
        }
      : null;

    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const updatedHistory = newNote ? [newNote, ...(l.callNotesHistory || [])] : (l.callNotesHistory || []);
          const updatedLead: Lead = {
            ...l,
            crmStage: stage,
            nextFollowUp: nextFollowUpDate,
            lastContacted: todayStr,
            numberOfFollowUps: (l.numberOfFollowUps || 0) + 1,
            callNotesHistory: updatedHistory
          };
          updateLeadInSupabase(updatedLead);
          return updatedLead;
        }
        return l;
      })
    );
  };

  const toggleTaskStatus = (taskId: string) => {
    setTasks((prev) =>
      prev.map((t) => {
        if (t.id === taskId) {
          const updated = { ...t, status: (t.status === 'Completed' ? 'Pending' : 'Completed') as 'Pending' | 'Completed' };
          upsertTaskInSupabase(updated);
          return updated;
        }
        return t;
      })
    );
  };

  const addTask = (newTask: Task) => {
    setTasks((prev) => [newTask, ...prev]);
    upsertTaskInSupabase(newTask);
  };

  const updateProgram = (updatedProg: Program) => {
    setPrograms((prev) =>
      prev.map((p) => (p.id === updatedProg.id ? updatedProg : p))
    );
    upsertProgramInSupabase(updatedProg);
  };

  const addProgram = (newProg: Program) => {
    setPrograms((prev) => [...prev, newProg]);
    upsertProgramInSupabase(newProg);
  };

  const toggleIntegration = (id: string) => {
    setIntegrations((prev) =>
      prev.map((i) =>
        i.id === id
          ? { ...i, connected: !i.connected, status: !i.connected ? 'Active' : 'Placeholder' }
          : i
      )
    );
  };

  const simulateAiPrep = (leadId: string) => {
    setMasterLeads((prev) =>
      prev.map((l) => (l.id === leadId ? { ...l, crmStage: 'Call Pending' as Stage } : l))
    );
  };

  const logTimelineEvent = async (
    leadId: string,
    eventType: string,
    title: string,
    description: string,
    details?: any
  ) => {
    const performer = currentUser?.name || 'System';
    await insertTimelineEventToDb({
      leadId,
      eventType,
      performedByName: performer,
      details: {
        title,
        description,
        ...(details && typeof details === 'object' ? details : {})
      }
    });
  };

  const fetchLeadTimeline = async (leadId: string) => {
    return await fetchTimelineForLead(leadId);
  };

  const recordJourneyEvent = (
    leadId: string,
    eventType: 'journey_status_changed' | 'whatsapp_logged' | 'bant_captured' | 'discount_offered' | 'journey_exited',
    details: Record<string, any>,
    updates?: Partial<Lead>
  ) => {
    const actor = currentUser?.name || 'System';
    const existing = masterLeads.find((l) => l.id === leadId);

    if (updates) {
      const targetStage = updates.crmStage || existing?.crmStage;
      const isTerminalExit =
        eventType === 'journey_exited' ||
        Boolean(updates.exitedAt) ||
        (targetStage && ['Lost', 'Unqualified', 'Not Interested', 'Nurture', 'Converted'].includes(targetStage));

      const normalizedUpdates: Partial<Lead> = {
        ...updates,
        ...(isTerminalExit
          ? {
              nextStep: undefined,
              nextStepAt: undefined,
              nextStepType: undefined,
              nextTask: undefined,
              nextFollowUp: undefined
            }
          : {})
      };

      updateLead(leadId, normalizedUpdates);
      if (normalizedUpdates.crmStage && existing && existing.crmStage !== normalizedUpdates.crmStage) {
        insertStageHistoryToDb({
          leadId,
          fromStage: existing.crmStage,
          toStage: normalizedUpdates.crmStage,
          changedByName: actor,
          reason: normalizedUpdates.exitReason || details?.reason
        });
      }
    }

    insertTimelineEventToDb({
      leadId,
      eventType,
      performedByName: actor,
      details
    });
  };

  const logJourneyWhatsapp = (leadId: string, templateType: string) => {
    const existing = masterLeads.find((l) => l.id === leadId);
    const nextWaCount = (existing?.journeyWhatsappCount ?? 0) + 1;
    recordJourneyEvent(
      leadId,
      'whatsapp_logged',
      { templateType, count: nextWaCount },
      { journeyWhatsappCount: nextWaCount }
    );
  };

  const triggerManualSync = async () => {
    try {
      const fresh = await fetchLeadsFromSupabase();
      if (fresh && fresh.length > 0) {
        setMasterLeads(fresh);
      }
      const logs = await fetchSyncLogsFromDb();
      if (logs) setSyncLogs(logs);
      return { success: true, message: 'Leads & logs synchronized successfully', rowsProcessed: fresh?.length || 0 };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Sync failed' };
    }
  };

  const logCall = (
    leadId: string,
    outcome: string = 'Call Initiated',
    notes: string = '',
    nextActionData?: {
      action: string;
      dueDateTime: string;
      notes?: string;
    },
    telephony?: {
      provider?: string;
      durationSeconds?: number;
      recordingUrl?: string;
      providerCallId?: string;
    },
    extraUpdates?: Partial<Lead>,
    journeyEvent?: {
      eventType: 'journey_status_changed' | 'whatsapp_logged' | 'bant_captured' | 'discount_offered' | 'journey_exited';
      details: Record<string, any>;
    },
    calledAt?: string
  ) => {
    const targetLead = masterLeads.find((l) => l.id === leadId);
    const callerName = currentUser?.name || 'Yameen';
    // The salesperson may write up a call made earlier
    const now = calledAt || new Date().toISOString();

    let firstCallAt = targetLead?.firstCallAt;
    let timeToFirstCallSeconds = targetLead?.timeToFirstCallSeconds;

    if (!firstCallAt && targetLead) {
      firstCallAt = now;
      const baseTime = targetLead.dateCaptured || targetLead.createdTime || targetLead.journeyEnteredAt || targetLead.assignedAt;
      if (baseTime) {
        const parsedBase = new Date(baseTime);
        if (!isNaN(parsedBase.getTime())) {
          timeToFirstCallSeconds = Math.max(0, Math.round((new Date(now).getTime() - parsedBase.getTime()) / 1000));
        }
      }
    }

    const newActivity: CallActivity = {
      id: `call-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      leadId,
      leadName: targetLead ? targetLead.fullName : 'Lead',
      leadPhone: targetLead ? targetLead.phone : '',
      programName: targetLead ? targetLead.programName : 'AI Program',
      timestamp: now,
      outcome,
      notes: notes || (outcome === 'Call Initiated' ? 'Direct phone call placed' : `Call outcome marked as ${outcome}`),
      salesperson: callerName,
      provider: telephony?.provider || 'manual',
      recordingUrl: telephony?.recordingUrl,
      nextAction: nextActionData?.action,
      nextActionDue: nextActionData?.dueDateTime
    };

    setCallActivities((prev) => [newActivity, ...prev]);

    // Insert into public.calls table using camelCase contract
    insertCallRecordToDb({
      id: newActivity.id,
      leadId,
      salespersonName: callerName,
      salespersonId: currentUser?.id,
      outcome,
      notes: notes || 'Call logged',
      durationSeconds: telephony?.durationSeconds || 0,
      recordingUrl: telephony?.recordingUrl,
      provider: telephony?.provider || 'manual',
      providerCallId: telephony?.providerCallId,
      calledAt: now,
      nextAction: nextActionData?.action,
      nextActionDue: nextActionData?.dueDateTime
    });

    // Timeline event
    insertTimelineEventToDb({
      leadId,
      eventType: 'call_logged',
      performedByName: callerName,
      details: {
        title: `Call: ${outcome}`,
        description: `${callerName} called ${targetLead?.fullName || 'lead'}: ${notes || outcome}`,
        outcome,
        duration: telephony?.durationSeconds,
        nextAction: nextActionData
      }
    });

    // Also persist call note, outcome, and timestamps to Supabase on the lead
    const newCallNote = {
      id: `note-${Date.now()}`,
      date: now,
      salesperson: callerName,
      rawNotes: `[Outcome: ${outcome}] ${notes || 'Direct outreach call placed'}${nextActionData ? ` | Next: ${nextActionData.action} (${nextActionData.dueDateTime})` : ''}`,
      aiAnalysis: {
        trueDesiredOutcome: outcome,
        primaryMotivation: 'Outreach engagement',
        purchaseIntent: outcome === 'Interested' || outcome === 'Qualified' ? 85 : 60
      }
    };

    let nextTaskObj = targetLead?.nextTask;
    if (nextActionData && nextActionData.action) {
      nextTaskObj = {
        id: `task-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        leadId,
        owner: callerName,
        taskType: (['Call', 'WhatsApp', 'Session', 'Payment Follow-Up', 'Review'].includes(nextActionData.action) ? nextActionData.action : 'Call') as any,
        dueDateTime: nextActionData.dueDateTime,
        priority: 'High',
        completionStatus: 'Pending',
        notes: nextActionData.notes || notes
      };
    }

    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const updatedHistory = [newCallNote, ...(l.callNotesHistory || [])];
          const shouldUpdateStage = [
            'Qualified', 'Interested', 'Did Not Pick The Call', 'Call Later',
            'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Details Sent on WhatsApp',
            'Not Interested', 'Unqualified'
          ].includes(outcome);

          const isMissedCall = ['No answer', 'Busy', 'Did Not Pick The Call', 'Did Not Receive Call', 'Contacting'].includes(outcome);
          const nextContactAttempts = isMissedCall
            ? (l.journeyContactAttempts ?? l.numberOfCalls ?? 0) + 1
            : (l.journeyContactAttempts ?? l.numberOfCalls ?? 0);

          const isClosingCall =
            journeyEvent?.eventType === 'journey_exited' ||
            Boolean(extraUpdates?.exitedAt) ||
            (extraUpdates?.crmStage &&
              ['Lost', 'Unqualified', 'Not Interested', 'Nurture', 'Converted'].includes(extraUpdates.crmStage));

          const updated: Lead = {
            ...l,
            numberOfCalls: (l.numberOfCalls || 0) + 1,
            journeyContactAttempts: nextContactAttempts,
            // A back-dated call must not move "last contacted" backwards
            lastContacted: new Date(l.lastContacted || '').getTime() > new Date(now).getTime() ? l.lastContacted : now,
            firstCallAt: firstCallAt || l.firstCallAt,
            timeToFirstCallSeconds: timeToFirstCallSeconds ?? l.timeToFirstCallSeconds,
            callNotesHistory: updatedHistory,
            ...(isClosingCall
              ? {
                  nextTask: undefined,
                  nextFollowUp: undefined,
                  nextStep: undefined,
                  nextStepAt: undefined,
                  nextStepType: undefined
                }
              : {
                  nextTask: nextTaskObj || l.nextTask,
                  nextFollowUp: nextActionData?.dueDateTime || l.nextFollowUp,
                  ...(nextActionData?.dueDateTime
                    ? {
                        nextStep: nextActionData.notes || nextActionData.action || l.nextStep,
                        nextStepAt: nextActionData.dueDateTime
                      }
                    : {})
                }),
            ...(shouldUpdateStage ? { crmStage: outcome as Stage } : {}),
            ...(extraUpdates || {}),
            ...(isClosingCall
              ? {
                  nextTask: undefined,
                  nextFollowUp: undefined,
                  nextStep: undefined,
                  nextStepAt: undefined,
                  nextStepType: undefined
                }
              : {})
          };
          updateLeadInSupabase(updated);
          saveCallNotes(leadId, updatedHistory);
          return updated;
        }
        return l;
      })
    );

    if (journeyEvent) {
      if (extraUpdates?.crmStage && targetLead && targetLead.crmStage !== extraUpdates.crmStage) {
        insertStageHistoryToDb({
          leadId,
          fromStage: targetLead.crmStage,
          toStage: extraUpdates.crmStage,
          changedByName: callerName,
          reason: extraUpdates.exitReason || journeyEvent.details?.reason
        });
      }
      insertTimelineEventToDb({
        leadId,
        eventType: journeyEvent.eventType,
        performedByName: callerName,
        details: journeyEvent.details
      });
    }
  };

  const updateLeadLifecycleStage = (leadId: string, stage: LeadLifecycleStage) => {
    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          let crmStage: Stage = l.crmStage;
          if (stage === 'New') crmStage = 'New Lead';
          else if (stage === 'Contacting') crmStage = 'Call Pending';
          else if (stage === 'Connected') crmStage = 'Connected';
          else if (stage === 'Qualified') crmStage = 'Qualified';
          else if (stage === 'Session Scheduled') crmStage = 'Interested';
          else if (stage === 'Session Completed') crmStage = 'Joined Session';
          else if (stage === 'Payment Pending') crmStage = 'Payment Pending';
          else if (stage === 'Paid / Enrolled') crmStage = 'Converted';
          else if (stage === 'Closed Lost') crmStage = 'Lost';
          else if (stage === 'Unqualified') crmStage = 'Unqualified';

          const updated = { ...l, leadStage: stage, crmStage };
          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );
  };

  const createNextTask = (taskData: Omit<NextTask, 'id'>) => {
    const newTask: NextTask = {
      ...taskData,
      id: `task-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`
    };
    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === taskData.leadId) {
          const updated = { ...l, nextTask: newTask, nextFollowUp: newTask.dueDateTime };
          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );
  };

  const completeNextTask = (leadId: string, taskId: string) => {
    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId && l.nextTask && l.nextTask.id === taskId) {
          const updated = {
            ...l,
            nextTask: { ...l.nextTask, completionStatus: 'Completed' as const }
          };
          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );
  };

  const updatePaymentState = (
    leadId: string,
    paymentState: PaymentState,
    amount: number = 0,
    transactionRef: string = ''
  ) => {
    const timestamp = new Date().toISOString();
    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const matchedProg = programs.find((p) => p.id === l.programId);
          const defaultProgramFee = getProgramFee(programs, l.programId);
          const rec: PaymentRecord = {
            id: `pay-${Date.now()}`,
            leadId,
            leadName: l.fullName,
            programId: l.programId,
            amount: amount || (paymentState === 'Paid in full' || paymentState === 'Payment cleared' ? defaultProgramFee : paymentState === 'Deposit received' ? 5000 : 0),
            paymentState,
            transactionRef: transactionRef || `TXN-${Math.random().toString(36).substr(2, 8).toUpperCase()}`,
            timestamp
          };
          const isPaid = paymentState === 'Paid in full' || paymentState === 'Payment cleared';
          const isPartial = paymentState === 'Deposit received';
          const updated: Lead = {
            ...l,
            paymentState,
            paymentStatus: isPaid ? 'Paid' : isPartial ? 'Partial' : 'Unpaid',
            amountPaid: rec.amount,
            enrollmentStatus: isPaid ? 'Enrolled' : isPartial ? 'Reserved' : 'Not Enrolled',
            leadStage: isPaid ? 'Paid / Enrolled' : paymentState === 'Payment link sent' ? 'Payment Pending' : (l.leadStage || 'New'),
            crmStage: isPaid ? 'Converted' : (l.crmStage || 'New Lead'),
            paymentRecords: [rec, ...(l.paymentRecords || [])]
          };
          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );
  };

  const recordActivity = (
    leadId: string,
    activityType: 'Call' | 'WhatsApp' | 'Note' | 'Stage Change',
    outcome: ActivityOutcome | string,
    notes: string,
    nextTaskData?: {
      taskType: 'Call' | 'WhatsApp' | 'Session' | 'Payment Follow-Up' | 'Review';
      dueDateTime: string;
      notes?: string;
    },
    durationSeconds: number = 0
  ) => {
    const callerName = currentUser?.name || 'Yameen';
    const timestamp = new Date().toISOString();

    let createdTask: NextTask | undefined;
    if (nextTaskData && nextTaskData.dueDateTime) {
      createdTask = {
        id: `task-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        leadId,
        owner: callerName,
        taskType: nextTaskData.taskType || 'Call',
        dueDateTime: nextTaskData.dueDateTime,
        priority: 'High',
        completionStatus: 'Pending',
        notes: nextTaskData.notes || notes
      };
    }

    const activity: ActivityRecord = {
      id: `act-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      leadId,
      activityType,
      outcome,
      notes,
      durationSeconds,
      performedBy: callerName,
      timestamp,
      nextTaskCreated: createdTask
    };

    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          let nextLeadStage: LeadLifecycleStage = l.leadStage || 'New';
          if (outcome === 'Interested') nextLeadStage = 'Connected';
          else if (outcome === 'Connected') nextLeadStage = 'Connected';
          else if (outcome === 'No answer' && nextLeadStage === 'New') nextLeadStage = 'Contacting';
          else if (outcome === 'WhatsApp sent' && nextLeadStage === 'New') nextLeadStage = 'Contacting';
          else if (outcome === 'Not interested') nextLeadStage = 'Closed Lost';

          const existingActivities = l.activities || [];
          const existingCallNotes = l.callNotesHistory || [];

          const newNote = {
            id: `note-${Date.now()}`,
            date: timestamp,
            salesperson: callerName,
            rawNotes: `[${activityType} - ${outcome}] ${notes}`,
            aiAnalysis: {
              trueDesiredOutcome: outcome,
              primaryMotivation: 'Outreach engagement',
              purchaseIntent: outcome === 'Interested' ? 85 : 60
            }
          };

          const isCall = activityType === 'Call';
          const isWa = activityType === 'WhatsApp';
          const isMissed = ['No answer', 'Busy', 'Did Not Pick The Call', 'Did Not Receive Call'].includes(String(outcome));

          let nextFirstCallAt = l.firstCallAt;
          let nextTimeToFirstCall = l.timeToFirstCallSeconds;
          if (isCall && !nextFirstCallAt) {
            nextFirstCallAt = timestamp;
            const baseTime = l.dateCaptured || l.createdTime || l.journeyEnteredAt || l.assignedAt;
            if (baseTime) {
              const parsedBase = new Date(baseTime);
              if (!isNaN(parsedBase.getTime())) {
                nextTimeToFirstCall = Math.max(0, Math.round((new Date(timestamp).getTime() - parsedBase.getTime()) / 1000));
              }
            }
          }

          const updated: Lead = {
            ...l,
            numberOfCalls: isCall ? (l.numberOfCalls || 0) + 1 : (l.numberOfCalls || 0),
            journeyContactAttempts: isCall && isMissed ? (l.journeyContactAttempts ?? l.numberOfCalls ?? 0) + 1 : (l.journeyContactAttempts ?? l.numberOfCalls ?? 0),
            journeyWhatsappCount: isWa ? (l.journeyWhatsappCount ?? 0) + 1 : (l.journeyWhatsappCount ?? 0),
            firstCallAt: nextFirstCallAt,
            timeToFirstCallSeconds: nextTimeToFirstCall,
            lastContacted: timestamp,
            lastActivityOutcome: outcome as ActivityOutcome,
            leadStage: nextLeadStage,
            nextTask: createdTask || l.nextTask,
            nextFollowUp: createdTask ? createdTask.dueDateTime : l.nextFollowUp,
            ...(createdTask
              ? {
                  nextStep: createdTask.notes || createdTask.taskType || l.nextStep,
                  nextStepAt: createdTask.dueDateTime
                }
              : {}),
            activities: [activity, ...existingActivities],
            callNotesHistory: [newNote, ...existingCallNotes]
          };

          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );

    if (activityType === 'Call') {
      const targetLead = masterLeads.find((l) => l.id === leadId);
      const newCallAct: CallActivity = {
        id: `call-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        leadId,
        leadName: targetLead ? targetLead.fullName : 'Lead',
        leadPhone: targetLead ? targetLead.phone : '',
        programName: targetLead ? targetLead.programName : 'AI Program',
        timestamp,
        outcome: String(outcome),
        notes: notes || `Call logged as ${outcome}`,
        salesperson: callerName,
        durationSeconds
      };
      setCallActivities((prev) => [newCallAct, ...prev]);
    }
  };

  // 1. PATHWAY 1: SCHEDULE 1-ON-1 MEETING WITH MENTOR
  const scheduleMentorMeeting = (
    leadId: string,
    meetingData: Omit<MentorMeeting, 'id' | 'createdAt'>,
    callDurationSeconds: number = 300,
    callNotes: string = ''
  ) => {
    const callerName = currentUser?.name || 'Yameen';
    const timestamp = new Date().toISOString();
    const newMeeting: MentorMeeting = {
      id: `mentor-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      createdAt: timestamp,
      ...meetingData
    };

    const task: NextTask = {
      id: `task-mentor-${Date.now()}`,
      leadId,
      owner: callerName,
      taskType: 'Session',
      dueDateTime: meetingData.scheduledAt,
      priority: 'Critical',
      completionStatus: 'Pending',
      notes: `1-on-1 Mentor Strategy Session with ${meetingData.mentorName}. Link: ${meetingData.meetingLink || 'Google Meet'}`
    };

    const summaryNotes =
      callNotes ||
      `Spoke with candidate for ${Math.round(callDurationSeconds / 60)} mins. Scheduled 1-on-1 Mentor Strategy Session with ${meetingData.mentorName} on ${meetingData.scheduledAt}.`;

    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const currentCalls = l.outreachCadence?.callsAttempted ?? (l.numberOfCalls || 0);
          const currentWa = l.outreachCadence?.whatsappAttempted ?? 0;
          const updatedCadence: OutreachCadence = {
            callsAttempted: currentCalls + 1,
            maxCalls: 6,
            whatsappAttempted: currentWa,
            maxWhatsapp: 3,
            cycleStart: l.outreachCadence?.cycleStart || l.dateCaptured || timestamp,
            workingHoursStart: 7,
            workingHoursEnd: 20
          };

          const newNote = {
            id: `note-${Date.now()}`,
            date: timestamp,
            salesperson: callerName,
            rawNotes: `[🎓 Mentor Session Scheduled] ${summaryNotes}`,
            aiAnalysis: {
              trueDesiredOutcome: 'Mentor Session Scheduled',
              primaryMotivation: '1-on-1 Mentorship & Career Guidance',
              purchaseIntent: 90
            }
          };

          const updated: Lead = {
            ...l,
            crmStage: 'Mentor Session Scheduled',
            leadStage: 'Session Scheduled',
            lastContacted: timestamp,
            lastActivityOutcome: 'Follow-up scheduled',
            numberOfCalls: (l.numberOfCalls || 0) + 1,
            nextTask: task,
            nextFollowUp: meetingData.scheduledAt,
            mentorMeeting: newMeeting,
            outreachCadence: updatedCadence,
            callNotesHistory: [newNote, ...(l.callNotesHistory || [])]
          };

          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );

    const targetLead = masterLeads.find((l) => l.id === leadId);
    const newCallAct: CallActivity = {
      id: `call-mentor-${Date.now()}`,
      leadId,
      leadName: targetLead ? targetLead.fullName : 'Lead',
      leadPhone: targetLead ? targetLead.phone : '',
      programName: targetLead ? targetLead.programName : 'AI Program',
      timestamp,
      outcome: 'Mentor Session Scheduled',
      notes: summaryNotes,
      salesperson: callerName,
      durationSeconds: callDurationSeconds
    };
    setCallActivities((prev) => [newCallAct, ...prev]);
  };

  // 2. PATHWAY 2: INVITE TO LIVE DEMO SESSION
  const inviteDemoSession = (
    leadId: string,
    demoData: Omit<DemoSession, 'id' | 'createdAt'>,
    callDurationSeconds: number = 0,
    callNotes: string = ''
  ) => {
    const callerName = currentUser?.name || 'Yameen';
    const timestamp = new Date().toISOString();
    const newDemo: DemoSession = {
      id: `demo-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      createdAt: timestamp,
      ...demoData
    };

    const task: NextTask = {
      id: `task-demo-${Date.now()}`,
      leadId,
      owner: callerName,
      taskType: 'Session',
      dueDateTime: demoData.scheduledAt,
      priority: 'High',
      completionStatus: 'Pending',
      notes: `Live Demo Session: ${demoData.sessionTitle}. Link: ${demoData.sessionLink || 'Live Demo Link'}`
    };

    const summaryNotes =
      callNotes || `Invited candidate to Live Demo Session: ${demoData.sessionTitle} on ${demoData.scheduledAt}.`;

    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const currentWa = (l.outreachCadence?.whatsappAttempted ?? 0) + 1;
          const updatedCadence: OutreachCadence = {
            callsAttempted: l.outreachCadence?.callsAttempted ?? (l.numberOfCalls || 0),
            maxCalls: 6,
            whatsappAttempted: currentWa,
            maxWhatsapp: 3,
            cycleStart: l.outreachCadence?.cycleStart || l.dateCaptured || timestamp,
            workingHoursStart: 7,
            workingHoursEnd: 20
          };

          const newNote = {
            id: `note-${Date.now()}`,
            date: timestamp,
            salesperson: callerName,
            rawNotes: `[🖥️ Demo Session Invited] ${summaryNotes}`,
            aiAnalysis: {
              trueDesiredOutcome: 'Demo Session Invitation',
              primaryMotivation: 'Curriculum & Hands-on Evaluation',
              purchaseIntent: 80
            }
          };

          const updated: Lead = {
            ...l,
            crmStage: 'Demo Session Scheduled',
            leadStage: 'Session Scheduled',
            lastContacted: timestamp,
            lastActivityOutcome: 'WhatsApp sent',
            nextTask: task,
            nextFollowUp: demoData.scheduledAt,
            demoSession: newDemo,
            outreachCadence: updatedCadence,
            callNotesHistory: [newNote, ...(l.callNotesHistory || [])]
          };

          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );

    const targetLead = masterLeads.find((l) => l.id === leadId);
    const newCallAct: CallActivity = {
      id: `call-demo-${Date.now()}`,
      leadId,
      leadName: targetLead ? targetLead.fullName : 'Lead',
      leadPhone: targetLead ? targetLead.phone : '',
      programName: targetLead ? targetLead.programName : 'AI Program',
      timestamp,
      outcome: 'Demo Session Invited',
      notes: summaryNotes,
      salesperson: callerName,
      durationSeconds: callDurationSeconds
    };
    setCallActivities((prev) => [newCallAct, ...prev]);
  };

  // 3. PATHWAY 3: DIRECT COURSE SALE & CHECKOUT
  const initiateDirectSale = (
    leadId: string,
    saleData: Omit<DirectSale, 'id' | 'createdAt'>,
    callDurationSeconds: number = 0,
    callNotes: string = ''
  ) => {
    const callerName = currentUser?.name || 'Yameen';
    const timestamp = new Date().toISOString();
    const newSale: DirectSale = {
      id: `sale-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      createdAt: timestamp,
      ...saleData
    };

    const isPaidInFull = saleData.status === 'Paid in Full';
    const isDeposit = saleData.status === 'Deposit Received';

    const targetStage: Stage = isPaidInFull ? 'Converted' : 'Payment Pending';
    const targetLeadStage: LeadLifecycleStage = isPaidInFull ? 'Paid / Enrolled' : 'Payment Pending';
    const targetPaymentState: PaymentState = isPaidInFull
      ? 'Paid in full'
      : isDeposit
      ? 'Deposit received'
      : 'Payment link sent';

    const amountPaid = isPaidInFull ? saleData.finalAmount : isDeposit ? 5000 : 0;

    const task: NextTask = {
      id: `task-sale-${Date.now()}`,
      leadId,
      owner: callerName,
      taskType: 'Payment Follow-Up',
      dueDateTime: new Date(Date.now() + 86400000).toISOString().substring(0, 16).replace('T', ' '),
      priority: 'Critical',
      completionStatus: isPaidInFull ? 'Completed' : 'Pending',
      notes: isPaidInFull
        ? `Payment verified ₹${saleData.finalAmount}. Onboard to cohort.`
        : `Payment follow-up for ${saleData.paymentPlan} (Link: ${saleData.paymentLink})`
    };

    const summaryNotes =
      callNotes ||
      `Direct Sale: ${saleData.programName} - ${saleData.paymentPlan} for ₹${saleData.finalAmount.toLocaleString('en-IN')}. Status: ${saleData.status}.`;

    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const newNote = {
            id: `note-${Date.now()}`,
            date: timestamp,
            salesperson: callerName,
            rawNotes: `[💳 Direct Course Sale] ${summaryNotes}`,
            aiAnalysis: {
              trueDesiredOutcome: isPaidInFull ? 'Student Enrolled' : 'Checkout Link Shared',
              primaryMotivation: 'Immediate Enrollment',
              purchaseIntent: isPaidInFull ? 100 : 95
            }
          };

          const updated: Lead = {
            ...l,
            crmStage: targetStage,
            leadStage: targetLeadStage,
            paymentState: targetPaymentState,
            paymentStatus: isPaidInFull ? 'Paid' : isDeposit ? 'Partial' : 'Unpaid',
            enrollmentStatus: isPaidInFull ? 'Enrolled' : isDeposit ? 'Reserved' : 'Not Enrolled',
            amountPaid: amountPaid > 0 ? amountPaid : l.amountPaid,
            lastContacted: timestamp,
            lastActivityOutcome: isPaidInFull ? 'Connected' : 'WhatsApp sent',
            nextTask: task,
            directSale: newSale,
            callNotesHistory: [newNote, ...(l.callNotesHistory || [])]
          };

          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );

    const targetLead = masterLeads.find((l) => l.id === leadId);
    const newCallAct: CallActivity = {
      id: `call-sale-${Date.now()}`,
      leadId,
      leadName: targetLead ? targetLead.fullName : 'Lead',
      leadPhone: targetLead ? targetLead.phone : '',
      programName: targetLead ? targetLead.programName : 'AI Program',
      timestamp,
      outcome: targetStage,
      notes: summaryNotes,
      salesperson: callerName,
      durationSeconds: callDurationSeconds
    };
    setCallActivities((prev) => [newCallAct, ...prev]);
  };

  // 4. CADENCE TOUCH INCREMENT (PDF Stage 1 limits: 6 Calls / 3 WhatsApp over 3 days)
  const incrementCadenceTouch = (leadId: string, touchType: 'Call' | 'WhatsApp') => {
    const timestamp = new Date().toISOString();
    setMasterLeads((prev) =>
      prev.map((l) => {
        if (l.id === leadId) {
          const currentCalls = l.journeyContactAttempts ?? l.outreachCadence?.callsAttempted ?? (l.numberOfCalls || 0);
          const currentWa = l.journeyWhatsappCount ?? l.outreachCadence?.whatsappAttempted ?? 0;
          const newCalls = touchType === 'Call' ? currentCalls + 1 : currentCalls;
          const newWa = touchType === 'WhatsApp' ? currentWa + 1 : currentWa;

          const updatedCadence: OutreachCadence = {
            callsAttempted: newCalls,
            maxCalls: 6,
            whatsappAttempted: newWa,
            maxWhatsapp: 3,
            cycleStart: l.outreachCadence?.cycleStart || l.journeyEnteredAt || l.dateCaptured || timestamp,
            workingHoursStart: 7,
            workingHoursEnd: 20,
            isCompleted: newCalls >= 6 && newWa >= 3
          };

          const updated: Lead = {
            ...l,
            numberOfCalls: touchType === 'Call' ? (l.numberOfCalls || 0) + 1 : (l.numberOfCalls || 0),
            journeyContactAttempts: newCalls,
            journeyWhatsappCount: newWa,
            outreachCadence: updatedCadence,
            lastContacted: timestamp
          };
          updateLeadInSupabase(updated);
          return updated;
        }
        return l;
      })
    );
  };

  // ==========================================
  // STEP 2C: UNIVERSAL INGESTION & FLEXIBLE FIELDS METHODS
  // ==========================================

  const ingestImportBatch = (rows: Record<string, any>[], options: any) => {
    const result = ingestLeadRows(
      rows,
      masterLeads,
      customFields,
      scoringRules,
      salespeople,
      {
        ...options,
        importedBy: currentUser?.name || 'Maaz Patel'
      }
    );

    // Update master leads & persist created/modified leads to Supabase
    setMasterLeads(result.updatedLeads);
    localStorage.setItem('AIVALYTICS_LEADS_DATASET', JSON.stringify(result.updatedLeads));
    const modifiedIds = new Set(Object.keys(result.previousLeadSnapshots || {}));
    const createdIds = new Set(result.createdLeads.map((l) => l.id));
    const leadsToInsert = result.updatedLeads.filter((l) => createdIds.has(l.id));
    const leadsToUpdate = result.updatedLeads.filter((l) => !createdIds.has(l.id) && modifiedIds.has(l.id));
    if (leadsToInsert.length > 0) {
      insertBulkLeadsToSupabase(leadsToInsert);
    }
    if (leadsToUpdate.length > 0) {
      updateBulkLeadsInSupabase(leadsToUpdate);
    }

    // Update submissions & answers
    const updatedSubmissions = [...result.submissions, ...submissions];
    setSubmissions(updatedSubmissions);
    localStorage.setItem('AIVALYTICS_SUBMISSIONS', JSON.stringify(updatedSubmissions));

    const updatedAnswers = [...result.answers, ...questionAnswers];
    setQuestionAnswers(updatedAnswers);
    localStorage.setItem('AIVALYTICS_QUESTION_ANSWERS', JSON.stringify(updatedAnswers));

    // Create & append Import Batch
    const batchId = options.importBatchId || `batch-${Date.now()}`;
    const newBatch: ImportBatch = {
      id: batchId,
      importedBy: currentUser?.name || 'Maaz Patel',
      importedAt: new Date().toISOString(),
      source: options.source,
      filename: options.sourceName,
      counts: result.counts,
      conflicts: result.conflicts,
      errors: result.errors,
      status: 'completed',
      undoAvailableUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      revertPayload: {
        createdLeadIds: result.createdLeads.map((l) => l.id),
        previousLeadSnapshots: result.previousLeadSnapshots
      }
    };

    const updatedBatches = [newBatch, ...importBatches];
    setImportBatches(updatedBatches);
    localStorage.setItem('AIVALYTICS_IMPORT_BATCHES', JSON.stringify(updatedBatches));

    return { ...result, batch: newBatch };
  };

  const undoImportBatch = (batchId: string): boolean => {
    const batch = importBatches.find((b) => b.id === batchId);
    if (!batch || batch.status === 'reverted') return false;

    const expiry = new Date(batch.undoAvailableUntil).getTime();
    if (Date.now() > expiry) return false;

    const payload = batch.revertPayload;
    if (!payload) return false;

    // 1. Remove created leads and revert modified leads (and sync to Supabase)
    setMasterLeads((prev) => {
      const revertedModified: Lead[] = [];
      const reverted = prev
        .filter((l) => !payload.createdLeadIds.includes(l.id))
        .map((l) => {
          if (payload.previousLeadSnapshots && payload.previousLeadSnapshots[l.id]) {
            const restored = { ...l, ...payload.previousLeadSnapshots[l.id] };
            revertedModified.push(restored);
            return restored;
          }
          return l;
        });
      localStorage.setItem('AIVALYTICS_LEADS_DATASET', JSON.stringify(reverted));
      if (payload.createdLeadIds.length > 0) {
        deleteBulkLeadsFromSupabase(payload.createdLeadIds);
      }
      if (revertedModified.length > 0) {
        updateBulkLeadsInSupabase(revertedModified);
      }
      return reverted;
    });

    // 2. Mark batch reverted
    setImportBatches((prev) => {
      const updated = prev.map((b) => (b.id === batchId ? { ...b, status: 'reverted' as const } : b));
      localStorage.setItem('AIVALYTICS_IMPORT_BATCHES', JSON.stringify(updated));
      return updated;
    });

    return true;
  };

  const resolveConflict = (batchId: string, conflictId: string, useNewValue: boolean) => {
    let targetConflict: ImportBatchConflict | undefined;

    setImportBatches((prev) => {
      const updatedBatches = prev.map((b) => {
        if (b.id === batchId) {
          const updatedConflicts = b.conflicts.map((c) => {
            if (c.id === conflictId) {
              targetConflict = c;
              return { ...c, resolved: true, usedNewValue };
            }
            return c;
          });
          return { ...b, conflicts: updatedConflicts };
        }
        return b;
      });
      localStorage.setItem('AIVALYTICS_IMPORT_BATCHES', JSON.stringify(updatedBatches));
      return updatedBatches;
    });

    if (useNewValue && targetConflict) {
      setMasterLeads((prev) => {
        const updated = prev.map((l) => {
          if (l.id === targetConflict!.contactId) {
            const resolvedLead = { ...l, [targetConflict!.fieldKey]: targetConflict!.newValue };
            updateLeadInSupabase(resolvedLead);
            return resolvedLead;
          }
          return l;
        });
        localStorage.setItem('AIVALYTICS_LEADS_DATASET', JSON.stringify(updated));
        return updated;
      });
    }
  };

  const addCustomField = (field: Omit<CustomField, 'id' | 'createdAt'>): CustomField => {
    const newField: CustomField = {
      ...field,
      id: `cf-${Date.now()}`,
      createdAt: new Date().toISOString().substring(0, 10)
    };
    setCustomFields((prev) => {
      const updated = [...prev, newField];
      localStorage.setItem('AIVALYTICS_CUSTOM_FIELDS', JSON.stringify(updated));
      return updated;
    });
    return newField;
  };

  const updateCustomField = (id: string, updates: Partial<CustomField>) => {
    setCustomFields((prev) => {
      const updated = prev.map((f) => (f.id === id ? { ...f, ...updates } : f));
      localStorage.setItem('AIVALYTICS_CUSTOM_FIELDS', JSON.stringify(updated));
      return updated;
    });
  };

  const archiveCustomField = (id: string, activeState?: boolean) => {
    setCustomFields((prev) => {
      const updated = prev.map((f) =>
        f.id === id ? { ...f, active: activeState !== undefined ? activeState : false } : f
      );
      localStorage.setItem('AIVALYTICS_CUSTOM_FIELDS', JSON.stringify(updated));
      return updated;
    });
  };

  const addQuestionBankItem = (item: Omit<QuestionBankItem, 'id'>): QuestionBankItem => {
    const newItem: QuestionBankItem = {
      ...item,
      id: `qb-${Date.now()}`
    };
    setQuestionBank((prev) => {
      const updated = [...prev, newItem];
      localStorage.setItem('AIVALYTICS_QUESTION_BANK', JSON.stringify(updated));
      return updated;
    });
    return newItem;
  };

  const updateQuestionBankItem = (id: string, updates: Partial<QuestionBankItem>) => {
    setQuestionBank((prev) => {
      const updated = prev.map((q) => (q.id === id ? { ...q, ...updates } : q));
      localStorage.setItem('AIVALYTICS_QUESTION_BANK', JSON.stringify(updated));
      return updated;
    });
  };

  const deleteQuestionBankItem = (id: string) => {
    setQuestionBank((prev) => {
      const updated = prev.filter((q) => q.id !== id);
      localStorage.setItem('AIVALYTICS_QUESTION_BANK', JSON.stringify(updated));
      return updated;
    });
  };

  const saveScoringRule = (rule: ScoringRule) => {
    setScoringRulesState((prev) => {
      const exists = prev.some((r) => r.id === rule.id);
      const updated = exists ? prev.map((r) => (r.id === rule.id ? rule : r)) : [...prev, rule];
      localStorage.setItem('AIVALYTICS_SCORING_RULES', JSON.stringify(updated));
      return updated;
    });
  };

  const saveMappingTemplate = (template: Omit<MappingTemplate, 'id' | 'updatedAt'>): MappingTemplate => {
    const newTpl: MappingTemplate = {
      ...template,
      id: `mt-${Date.now()}`,
      updatedAt: new Date().toISOString().substring(0, 10)
    };
    setMappingTemplates((prev) => {
      const updated = [newTpl, ...prev.filter((t) => t.name !== template.name)];
      localStorage.setItem('AIVALYTICS_MAPPING_TEMPLATES', JSON.stringify(updated));
      return updated;
    });
    return newTpl;
  };

  const promoteQuestionToCustomField = (
    questionKey: string,
    label: string,
    type: CustomFieldType = 'text',
    options?: string[]
  ): CustomField => {
    const existing = customFields.find((f) => f.key === questionKey);
    if (existing) return existing;
    return addCustomField({
      key: questionKey,
      label: label || questionKey,
      type: type,
      options: options || [],
      programScope: 'All',
      active: true
    });
  };

  const todayStr = new Date().toISOString().substring(0, 10);
  const todayCallActivities = callActivities.filter((c) => {
    const isToday = c.timestamp.startsWith(todayStr);
    if (!isToday) return false;
    if (currentUser?.role === 'Salesperson') {
      return c.salesperson === currentUser.name;
    }
    if (currentUser?.role === 'Admin' && adminWitnessRep) {
      return c.salesperson === adminWitnessRep;
    }
    return salespersonFilter === 'All' ? true : c.salesperson === salespersonFilter;
  });
  const todayCallsCount = todayCallActivities.length;

  return (
    <AppContext.Provider
      value={{
        leads,
        allLeads: contextAllLeads,
        adminWitnessRep,
        setAdminWitnessRep,
        selectedLeadId,
        setSelectedLeadId,
        tasks,
        programs,
        integrations,
        callActivities,
        todayCallsCount,
        todayCallActivities,
        dailyCallGoal,
        setDailyCallGoal,
        logCall,
        logTimelineEvent,
        fetchLeadTimeline,
        logJourneyWhatsapp,
        recordJourneyEvent,
        syncLogs,
        triggerManualSync,
        addLead,
        updateLead,
        saveLeadRemarks,
        bulkAddLeads,
        updateLeadStage,
        deleteLead,
        deleteBulkLeads,
        bulkUpdateStage,
        addCallNote,
        updateLeadFollowUp,
        toggleTaskStatus,
        addTask,
        updateProgram,
        addProgram,
        toggleIntegration,
        simulateAiPrep,
        // Sales Team & Role Management
        salespeople,
        currentUser,
        authReady,
        authAccessDenied,
        setCurrentUser,
        salespersonFilter,
        setSalespersonFilter,
        roundRobinEnabled,
        setRoundRobinEnabled,
        assignLead,
        bulkAssignLeads,
        autoDistributeRoundRobin,
        addSalesperson,
        updateSalesperson,
        deleteSalesperson,
        // Decoupled Operations & 3 Conversion Pathways
        recordActivity,
        updateLeadLifecycleStage,
        updatePaymentState,
        createNextTask,
        completeNextTask,
        scheduleMentorMeeting,
        inviteDemoSession,
        initiateDirectSale,
        incrementCadenceTouch,
        // Step 2C: Flexible Fields, Ingestion & Q&A
        customFields,
        submissions,
        questionAnswers,
        mappingTemplates,
        importBatches,
        questionBank,
        scoringRules,
        ingestImportBatch,
        undoImportBatch,
        resolveConflict,
        addCustomField,
        updateCustomField,
        archiveCustomField,
        addQuestionBankItem,
        updateQuestionBankItem,
        deleteQuestionBankItem,
        saveScoringRule,
        saveMappingTemplate,
        promoteQuestionToCustomField
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within AppProvider');
  return context;
};
