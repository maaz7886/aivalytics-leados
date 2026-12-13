// src/types/index.ts

export type Role = 'Admin' | 'Salesperson';

export interface Salesperson {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: Role;
  title: string;
  status: 'Active' | 'Inactive';
  dailyCallTarget: number;
  dailyLeadCapacity: number;
  assignedCountToday?: number;
  avatarColor: string;
  joinedDate: string;
  bio?: string;
  programFocus?: 'AI-PM' | 'AI-Builder' | 'All';
  allowedPrograms?: string[]; // e.g. ['ai-pm'], ['ai-builder'], or ['ai-pm', 'ai-builder']
}

export type Stage =
  | 'New Lead'
  | 'Contacting'
  | 'Call Pending'
  | 'Call Later'
  | 'Did Not Pick The Call'
  | 'Did Not Receive Call'
  | 'Connected'
  | 'Interested'
  | 'Details Sent on WhatsApp'
  | 'Follow-Up 1'
  | 'Follow-Up 2'
  | 'Follow-Up 3'
  | 'Qualified'
  | 'Pitched'
  | 'Payment Discussion'
  | 'Payment Pending'
  | 'Mentor Session Scheduled'
  | 'Demo Session Scheduled'
  | 'Joined Session'
  | 'Not Interested'
  | 'Unqualified'
  | 'Nurture'
  | 'Lost'
  | 'Converted';

// Architecture Decoupling: 1. Core Lead Lifecycle Stage
export type LeadLifecycleStage =
  | 'New'
  | 'Contacting'
  | 'Connected'
  | 'Qualified'
  | 'Session Scheduled'
  | 'Session Completed'
  | 'Payment Pending'
  | 'Paid / Enrolled'
  | 'Nurture'
  | 'Closed Lost'
  | 'Unqualified';

// Architecture Decoupling: 2. Activity Outcome
export type ActivityOutcome =
  | 'Connected'
  | 'No answer'
  | 'Call later'
  | 'Interested'
  | 'WhatsApp sent'
  | 'Follow-up scheduled'
  | 'Invalid number'
  | 'Not interested';

// Architecture Decoupling: 3. Payment State
export type PaymentState =
  | 'No payment request'
  | 'Payment link sent'
  | 'Deposit pending'
  | 'Deposit received'
  | 'Balance pending'
  | 'Paid in full'
  | 'Payment cleared'
  | 'Refunded';

// Architecture Decoupling: 4. Next Task Record (Mandatory for active pipeline)
export interface NextTask {
  id: string;
  leadId: string;
  owner: string;
  taskType: 'Call' | 'WhatsApp' | 'Session' | 'Payment Follow-Up' | 'Review';
  dueDateTime: string;
  priority: 'Critical' | 'High' | 'Medium' | 'Low';
  completionStatus: 'Pending' | 'Completed' | 'Overdue';
  notes?: string;
}

// Activity Record (First-class history)
export interface ActivityRecord {
  id: string;
  leadId: string;
  leadName?: string;
  leadPhone?: string;
  activityType: 'Call' | 'WhatsApp' | 'Note' | 'Stage Change' | 'Task Created';
  outcome: ActivityOutcome | string;
  notes: string;
  durationSeconds?: number;
  performedBy: string;
  timestamp: string;
  nextTaskCreated?: NextTask;
}

// Payment Record
export interface PaymentRecord {
  id: string;
  leadId: string;
  leadName: string;
  programId: string;
  amount: number;
  paymentState: PaymentState;
  paymentMethod?: string;
  transactionRef?: string;
  timestamp: string;
}

// Pathway 1: Mentor 1-on-1 Session Meeting
export interface MentorMeeting {
  id: string;
  mentorName: string;
  mentorTitle?: string;
  scheduledAt: string; // ISO datetime string or formatted string
  scheduledDate?: string; // alias
  scheduledTime?: string; // alias
  durationMinutes: number; // e.g. 30 mins
  meetingLink?: string;
  agenda?: string;
  callDurationSeconds?: number;
  notes?: string;
  status: 'Scheduled' | 'Completed' | 'Rescheduled' | 'Cancelled';
  createdAt: string;
}

// Pathway 2: Live Demo Session / Masterclass Invitation
export interface DemoSession {
  id: string;
  sessionTitle: string;
  scheduledAt: string; // ISO datetime string or formatted string
  durationMinutes?: number;
  sessionLink?: string;
  hostName?: string;
  status: 'Invited' | 'Confirmed' | 'Attended' | 'No Show';
  notes?: string;
  createdAt: string;
}

// Pathway 3: Direct Course Sale / Checkout
export interface DirectSale {
  id: string;
  programId: string;
  programName: string;
  tuitionFee: number;
  discountApplied?: number;
  finalAmount: number;
  amount?: number; // alias for finalAmount
  paymentPlan: 'Full Payment' | 'Token Deposit (₹5,000)' | '3-Month No-Cost EMI' | '6-Month EMI';
  plan?: string; // alias for paymentPlan
  paymentLink: string;
  status: 'Payment Link Sent' | 'Deposit Received' | 'Paid in Full' | 'Abandoned';
  notes?: string;
  createdAt: string;
}

// 48-Hour Working Hours Cadence Tracking (Morning 7:00 AM – Evening 8:00 PM)
export interface OutreachCadence {
  callsAttempted: number; // target: 3 calls
  callAttempts?: number; // alias
  maxCalls: number; // default: 3
  whatsappAttempted: number; // target: 5 whatsapp touches
  whatsappTouches?: number; // alias
  maxWhatsapp: number; // default: 5
  cycleStart: string; // ISO date when lead was captured
  workingHoursStart: number; // 7 (7 AM)
  workingHoursEnd: number; // 20 (8 PM, 13 hours/day)
  isCompleted?: boolean;
}


export type PrimaryGoal =
  | 'Upskill in Current Role'
  | 'Upskill + Switch Company'
  | 'Promotion'
  | 'Salary Increment'
  | 'Switch Company'
  | 'Transition into AI Role'
  | 'Learn Automation'
  | 'Start a Business'
  | 'Career Restart'
  | 'Explore AI'
  | 'Other'
  | (string & {});

export type ProfessionalStatus =
  | 'Student'
  | 'Working Professional'
  | 'Founder'
  | 'Freelancer'
  | 'Other'
  | (string & {});

export type ProgramId = 'workshop-3day' | 'ai-pm' | 'ai-gtm' | 'ai-fellowship' | 'other' | (string & {});
export type CoreOfferingType = '3-Day AI Builder Workshop' | 'AI-Native PM (4 Certs in 3 Months)';

export interface Lead {
  id: string;
  fullName: string;
  phone: string;
  email: string;
  city: string;
  state: string;
  country: string;
  
  // Acquisition & Form Metadata (Qualifying Questions)
  source: string;
  metaCampaign: string;
  campaignName?: string;
  metaAdSet: string;
  metaAd: string;
  campaignId: string;
  metaLeadId?: string;
  formId?: string;
  formName?: string;
  formAnswers?: Record<string, any>;
  answers?: Record<string, any>;
  isQualified?: boolean | null;
  qualificationReason?: string;
  dateCaptured: string;
  dateOfFillingForm?: string;
  createdTime?: string;
  
  // Program
  programId: ProgramId;
  programName: string;
  
  // Professional Profile & Qualification Responses
  professionalStatus: ProfessionalStatus;
  currentRole: string;
  currentCompany: string;
  industry: string;
  yearsOfExperience: number;
  experience?: string;
  currentResponsibilities: string;
  currentSkillSet: string[];
  currentAiUsageLevel: 'Beginner' | 'Intermediate' | 'Advanced' | 'None' | (string & {});
  aiUsage?: string;
  
  // Career Goal & Qualification Questions
  primaryGoal: PrimaryGoal;
  goal?: string;
  desiredRole: string;
  expectedTimeline: string;
  mainChallenge: string;
  blocker?: string;
  whyNow: string;
  expectedOutcome: string;
  comments: string;
  investment: string;
  education: string;
  priority: string;
  qualificationStatus: string;
  objection: string;
  preferredBatch: string;
  preferredContactTime: string;
  paymentLink: string;
  aiRecommendation: string;
  
  // Sales & CRM (Decoupled 4-record Architecture)
  assignedSalesperson: string;
  assignedAt?: string;
  firstCallAt?: string;
  timeToFirstCallSeconds?: number;
  crmStage: Stage;
  leadStage?: LeadLifecycleStage;
  lastActivityOutcome?: ActivityOutcome;
  paymentState?: PaymentState;
  nextTask?: NextTask | null;
  activities?: ActivityRecord[];
  paymentRecords?: PaymentRecord[];

  // Lead Journey — AI-Native PM 10-Day Funnel
  journeyEnteredAt?: string;
  journeyContactAttempts?: number;
  journeyWhatsappCount?: number;
  journeyFollowupCount?: number;
  nextStep?: string;
  nextStepAt?: string;
  nextStepType?: 'Call' | 'WhatsApp' | 'Demo callback' | 'Live session' | 'Call with Maaz' | 'Close the file' | 'Payment';
  exitReason?: string;
  exitNote?: string;
  exitedAt?: string;
  bantNeed?: string;
  bantBudget?: string;
  bantAuthority?: string;
  bantTimeline?: string;
  bantResult?: 'Fit' | 'Not fit' | 'Builder handover';
  pitchedAt?: string;
  connectedAt?: string;
  discountOffered?: boolean;
  discountOfferedAt?: string;
  discountDeadline?: string;
  nurtureRevisitAt?: string;
  closeFileReply?: '1' | '2' | '3' | 'none';
  leadTemperature: 'Hot' | 'Warm' | 'Cold';
  lastContacted: string;
  nextFollowUp: string;
  numberOfCalls: number;
  numberOfFollowUps: number;
  paymentStatus: 'Unpaid' | 'Partial' | 'Paid';
  amountPaid: number;
  enrollmentStatus: 'Not Enrolled' | 'Reserved' | 'Enrolled';

  // 3 Core Sales Conversion Pathways & 48h Cadence
  mentorMeeting?: MentorMeeting;
  demoSession?: DemoSession;
  directSale?: DirectSale;
  outreachCadence?: OutreachCadence;
  
  // AI Intelligence Scores & Analysis
  fitScore: number;
  intentScore: number;
  leadScore: number;
  leadHealthScore: number;
  aiSummary: string;
  nextBestAction: string;
  conversionProbability: number;
  temperature: string;
  fitScoreBreakdown: { factor: string; score: number; reason: string }[];
  intentScoreBreakdown: { factor: string; score: number; reason: string }[];
  
  // AI Intelligence Content
  likelyDesiredOutcome: string;
  evidenceLeadProvided: string[];
  evidenceAiInterpretation: string[];
  recommendedPositioning: string;
  recommendedOpening: string;
  discoveryQuestions: string[];
  existingSkills: string[];
  aiSkillsToDevelop: string[];
  whyProgramFits: string;
  objections: {
    objection: string;
    whyExists: string;
    recommendedResponse: string;
    questionToAsk: string;
  }[];
  recommendedNextAction: string;
  
  // Call Notes & History
  callNotesHistory: {
    id: string;
    date: string;
    salesperson: string;
    rawNotes: string;
    aiAnalysis?: {
      trueDesiredOutcome: string;
      primaryMotivation: string;
      primaryObjection: string;
      secondaryObjection: string;
      decisionFactors: string[];
      decisionMaker: string;
      purchaseIntent: number;
      recommendedFollowUp: string;
      recommendedStrategy: string;
    };
  }[];
  customFields?: Record<string, any>;
  temperatureLocked?: boolean;
  submissionsCount?: number;
  timeline?: TimelineEvent[];
}

export interface Task {
  id: string;
  leadId: string;
  leadName: string;
  type: 'Call' | 'Follow-Up' | 'WhatsApp' | 'Email' | 'Meeting' | 'Payment Follow-Up';
  dueDate: string;
  priority: 'Critical' | 'High' | 'Medium' | 'Low';
  status: 'Pending' | 'Completed' | 'Overdue';
  description: string;
  assignedTo: string;
}

export interface Program {
  id: ProgramId;
  name: string;
  duration: string;
  price: number;
  structure: { month: string; title: string; topics: string[] }[];
  eligibility: string;
  placementSupport: string;
  outcomes: string[];
  projects: string[];
  batchTiming: string;
  faqs: { question: string; answer: string }[];
}

export interface IntegrationItem {
  id: string;
  name: string;
  category: string;
  description: string;
  connected: boolean;
  status: 'Active' | 'Placeholder' | 'Config Required';
  icon: string;
}


export interface LeadActivity {
  id: string;
  lead_id: string;
  activity_type: string;
  description: string;
  created_by?: string;
  metadata: any;
  created_at: string;
}

export interface LeadStageHistory {
  id: string;
  lead_id: string;
  previous_stage: string;
  new_stage: string;
  reason?: string;
  changed_by?: string;
  created_at: string;
}

export interface LegacyImportBatch {
  id: string;
  filename: string;
  source: string;
  uploaded_by?: string;
  total_rows: number;
  imported_rows: number;
  updated_rows: number;
  duplicates: number;
  failed_rows: number;
  skipped_rows: number;
  errors: any[];
  created_at: string;
}

export interface CallActivity {
  id: string;
  leadId: string;
  leadName: string;
  leadPhone: string;
  programName?: string;
  timestamp: string;
  outcome: string;
  notes?: string;
  nextAction?: string;
  nextActionDue?: string;
  durationSeconds?: number;
  salesperson?: string;
  salespersonId?: string;
  provider?: string;
  providerCallId?: string;
  recordingUrl?: string;
}

export interface TimelineEvent {
  id: string;
  leadId: string;
  eventType: 'created' | 'synced_from_sheet' | 'assigned' | 'reassigned' | 'call_logged' | 'stage_changed' | 'note_added' | 'task_created' | 'whatsapp_sent' | string;
  title?: string;
  description?: string;
  performedBy?: string;
  performedByName: string;
  details?: Record<string, any>;
  metadata?: Record<string, any>;
  createdAt: string;
}

export interface SyncLog {
  id: string;
  source: string;
  leadsCount: number;
  successCount: number;
  errorCount: number;
  status?: 'success' | 'error' | string;
  rowsProcessed?: number;
  errorMessage?: string;
  errors?: any[];
  createdAt: string;
}

// ==========================================
// STEP 2C: UNIVERSAL INGESTION & FLEXIBLE FIELDS
// ==========================================

export type CustomFieldType =
  | 'text'
  | 'number'
  | 'single select'
  | 'multi select'
  | 'date'
  | 'yes/no'
  | 'phone'
  | 'url';

export type ProgramScope = 'All' | 'AI Builder' | 'AI-PM';

export interface CustomField {
  id: string;
  key: string;
  label: string;
  type: CustomFieldType;
  options?: string[];
  programScope: ProgramScope;
  active: boolean;
  createdAt: string;
}

export interface ContactFieldValue {
  id: string;
  contactId: string;
  fieldId: string;
  fieldKey: string;
  value: any;
  source: string;
  updatedAt: string;
  updatedBy: string;
}

export type SubmissionSource =
  | 'Meta form'
  | 'CSV import'
  | 'Google Sheet'
  | 'Paste'
  | 'Website'
  | 'Zoom registration'
  | 'Manual'
  | 'Call';

export interface Submission {
  id: string;
  contactId: string;
  source: SubmissionSource;
  sourceName: string;
  submittedAt: string;
  rawPayload: Record<string, any>;
  importBatchId?: string;
}

export interface QuestionAnswer {
  id: string;
  contactId: string;
  submissionId: string;
  questionKey: string;
  questionLabel: string;
  answerValue: any;
  answerLabel: string;
}

export interface ColumnMappingConfig {
  targetType: 'core' | 'custom' | 'answer' | 'ignore';
  targetKey: string;
  customFieldId?: string;
  alwaysOverwrite?: boolean;
}

export interface MappingTemplate {
  id: string;
  name: string;
  sourceType: string;
  mappings: Record<string, ColumnMappingConfig>;
  updatedAt: string;
}

export interface ImportBatchConflict {
  id: string;
  contactId: string;
  contactName: string;
  fieldKey: string;
  fieldLabel: string;
  existingValue: any;
  newValue: any;
  resolved?: boolean;
  usedNewValue?: boolean;
}

export interface ImportBatch {
  id: string;
  importedBy: string;
  importedAt: string;
  source: string;
  filename: string;
  counts: {
    total: number;
    new: number;
    updated: number;
    duplicate: number;
    invalid: number;
    skipped: number;
  };
  conflicts: ImportBatchConflict[];
  errors: { row: number; reason: string; raw: any }[];
  status: 'completed' | 'reverted';
  undoAvailableUntil: string; // 24 hours from importedAt
  revertPayload?: {
    createdLeadIds: string[];
    previousLeadSnapshots: Record<string, Partial<Lead>>;
  };
}

export interface QuestionBankItem {
  id: string;
  programScope: 'AI Builder' | 'AI-PM' | 'All';
  questionText: string;
  questionKey: string;
  customFieldKey?: string;
  fieldId?: string;
  type: CustomFieldType;
  options?: string[];
  order: number;
  requiredBeforePaymentLink: boolean;
  requiredBeforePayment?: boolean;
}

export interface ScoringRuleCondition {
  fieldKey: string;
  operator: 'equals' | 'gte' | 'lte' | 'contains' | 'in';
  value: any;
}

export interface ScoringRule {
  id: string;
  name: string;
  programScope?: 'All' | 'AI Builder' | 'AI-PM';
  conditions: ScoringRuleCondition[];
  resultingTemperature: 'Hot' | 'Warm' | 'Cold';
  active: boolean;
}



