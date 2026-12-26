// @ts-nocheck
// src/lib/supabase.ts
import { createClient } from '@supabase/supabase-js';
import type { Lead, Program, Stage, Task } from '../types';
import { fromDbTimestamp, toDbTimestamp } from '../utils/followUp';

// Read Supabase Credentials from Environment or Local Storage with explicit live production fallbacks
const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL ||
  localStorage.getItem('VITE_SUPABASE_URL') ||
  'https://rremewvutfmfkawuuckl.supabase.co';

const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  localStorage.getItem('VITE_SUPABASE_ANON_KEY') ||
  'sb_publishable_DuGbn8VxUaGxKoQf32SEAA_W32ov9Lg';

export const isSupabaseConfigured = true;

let currentSupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

export const supabase: any = new Proxy({}, {
  get: (_, prop) => (currentSupabaseClient as any)[prop]
});

// Database Health Check: test real-time connectivity to PostgreSQL
export async function checkDatabaseConnection(): Promise<{ connected: boolean; latencyMs?: number; error?: string }> {
  const start = Date.now();
  try {
    const { error } = await currentSupabaseClient.from('leads').select('id').limit(1);
    if (error) {
      // 42P01 means table does not exist yet in Postgres, but the host connected!
      if (error.code === '42P01') {
        return {
          connected: true,
          latencyMs: Date.now() - start,
          error: 'Connected to Supabase, but "leads" table is missing. Run schema.sql in Supabase SQL editor.'
        };
      }
      return { connected: false, error: error.message };
    }
    return { connected: true, latencyMs: Date.now() - start };
  } catch (err: any) {
    return { connected: false, error: err?.message || 'Host unreachable' };
  }
}

// Update Database Credentials at runtime (persisted to localStorage)
export async function updateDatabaseCredentials(newUrl: string, newKey: string): Promise<{ success: boolean; message: string; latencyMs?: number }> {
  const cleanUrl = newUrl.trim();
  const cleanKey = newKey.trim();
  if (!cleanUrl || !cleanKey) {
    return { success: false, message: 'Both Supabase URL and Anon Key are required.' };
  }
  try {
    localStorage.setItem('VITE_SUPABASE_URL', cleanUrl);
    localStorage.setItem('VITE_SUPABASE_ANON_KEY', cleanKey);
    currentSupabaseClient = createClient(cleanUrl, cleanKey);
    const health = await checkDatabaseConnection();
    if (health.connected) {
      return { success: true, message: 'Successfully connected to database!', latencyMs: health.latencyMs };
    } else {
      return { success: false, message: health.error || 'Could not connect to database.' };
    }
  } catch (err: any) {
    return { success: false, message: err?.message || 'Connection failed.' };
  }
}

// Get Active Database Config
export function getDatabaseCredentials() {
  const customUrl = localStorage.getItem('VITE_SUPABASE_URL');
  const customKey = localStorage.getItem('VITE_SUPABASE_ANON_KEY');
  return {
    url: customUrl || import.meta.env.VITE_SUPABASE_URL || SUPABASE_URL,
    key: customKey || import.meta.env.VITE_SUPABASE_ANON_KEY || SUPABASE_ANON_KEY,
    isCustom: Boolean(customUrl)
  };
}

// Helper to check user auth
export async function getUser() {
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error) throw error;
  return user;
}

// -------------------------------------------------------------
// SUPABASE REAL-TIME DATABASE SYNC FUNCTIONS
// -------------------------------------------------------------

// Helper to map Lead object to database row
export function mapLeadToDb(lead: Partial<Lead>): any {
  return {
    id: lead.id,
    full_name: lead.fullName || 'Unknown',
    phone: String(lead.phone || ''),
    email: lead.email || '',
    city: lead.city || '',
    state: lead.state || '',
    country: lead.country || 'India',
    source: lead.source || 'Meta Lead Ads',
    meta_campaign: lead.metaCampaign || '',
    meta_ad_set: lead.metaAdSet || '',
    meta_ad: lead.metaAd || '',
    campaign_id: lead.campaignId || '',
    date_captured: lead.dateCaptured || lead.dateOfFillingForm || new Date().toISOString(),
    program_id: lead.programId || 'ai-pm',
    program_name: lead.programName || 'AI-Native Project Management',
    professional_status: lead.professionalStatus || 'Working Professional',
    current_role: lead.currentRole || '',
    current_company: lead.currentCompany || '',
    industry: lead.industry || '',
    years_of_experience: Number(lead.yearsOfExperience || (lead.experience ? parseInt(lead.experience) : 0) || 0),
    current_responsibilities: lead.currentResponsibilities || '',
    current_skill_set: Array.isArray(lead.currentSkillSet) ? lead.currentSkillSet : [],
    current_ai_usage_level: lead.aiUsage || lead.currentAiUsageLevel || 'Beginner',
    primary_goal: lead.goal || lead.primaryGoal || '',
    desired_role: lead.desiredRole || '',
    expected_timeline: lead.expectedTimeline || '',
    main_challenge: lead.blocker || lead.mainChallenge || '',
    why_now: lead.whyNow || '',
    expected_outcome: lead.expectedOutcome || '',
    comments: lead.comments || '',
    investment: lead.investment || '',
    education: lead.education || '',
    priority: lead.priority || 'P2',
    qualification_status: lead.qualificationStatus || 'Unqualified',
    objection: lead.objection || '',
    preferred_batch: lead.preferredBatch || '',
    preferred_contact_time: lead.preferredContactTime || '',
    payment_link: lead.paymentLink || '',
    ai_recommendation: lead.aiRecommendation || '',
    assigned_salesperson: lead.assignedSalesperson || 'Yameen',
    crm_stage: lead.crmStage || 'New Lead',
    lead_temperature: lead.leadTemperature || 'Cold',
    last_contacted: lead.lastContacted || 'Not Contacted',
    next_follow_up: lead.nextFollowUp || '',
    number_of_calls: Number(lead.numberOfCalls || 0),
    number_of_follow_ups: Number(lead.numberOfFollowUps || 0),
    payment_status: lead.paymentStatus || 'Unpaid',
    amount_paid: Number(lead.amountPaid || 0),
    enrollment_status: lead.enrollmentStatus || 'Not Enrolled',
    fit_score: Number(lead.fitScore || 75),
    intent_score: Number(lead.intentScore || 75),
    lead_score: Number(lead.leadScore || 50),
    lead_health_score: Number(lead.leadHealthScore || 50),
    ai_summary: lead.aiSummary || '',
    next_best_action: lead.nextBestAction || '',
    conversion_probability: Number(lead.conversionProbability || 50),
    temperature: lead.temperature || 'Cold',
    fit_score_breakdown: Array.isArray(lead.fitScoreBreakdown) ? lead.fitScoreBreakdown : [],
    intent_score_breakdown: Array.isArray(lead.intentScoreBreakdown) ? lead.intentScoreBreakdown : [],
    likely_desired_outcome: lead.likelyDesiredOutcome || '',
    recommended_positioning: lead.recommendedPositioning || '',
    recommended_opening: lead.recommendedOpening || '',
    discovery_questions: Array.isArray(lead.discoveryQuestions) ? lead.discoveryQuestions : [],
    call_notes_history: Array.isArray(lead.callNotesHistory) ? lead.callNotesHistory : [],
    first_call_at: lead.firstCallAt || null,
    time_to_first_call_seconds: typeof lead.timeToFirstCallSeconds === 'number' ? lead.timeToFirstCallSeconds : null,
    journey_entered_at: lead.journeyEnteredAt || null,
    journey_contact_attempts: Number(lead.journeyContactAttempts ?? 0),
    journey_whatsapp_count: Number(lead.journeyWhatsappCount ?? 0),
    journey_followup_count: Number(lead.journeyFollowupCount ?? 0),
    next_step: lead.nextStep || null,
    next_step_at: toDbTimestamp(lead.nextStepAt),
    next_step_type: lead.nextStepType || null,
    exit_reason: lead.exitReason || null,
    exit_note: lead.exitNote || null,
    exited_at: lead.exitedAt || null,
    bant_need: lead.bantNeed || null,
    bant_budget: lead.bantBudget || null,
    bant_authority: lead.bantAuthority || null,
    bant_timeline: lead.bantTimeline || null,
    bant_result: lead.bantResult || null,
    pitched_at: lead.pitchedAt || null,
    connected_at: lead.connectedAt || null,
    discount_offered: Boolean(lead.discountOffered),
    discount_offered_at: lead.discountOfferedAt || null,
    discount_deadline: lead.discountDeadline || null,
    nurture_revisit_at: lead.nurtureRevisitAt || null,
    close_file_reply: lead.closeFileReply || null,
    updated_at: new Date().toISOString()
  };
}

// Helper to map database row to Lead object
export function mapDbToLead(d: any): Lead {
  return {
    id: d.id,
    fullName: d.full_name,
    phone: d.phone,
    email: d.email,
    city: d.city || '',
    state: d.state || '',
    country: d.country || 'India',
    source: d.source || 'Meta Lead Ads',
    metaCampaign: d.meta_campaign || '',
    metaAdSet: d.meta_ad_set || '',
    metaAd: d.meta_ad || '',
    campaignId: d.campaign_id || '',
    metaLeadId: d.meta_lead_id || undefined,
    formId: d.form_id || undefined,
    formName: d.form_name || '',
    formAnswers: d.form_answers || d.answers || {},
    answers: d.answers || d.form_answers || {},
    isQualified: typeof d.is_qualified === 'boolean' ? d.is_qualified : null,
    qualificationReason: d.qualification_reason || '',
    dateCaptured: d.date_captured || d.created_at,
    dateOfFillingForm: d.date_captured ? String(d.date_captured).split('T')[0] : '',
    createdTime: d.date_captured ? String(d.date_captured).replace('T', ' ').substring(0, 16) : (d.created_at ? String(d.created_at).replace('T', ' ').substring(0, 16) : ''),
    programId: d.program_id || 'ai-pm',
    programName: d.program_name || 'AI-Native Project Management',
    professionalStatus: d.professional_status || 'Working Professional',
    currentRole: d.current_role || '',
    currentCompany: d.current_company || '',
    industry: d.industry || '',
    yearsOfExperience: Number(d.years_of_experience || 0),
    experience: d.years_of_experience ? `${d.years_of_experience} years` : '',
    currentResponsibilities: d.current_responsibilities || '',
    currentSkillSet: Array.isArray(d.current_skill_set) ? d.current_skill_set : [],
    currentAiUsageLevel: d.current_ai_usage_level || 'Beginner',
    aiUsage: d.current_ai_usage_level || '',
    primaryGoal: d.primary_goal || '',
    goal: d.primary_goal || '',
    desiredRole: d.desired_role || '',
    expectedTimeline: d.expected_timeline || '',
    mainChallenge: d.main_challenge || '',
    blocker: d.main_challenge || '',
    whyNow: d.why_now || '',
    expectedOutcome: d.expected_outcome || '',
    comments: d.comments || '',
    investment: d.investment || '',
    education: d.education || '',
    priority: d.priority || 'P2',
    qualificationStatus: d.qualification_status || 'Unqualified',
    objection: d.objection || '',
    preferredBatch: d.preferred_batch || '',
    preferredContactTime: d.preferred_contact_time || '',
    paymentLink: d.payment_link || '',
    aiRecommendation: d.ai_recommendation || '',
    assignedSalesperson: d.assigned_salesperson || 'Yameen',
    assignedAt: d.assigned_at || undefined,
    firstCallAt: d.first_call_at || undefined,
    timeToFirstCallSeconds: d.time_to_first_call_seconds ? Number(d.time_to_first_call_seconds) : undefined,
    crmStage: (d.crm_stage || 'New Lead') as Stage,
    leadTemperature: d.lead_temperature || 'Cold',
    lastContacted: d.last_contacted || 'Not Contacted',
    nextFollowUp: d.next_follow_up || '',
    numberOfCalls: Number(d.number_of_calls || 0),
    numberOfFollowUps: Number(d.number_of_follow_ups || 0),
    paymentStatus: d.payment_status || 'Unpaid',
    amountPaid: Number(d.amount_paid || 0),
    enrollmentStatus: d.enrollment_status || 'Not Enrolled',
    fitScore: Number(d.fit_score || 75),
    intentScore: Number(d.intent_score || 75),
    leadScore: Number(d.lead_score || 50),
    leadHealthScore: Number(d.lead_health_score || 50),
    aiSummary: d.ai_summary || '',
    nextBestAction: d.next_best_action || '',
    conversionProbability: Number(d.conversion_probability || 50),
    temperature: d.temperature || 'Cold',
    fitScoreBreakdown: Array.isArray(d.fit_score_breakdown) ? d.fit_score_breakdown : [],
    intentScoreBreakdown: Array.isArray(d.intent_score_breakdown) ? d.intent_score_breakdown : [],
    likelyDesiredOutcome: d.likely_desired_outcome || '',
    evidenceLeadProvided: [],
    evidenceAiInterpretation: [],
    recommendedPositioning: d.recommended_positioning || '',
    recommendedOpening: d.recommended_opening || '',
    discoveryQuestions: Array.isArray(d.discovery_questions) ? d.discovery_questions : [],
    existingSkills: [],
    aiSkillsToDevelop: [],
    whyProgramFits: '',
    objections: [],
    recommendedNextAction: d.next_best_action || '',
    callNotesHistory: Array.isArray(d.call_notes_history) ? d.call_notes_history : [],
    journeyEnteredAt: d.journey_entered_at || undefined,
    journeyContactAttempts: typeof d.journey_contact_attempts === 'number' ? d.journey_contact_attempts : undefined,
    journeyWhatsappCount: typeof d.journey_whatsapp_count === 'number' ? d.journey_whatsapp_count : undefined,
    journeyFollowupCount: typeof d.journey_followup_count === 'number' ? d.journey_followup_count : undefined,
    nextStep: d.next_step || undefined,
    nextStepAt: fromDbTimestamp(d.next_step_at),
    nextStepType: d.next_step_type || undefined,
    exitReason: d.exit_reason || undefined,
    exitNote: d.exit_note || undefined,
    exitedAt: d.exited_at || undefined,
    bantNeed: d.bant_need || undefined,
    bantBudget: d.bant_budget || undefined,
    bantAuthority: d.bant_authority || undefined,
    bantTimeline: d.bant_timeline || undefined,
    bantResult: d.bant_result || undefined,
    pitchedAt: d.pitched_at || undefined,
    connectedAt: d.connected_at || undefined,
    discountOffered: Boolean(d.discount_offered),
    discountOfferedAt: d.discount_offered_at || undefined,
    discountDeadline: d.discount_deadline || undefined,
    nurtureRevisitAt: d.nurture_revisit_at || undefined,
    closeFileReply: d.close_file_reply || undefined
  };
}

// 1. Fetch All Leads from Supabase PostgreSQL (paginated past PostgREST 1,000-row cap)
export async function fetchLeadsFromSupabase(): Promise<Lead[] | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const PAGE_SIZE = 1000;
    const allRows: any[] = [];
    let from = 0;

    while (true) {
      const { data, error } = await supabase
        .from('leads')
        .select('*')
        .order('created_at', { ascending: false })
        .range(from, from + PAGE_SIZE - 1);

      if (error) {
        console.warn('Supabase fetch error:', error);
        return from === 0 ? null : allRows.map(mapDbToLead);
      }

      if (!data || data.length === 0) break;
      allRows.push(...data);
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }

    return allRows.map(mapDbToLead);
  } catch (err) {
    console.error('Supabase Exception:', err);
    return null;
  }
}

const JOURNEY_MIGRATION_COLUMNS = [
  'first_call_at', 'time_to_first_call_seconds', 'journey_entered_at',
  'journey_contact_attempts', 'journey_whatsapp_count', 'journey_followup_count',
  'next_step', 'next_step_at', 'next_step_type', 'exit_reason', 'exit_note',
  'exited_at', 'bant_need', 'bant_budget', 'bant_authority', 'bant_timeline',
  'bant_result', 'pitched_at', 'connected_at', 'discount_offered',
  'discount_offered_at', 'discount_deadline', 'nurture_revisit_at', 'close_file_reply'
];

function stripJourneyColumns(row: Record<string, any>) {
  const copy = { ...row };
  for (const col of JOURNEY_MIGRATION_COLUMNS) {
    delete copy[col];
  }
  return copy;
}

// 2. Insert or Upsert Single Lead into Supabase PostgreSQL
export async function insertLeadToSupabase(lead: Lead): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  try {
    const dbPayload = mapLeadToDb(lead);
    const { error } = await supabase.from('leads').upsert([dbPayload]);
    if (error) {
      if (error.code === 'PGRST204') {
        const { error: retryErr } = await supabase.from('leads').upsert([stripJourneyColumns(dbPayload)]);
        if (!retryErr) return true;
      }
      console.warn('Supabase Lead Insert Error:', error);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Supabase Exception on Insert:', err);
    return false;
  }
}

// 2b. Bulk Insert or Upsert Leads into Supabase in Batches
export async function insertBulkLeadsToSupabase(leads: Lead[]): Promise<boolean> {
  if (!isSupabaseConfigured || !leads || leads.length === 0) return true;
  try {
    const BATCH_SIZE = 50;
    const mapped = leads.map(mapLeadToDb);
    for (let i = 0; i < mapped.length; i += BATCH_SIZE) {
      const chunk = mapped.slice(i, i + BATCH_SIZE);
      const { error } = await supabase.from('leads').upsert(chunk);
      if (error) {
        if (error.code === 'PGRST204') {
          const { error: retryErr } = await supabase
            .from('leads')
            .upsert(chunk.map(stripJourneyColumns));
          if (!retryErr) continue;
        }
        console.warn('Supabase Bulk Insert Chunk Error:', error);
        return false;
      }
    }
    return true;
  } catch (err) {
    console.error('Supabase Exception on Bulk Insert:', err);
    return false;
  }
}

// 2c. Update Existing Lead via HTTP PATCH (never triggers INSERT RLS policy for Sales Reps)
export async function updateLeadInSupabase(lead: Lead): Promise<boolean> {
  if (!isSupabaseConfigured || !lead?.id) return false;
  try {
    const { id, ...fields } = mapLeadToDb(lead);
    const { error } = await supabase.from('leads').update(fields).eq('id', id);
    if (error) {
      if (error.code === 'PGRST204') {
        const { error: retryErr } = await supabase
          .from('leads')
          .update(stripJourneyColumns(fields))
          .eq('id', id);
        if (!retryErr) return true;
      }
      console.warn('Supabase Lead Update Error:', error);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Supabase Exception on Update:', err);
    return false;
  }
}

// 2c-ii. Save what a salesperson wrote, and confirm a row really took it.
// An update that matches no row (expired sign-in, row rules) returns no error.
export async function saveLeadNotesToSupabase(
  id: string,
  fields: { comments: string } | { call_notes_history: unknown[] }
): Promise<boolean> {
  if (!isSupabaseConfigured) return true;
  try {
    const { data, error } = await supabase
      .from('leads')
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id');
    if (error) console.warn('Supabase Notes Save Error:', error);
    return !error && Boolean(data?.length);
  } catch (err) {
    console.error('Supabase Exception on Notes Save:', err);
    return false;
  }
}

// 2d. Bulk Update Existing Leads in Batches (without triggering INSERT RLS)
export async function updateBulkLeadsInSupabase(leads: Lead[]): Promise<boolean> {
  if (!isSupabaseConfigured || !leads || leads.length === 0) return true;
  try {
    const CONCURRENCY = 10;
    let allOk = true;
    for (let i = 0; i < leads.length; i += CONCURRENCY) {
      const slice = leads.slice(i, i + CONCURRENCY);
      const results = await Promise.all(slice.map((lead) => updateLeadInSupabase(lead)));
      if (results.some((ok) => !ok)) allOk = false;
    }
    return allOk;
  } catch (err) {
    console.error('Supabase Exception on Bulk Update:', err);
    return false;
  }
}

// 3. Update Lead CRM Stage in Supabase
export async function updateLeadStageInSupabase(id: string, stage: Stage): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  try {
    const { error } = await supabase
      .from('leads')
      .update({ crm_stage: stage, updated_at: new Date().toISOString() })
      .eq('id', id);

    if (error) {
      console.warn('Supabase Update Stage Error:', error);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Supabase Exception on Update Stage:', err);
    return false;
  }
}

export interface DeleteLeadsResult {
  success: boolean;
  deletedIds: string[];
  error?: string;
}

// 3b. Delete Lead from Supabase
export async function deleteLeadFromSupabase(id: string): Promise<boolean> {
  const result = await deleteLeadsWithResultFromSupabase([id]);
  return result.success;
}

// 3c. Bulk Delete Leads from Supabase in safe URL-sized batches with RLS verification
export async function deleteLeadsWithResultFromSupabase(ids: string[]): Promise<DeleteLeadsResult> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (!isSupabaseConfigured || uniqueIds.length === 0) {
    return { success: false, deletedIds: [], error: 'No lead IDs provided.' };
  }

  const deletedIds: string[] = [];
  const BATCH_SIZE = 50;

  try {
    for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
      const chunk = uniqueIds.slice(i, i + BATCH_SIZE);
      const { data, error } = await supabase
        .from('leads')
        .delete()
        .in('id', chunk)
        .select('id');

      if (error) {
        console.warn('Supabase Bulk Delete Error:', error);
        return { success: false, deletedIds, error: error.message };
      }

      const chunkDeleted = (data || []).map((row: any) => row.id);
      deletedIds.push(...chunkDeleted);

      // PostgREST returns 0 deleted rows without error when RLS blocks DELETE
      if (chunkDeleted.length < chunk.length) {
        const { data: remaining, error: checkErr } = await supabase
          .from('leads')
          .select('id')
          .in('id', chunk);

        if (checkErr) {
          return { success: false, deletedIds, error: checkErr.message };
        }
        if (remaining && remaining.length > 0) {
          return {
            success: false,
            deletedIds,
            error: 'Delete was blocked by database permissions (Admin role required).'
          };
        }
      }
    }

    return { success: true, deletedIds };
  } catch (err: any) {
    console.error('Supabase Exception on Bulk Delete:', err);
    return {
      success: false,
      deletedIds,
      error: err?.message || 'Unexpected error while deleting leads.'
    };
  }
}

export async function deleteBulkLeadsFromSupabase(ids: string[]): Promise<boolean> {
  const result = await deleteLeadsWithResultFromSupabase(ids);
  return result.success;
}

// 4. Fetch Programs Catalog from Supabase
export async function fetchProgramsFromSupabase(): Promise<Program[] | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase.from('programs').select('*');
    if (error || !data) return null;

    return data.map((p: any) => ({
      id: p.id,
      name: p.name,
      duration: p.duration,
      price: Number(p.price),
      structure: Array.isArray(p.structure) ? p.structure : [],
      eligibility: p.eligibility || '',
      placementSupport: p.placement_support || '',
      outcomes: Array.isArray(p.outcomes) ? p.outcomes : [],
      projects: Array.isArray(p.projects) ? p.projects : [],
      batchTiming: p.batch_timing || '',
      faqs: Array.isArray(p.faqs) ? p.faqs : []
    }));
  } catch (err) {
    console.error('Supabase Fetch Programs Error:', err);
    return null;
  }
}

// 5. Upsert Program in Supabase
export async function upsertProgramInSupabase(program: Program): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('programs').upsert({
      id: program.id,
      name: program.name,
      duration: program.duration,
      price: program.price,
      structure: program.structure,
      eligibility: program.eligibility,
      placement_support: program.placementSupport,
      outcomes: program.outcomes,
      projects: program.projects,
      batch_timing: program.batchTiming,
      faqs: program.faqs
    });

    if (error) {
      console.warn('Supabase Upsert Program Error:', error);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Supabase Exception on Upsert Program:', err);
    return false;
  }
}

// 6. Fetch Tasks from Supabase
export async function fetchTasksFromSupabase(): Promise<Task[] | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase.from('tasks').select('*').order('created_at', { ascending: false });
    if (error || !data) return null;

    return data.map((t: any) => ({
      id: t.id,
      leadId: t.lead_id || '',
      leadName: t.lead_name || 'Lead Task',
      title: t.description || `${t.type || 'Call'} task for ${t.lead_name || 'lead'}`,
      type: t.type || 'call',
      dueDate: t.due_date || 'Today',
      priority: t.priority || 'Medium',
      status: t.status || 'Pending',
      description: t.description || '',
      assignedTo: t.assigned_to || 'Yameen'
    }));
  } catch (err) {
    console.error('Supabase Fetch Tasks Error:', err);
    return null;
  }
}

// 7. Upsert Task in Supabase
export async function upsertTaskInSupabase(task: Task): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  try {
    const payload = {
      id: task.id,
      lead_id: task.leadId || null,
      lead_name: task.leadName || '',
      type: (task.type || 'call').toLowerCase(),
      due_date: task.dueDate && task.dueDate.includes('-') ? task.dueDate.substring(0, 10) : new Date().toISOString().substring(0, 10),
      priority: task.priority || 'Medium',
      status: task.status || 'Pending',
      description: task.description || task.title || '',
      assigned_to: task.assignedTo || 'Yameen'
    };

    let { error } = await supabase.from('tasks').upsert(payload);
    if (error && error.code === '23503') {
      const retry = await supabase.from('tasks').upsert({ ...payload, lead_id: null });
      error = retry.error;
    }

    if (error) {
      console.warn('Supabase Upsert Task Error:', error);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Supabase Exception on Upsert Task:', err);
    return false;
  }
}

// 8. Delete Task from Supabase
export async function deleteTaskFromSupabase(id: string): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('tasks').delete().eq('id', id);
    if (error) {
      console.warn('Supabase Delete Task Error:', error);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Supabase Exception on Delete Task:', err);
    return false;
  }
}

// 9. Insert Lead Timeline Event
export async function insertTimelineEventToDb(event: {
  id?: string;
  leadId: string;
  eventType: string;
  performedBy?: string;
  performedByName: string;
  details?: Record<string, any>;
}): Promise<boolean> {
  if (!isSupabaseConfigured || !event?.leadId) return false;
  try {
    const payload = {
      id: event.id || `evt-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      lead_id: event.leadId,
      event_type: event.eventType,
      performed_by: event.performedBy || 'System',
      performed_by_name: event.performedByName,
      details: event.details || {},
      created_at: new Date().toISOString()
    };
    const { error } = await supabase.from('lead_timeline').insert(payload);
    if (error) {
      const fallbackDesc =
        event.details?.description ||
        event.details?.title ||
        `${payload.performed_by_name}: ${event.eventType}`;
      await supabase.from('lead_activities').insert({
        id: payload.id,
        lead_id: payload.lead_id,
        activity_type: payload.event_type,
        description: fallbackDesc,
        metadata: { ...payload.details, performedByName: payload.performed_by_name }
      });
    }
    return true;
  } catch {
    return false;
  }
}

// 10. Fetch Timeline Events for a Lead
export async function fetchTimelineForLead(leadId: string) {
  if (!isSupabaseConfigured || !leadId) return [];
  const normalizeRows = (rows: any[]) =>
    rows.map((r: any) => {
      const evType = String(r.event_type || r.activity_type || r.eventType || 'note_added');
      const details = r.details || r.metadata || {};
      return {
        id: r.id,
        leadId: r.lead_id || r.leadId || leadId,
        eventType: evType,
        title: details?.title || r.title || evType.replace(/_/g, ' '),
        description: details?.description || r.description || '',
        performedBy: r.performed_by || r.performedBy || 'System',
        performedByName: r.performed_by_name || r.performedByName || details?.performedByName || 'System',
        details,
        createdAt: r.created_at || r.createdAt || new Date().toISOString()
      };
    });

  try {
    const { data, error } = await supabase
      .from('lead_timeline')
      .select('*')
      .eq('lead_id', leadId)
      .order('created_at', { ascending: false });
    if (!error && data) return normalizeRows(data);

    // Fallback to lead_activities if lead_timeline is not yet populated
    const fallback = await supabase
      .from('lead_activities')
      .select('*')
      .eq('lead_id', leadId)
      .order('created_at', { ascending: false });
    return normalizeRows(fallback.data || []);
  } catch {
    return [];
  }
}

// 11. Record Call Log in Calls Table
export async function insertCallRecordToDb(call: {
  id: string;
  leadId: string;
  salespersonName: string;
  salespersonId?: string;
  outcome: string;
  notes?: string;
  nextAction?: string;
  nextActionDue?: string;
  provider?: string;
  providerCallId?: string;
  durationSeconds?: number;
  recordingUrl?: string;
  calledAt?: string;
}): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  try {
    const payload = {
      id: call.id,
      lead_id: call.leadId,
      salesperson_name: call.salespersonName,
      salesperson_id: call.salespersonId || null,
      outcome: call.outcome,
      notes: call.notes || '',
      next_action: call.nextAction || null,
      next_action_due: call.nextActionDue || null,
      provider: call.provider || null,
      provider_call_id: call.providerCallId || null,
      duration_seconds: call.durationSeconds || null,
      recording_url: call.recordingUrl || null,
      created_at: call.calledAt || new Date().toISOString()
    };
    const { error } = await supabase.from('calls').insert(payload);
    if (error) console.warn('Supabase Calls Insert Error:', error);
    return !error;
  } catch {
    return false;
  }
}

// 11b. Record Stage Transition in lead_stage_history Table
export async function insertStageHistoryToDb(entry: {
  leadId: string;
  fromStage: string;
  toStage: string;
  changedByName: string;
  reason?: string;
}): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('lead_stage_history').insert({
      id: `stgh-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      lead_id: entry.leadId,
      from_stage: entry.fromStage,
      to_stage: entry.toStage,
      changed_by_name: entry.changedByName,
      reason: entry.reason || null,
      created_at: new Date().toISOString()
    });
    return !error;
  } catch {
    return false;
  }
}

// 12. Fetch Integration Sync Logs
export async function fetchSyncLogsFromDb() {
  if (!isSupabaseConfigured) return [];
  try {
    const { data, error } = await supabase
      .from('integration_sync_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);
    if (error || !data) return [];
    return data.map((row: any) => ({
      id: row.id,
      source: row.source || 'Google Sheet',
      leadsCount: Number(row.leads_count ?? row.leadsCount ?? 0),
      successCount: Number(row.success_count ?? row.successCount ?? 0),
      errorCount: Number(row.error_count ?? row.errorCount ?? 0),
      errors: Array.isArray(row.errors) ? row.errors : [],
      createdAt: row.created_at || row.createdAt || new Date().toISOString()
    }));
  } catch {
    return [];
  }
}



// Sent ticks are timeline rows, so they need no extra column. Unlike the other
// timeline writes, failures are reported so the tick can be undone on screen.
export async function fetchSentMarkRows(leadId: string) {
  const { data, error } = await supabase
    .from('lead_timeline')
    .select('details, performed_by_name, created_at')
    .eq('lead_id', leadId)
    .eq('event_type', 'sent_checkbox')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

// Every lead's ticks, read in pages so none are cut off at the 1,000 row limit.
export async function fetchAllSentMarkRows() {
  const rows: Array<Record<string, any>> = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('lead_timeline')
      .select('lead_id, details, performed_by_name, created_at')
      .eq('event_type', 'sent_checkbox')
      .order('created_at', { ascending: false })
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

export const SENT_MARK_EVENT = 'leados:sent-mark';

export async function saveSentMark(
  leadId: string,
  key: string,
  label: string,
  checked: boolean,
  performedByName: string
): Promise<void> {
  const { error } = await supabase.from('lead_timeline').insert({
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    lead_id: leadId,
    event_type: 'sent_checkbox',
    performed_by: 'System',
    performed_by_name: performedByName,
    details: { key, checked, title: `${label}: ${checked ? 'ticked' : 'unticked'}` },
    created_at: new Date().toISOString()
  });
  if (error) throw error;
  window.dispatchEvent(new Event(SENT_MARK_EVENT));
}
