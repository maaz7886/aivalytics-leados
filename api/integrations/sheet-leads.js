// api/integrations/sheet-leads.js
// Vercel Serverless Function: High-Reliability Google Sheet → LeadOS Real-time Ingestion

import { timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { evaluateImportCutoff, recordDuplicateLeadReview, redactSyncErrorMessage } from '../_lib/metaLeadService.js';

const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  'https://rremewvutfmfkawuuckl.supabase.co';

function hasValidApiKey(provided) {
  const expected = process.env.LEADOS_SYNC_API_KEY;
  if (!expected || typeof provided !== 'string') return false;

  const actualBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function normalizeIndianPhone(raw) {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length === 10) return '+91' + digits;
  if (digits.length === 11 && digits.startsWith('0')) return '+91' + digits.slice(1);
  if (digits.length === 12 && digits.startsWith('91')) return '+' + digits;
  if (digits.length > 10) return '+' + digits;
  return digits ? '+' + digits : '';
}

function normalizeEmail(raw) {
  if (!raw) return '';
  return String(raw).trim().toLowerCase();
}

function resolveProgram(programInput) {
  const p = (programInput || '').toLowerCase();
  if (p.includes('builder') || p.includes('workshop') || p.includes('3-day') || p.includes('3 day')) {
    return {
      programId: 'workshop-3day',
      programName: '3-Day AI Builder Workshop'
    };
  }
  return {
    programId: 'ai-pm',
    programName: 'AI-Native Product Management (4 Certifications in 3 Months)'
  };
}

function parseExperienceYears(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw));
  }
  const match = String(raw || '').match(/\d+/);
  if (match) {
    const parsed = Number.parseInt(match[0], 10);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 3;
}

function pickField(row, keys) {
  if (!row || typeof row !== 'object') return '';
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null && String(row[key]).trim() !== '') {
      return String(row[key]).trim();
    }
  }
  const normalizedMap = {};
  for (const [k, v] of Object.entries(row)) {
    const norm = k.toLowerCase().replace(/[\s_\-]/g, '');
    if (!(norm in normalizedMap) && v !== undefined && v !== null && String(v).trim() !== '') {
      normalizedMap[norm] = String(v).trim();
    }
  }
  for (const key of keys) {
    const norm = key.toLowerCase().replace(/[\s_\-]/g, '');
    if (normalizedMap[norm]) return normalizedMap[norm];
  }
  return '';
}

function formatIstForSheet(isoStr) {
  if (!isoStr) return '';
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return '';
  return (
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    }).format(new Date(ms)) + ' IST'
  );
}

function pickAnswer(answersObj, matches) {
  for (const [k, v] of Object.entries(answersObj)) {
    const words = k.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    if (matches(words) && v !== undefined && v !== null && String(v).trim() !== '') {
      return String(v).trim();
    }
  }
  return '';
}

const isExperienceQuestion = (words) => words.includes('experience');
const isAiUseQuestion = (words) => /\bai\b/.test(words) && /\b(use|used|using|usage|tools?)\b/.test(words);

const SHEET_PAGE_SIZE = 200;

// Cursor format: "<changed_at>|<conversation id>"
function parseSheetCursor(cursor) {
  const [at = '', id = ''] = String(cursor || '').split('|');
  return /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(at) ? { at, id } : { at: null, id: '' };
}

export async function exportWhatsAppLeadsForSheet(supabase, cursor = '') {
  const since = parseSheetCursor(cursor);
  const { data: changes, error: changeErr } = await supabase.rpc('whatsapp_sheet_changes', {
    p_since: since.at,
    p_after_id: since.id,
    p_limit: SHEET_PAGE_SIZE
  });
  if (changeErr) {
    throw new Error(`Failed to load changed WhatsApp rows: ${changeErr.message}`);
  }
  if (!changes || changes.length === 0) {
    return { rows: [], syncCursor: since.at ? String(cursor) : '', count: 0 };
  }

  const convIds = changes.map((c) => c.conversation_id);
  const { data: convs, error: convErr } = await supabase
    .from('whatsapp_conversations')
    .select('*')
    .in('id', convIds);
  if (convErr) {
    throw new Error(`Failed to load whatsapp_conversations: ${convErr.message}`);
  }
  const convMap = new Map((convs || []).map((c) => [c.id, c]));
  const leadIds = Array.from(new Set((convs || []).map((c) => c.lead_id).filter(Boolean)));

  const [leadsRes, bookingsRes] = await Promise.all([
    supabase.from('leads').select('id, full_name, phone, answers, form_answers, assigned_salesperson').in('id', leadIds),
    supabase.from('call_bookings').select('conversation_id, slot_start, status, created_at').in('conversation_id', convIds).order('created_at', { ascending: false })
  ]);

  if (leadsRes.error) throw new Error(`Failed to load leads: ${leadsRes.error.message}`);
  if (bookingsRes.error) throw new Error(`Failed to load call_bookings: ${bookingsRes.error.message}`);

  const leadMap = new Map((leadsRes.data || []).map((l) => [l.id, l]));

  // Newest booking that still stands (cancelled ones must not show as a call slot)
  const bookingMap = new Map();
  for (const b of bookingsRes.data || []) {
    if (['booked', 'completed', 'missed'].includes(b.status) && !bookingMap.has(b.conversation_id)) {
      bookingMap.set(b.conversation_id, b);
    }
  }
  const bookingStatus = { booked: 'booked', completed: 'call completed', missed: 'call missed' };

  const rows = changes
    .map((change) => convMap.get(change.conversation_id))
    .filter((c) => c && c.lead_id)
    .map((c) => {
      const l = leadMap.get(c.lead_id) || {};
      const bk = bookingMap.get(c.id);
      const formAns = { ...(l.answers || {}), ...(l.form_answers || {}) };
      const waAns = c.answers || {};
      const lastMsgMs = Math.max(
        ...[c.last_incoming_at, c.last_outgoing_at].map((t) => (t ? new Date(t).getTime() : 0))
      );

      let status = c.automation_status || 'active';
      if (c.opted_out) status = 'stopped';
      else if (bk) status = bookingStatus[bk.status];
      else if (c.booking_id) status = 'call cancelled';
      else if (c.needs_review) status = 'needs review';

      return {
        leadId: c.lead_id,
        name: l.full_name || c.contact_name || '',
        phone: c.phone || l.phone || '',
        startTime: waAns.start_timeline || '',
        paymentChoice: waAns.payment_preference || '',
        experience: pickAnswer(formAns, isExperienceQuestion),
        aiUse: pickAnswer(formAns, isAiUseQuestion),
        callSlotIst: bk ? formatIstForSheet(bk.slot_start) : '',
        status,
        assignedTo: c.assignee || l.assigned_salesperson || '',
        lastMessageAt: lastMsgMs ? new Date(lastMsgMs).toISOString() : '',
        updatedAt: c.updated_at ? new Date(c.updated_at).toISOString() : ''
      };
    });

  // Don't move past the last two minutes: a slow write could still land there
  const last = changes[changes.length - 1];
  const syncCursor =
    last.changed_at < last.safe_before
      ? `${last.changed_at}|${last.conversation_id}`
      : `${last.safe_before}|`;

  return { rows, syncCursor, count: rows.length };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');
  const origin = req.headers?.origin;
  const isAllowedOrigin =
    typeof origin === 'string' &&
    (/^https:\/\/([a-z0-9-]+\.)*aivalytics-leados\.vercel\.app$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$/i.test(origin) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin));
  if (isAllowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // Health-check / Status GET OR WhatsApp leads export GET
  if (req.method === 'GET') {
    const mode = String(req.query?.mode || '').trim();
    if (mode === 'whatsapp_leads') {
      if (!process.env.LEADOS_SYNC_API_KEY || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
        return res.status(503).json({ error: 'WhatsApp leads export is unavailable.' });
      }
      if (!hasValidApiKey(req.headers['x-api-key'])) {
        return res.status(401).json({ error: 'Invalid or missing x-api-key header.' });
      }
      try {
        const supabase = createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        const since = String(req.query?.since || '').trim();
        const result = await exportWhatsAppLeadsForSheet(supabase, since);
        return res.status(200).json(result);
      } catch (err) {
        return res.status(500).json({ error: redactSyncErrorMessage(err?.message) || 'Export failed' });
      }
    }

    return res.status(200).json({
      status: 'active',
      service: 'LeadOS Google Sheet Real-time Ingestion API',
      timestamp: new Date().toISOString()
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  if (!process.env.LEADOS_SYNC_API_KEY || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ error: 'Google Sheets ingestion is unavailable.' });
  }

  if (!hasValidApiKey(req.headers['x-api-key'])) {
    return res.status(401).json({ error: 'Invalid or missing x-api-key header.' });
  }

  const supabase = createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  try {
    const body = req.body || {};
    const rawLeads = Array.isArray(body) ? body : Array.isArray(body.leads) ? body.leads : [body];

    if (rawLeads.length === 0 || !rawLeads[0] || Object.keys(rawLeads[0]).length === 0) {
      return res.status(400).json({ error: 'No lead rows provided in request body' });
    }
    if (rawLeads.length > 100) {
      return res.status(400).json({ error: 'Batch size exceeds maximum of 100 lead rows per request.' });
    }

    // 2. Fetch Active Sales Reps for Capacity-Aware Auto-Assignment
    let activeReps = [];
    try {
      const { data: dbProfiles } = await supabase
        .from('profiles')
        .select('*')
        .eq('role', 'Salesperson')
        .eq('status', 'Active');

      if (dbProfiles && dbProfiles.length > 0) {
        activeReps = dbProfiles.map((p) => ({
          name: p.full_name || p.name,
          email: p.email,
          capacity: p.daily_lead_capacity || 30
        }));
      }
    } catch {}

    const usingFallbackReps = activeReps.length === 0;
    if (usingFallbackReps) {
      activeReps = [
        { name: 'Yameen', email: 'yameen@aivalytics.io', capacity: 35, programs: ['ai-pm'] },
        { name: 'Maaz Sales', email: 'maazaivalytics@gmail.com', capacity: 35, programs: ['ai-pm', 'workshop-3day'] },
        { name: 'Hari', email: 'hari@aivalytics.io', capacity: 30, programs: ['workshop-3day'] },
        { name: 'Khurram', email: 'khurram@aivalytics.io', capacity: 30, programs: ['workshop-3day'] },
        { name: 'Jay', email: 'jay@aivalytics.io', capacity: 35, programs: ['workshop-3day'] }
      ];
    }

    // Fetch today's count per rep to respect daily capacity
    const todayIso = new Date().toISOString().substring(0, 10);
    const repTodayCounts = {};
    activeReps.forEach((r) => (repTodayCounts[r.name] = 0));

    try {
      const { data: todayLeads } = await supabase
        .from('leads')
        .select('assigned_salesperson')
        .gte('created_at', `${todayIso}T00:00:00.000Z`);

      (todayLeads || []).forEach((l) => {
        if (l.assigned_salesperson && repTodayCounts[l.assigned_salesperson] !== undefined) {
          repTodayCounts[l.assigned_salesperson]++;
        }
      });
    } catch {}

    let roundRobinIdx = 0;
    const results = [];
    let successCount = 0;
    let errorCount = 0;

    // 3. Process Each Row
    for (const row of rawLeads) {
      const rowId = row.rowId || row.rowIndex || row.id || row.meta_lead_id || row.lead_id;
      try {
        const firstName = pickField(row, ['firstName', 'first_name', 'First Name']);
        const lastName = pickField(row, ['lastName', 'last_name', 'Last Name']);
        const fullName =
          pickField(row, ['fullName', 'name', 'full_name', 'Full Name', 'Your Name', 'Candidate Name']) ||
          [firstName, lastName].filter(Boolean).join(' ').trim() ||
          'Applicant';
        const rawPhone = pickField(row, [
          'phone', 'phoneNumber', 'phone_number', 'Phone', 'Phone Number',
          'mobile', 'mobileNumber', 'Mobile Number', 'whatsapp', 'whatsappNumber', 'WhatsApp Number', 'contact'
        ]);
        const rawEmail = pickField(row, ['email', 'Email', 'Email Address', 'email_address', 'work_email', 'Work Email']);
        const phone = normalizeIndianPhone(rawPhone);
        const email = normalizeEmail(rawEmail);

        if (!phone && !email) {
          throw new Error('Both phone and email are missing. Cannot ingest lead without contact info.');
        }

        const metaLeadId = pickField(row, ['metaLeadId', 'meta_lead_id', 'lead_id', 'Lead ID', 'Meta Lead ID', 'id']);
        const formId = pickField(row, ['formId', 'form_id', 'Form ID']);
        const campaignName = pickField(row, ['campaignName', 'metaCampaign', 'meta_campaign', 'Campaign Name', 'campaign_name']) || 'Meta Lead Ads';
        const adSetName = pickField(row, ['adSetName', 'metaAdSet', 'meta_ad_set', 'Ad Set Name', 'adset_name']);
        const adName = pickField(row, ['adName', 'metaAd', 'meta_ad', 'Ad Name', 'ad_name']);
        const formName = pickField(row, ['formName', 'form_name', 'Form Name']);
        const city = pickField(row, ['city', 'City', 'location']) || 'Bengaluru';
        const state = pickField(row, ['state', 'State']);
        const progInfo = resolveProgram(pickField(row, ['programName', 'program', 'Program Interested', 'Target Program', 'course']));

        // Collect extra custom answers as JSON
        const standardKeys = new Set([
          'id', 'fullname', 'name', 'full_name', 'firstname', 'lastname',
          'phone', 'phonenumber', 'phone_number', 'mobile', 'mobilenumber', 'whatsapp', 'whatsappnumber', 'contact',
          'email', 'emailaddress', 'workemail', 'city', 'state', 'country', 'program', 'programname', 'targetprogram',
          'campaign', 'campaignname', 'adset', 'adsetname', 'ad', 'adname', 'formid', 'formname',
          'leadid', 'metaleadid', 'rowid', 'rowindex', 'date', 'createdtime', 'created_time', 'timestamp'
        ]);

        const formAnswers = {};
        Object.entries(row).forEach(([k, v]) => {
          const cleanK = k.toLowerCase().replace(/[\s_\-]/g, '');
          if (cleanK && !standardKeys.has(cleanK) && v !== undefined && v !== null && v !== '') {
            formAnswers[k] = v;
          }
        });

        const nowIso = new Date().toISOString();
        const rawCreatedTime = pickField(row, ['createdTime', 'created_time', 'timestamp', 'date', 'created_at']);
        const cutoffCheck = evaluateImportCutoff(rawCreatedTime);
        if (!cutoffCheck.allowed) {
          if (cutoffCheck.reason === 'missing_date' || cutoffCheck.reason === 'unreadable_date') {
            results.push({
              rowId,
              status: 'NeedsAttention',
              error: 'No readable created date'
            });
          } else {
            results.push({
              rowId,
              status: 'Skipped - old lead'
            });
          }
          continue;
        }
        const capturedMs = cutoffCheck.createdMs;
        const capturedAt = new Date(capturedMs).toISOString();

        // 5. AUTO-ASSIGN LOGIC (Respecting Program Scope & Daily Capacity)
        const eligibleReps = usingFallbackReps
          ? activeReps.filter((r) => r.programs.includes(progInfo.programId))
          : activeReps;
        const candidatePool = eligibleReps.length > 0 ? eligibleReps : activeReps;

        let assignedRep = null;
        for (let i = 0; i < candidatePool.length; i++) {
          const rep = candidatePool[(roundRobinIdx + i) % candidatePool.length];
          const currentCount = repTodayCounts[rep.name] || 0;
          if (currentCount < rep.capacity) {
            assignedRep = rep.name;
            repTodayCounts[rep.name] = currentCount + 1;
            roundRobinIdx = (roundRobinIdx + i + 1) % candidatePool.length;
            break;
          }
        }

        // Fallback to first eligible rep if all are at capacity
        if (!assignedRep) {
          assignedRep = candidatePool[0]?.name || 'Yameen';
        }

        const newLeadId = `lead-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;

        const firstCallDueIso = new Date(
          (Number.isFinite(capturedMs) ? capturedMs : Date.now()) + 5 * 60_000
        ).toISOString();

        const insertPayload = {
          id: newLeadId,
          full_name: fullName,
          phone,
          email,
          city,
          state,
          country: 'India',
          source: 'Meta Ads',
          meta_campaign: campaignName,
          meta_ad_set: adSetName,
          meta_ad: adName,
          form_id: formId || null,
          form_name: formName,
          meta_lead_id: metaLeadId || null,
          program_id: progInfo.programId,
          program_name: progInfo.programName,
          professional_status: row.professionalStatus || 'Working Professional',
          current_role: row.currentRole || row.role || 'Professional',
          current_company: row.currentCompany || row.company || '',
          years_of_experience: parseExperienceYears(row.yearsOfExperience || row.experience),
          primary_goal: row.primaryGoal || 'Transition into AI Role',
          answers: formAnswers,
          form_answers: formAnswers,
          assigned_salesperson: assignedRep,
          assigned_at: nowIso,
          crm_stage: 'New Lead',
          lead_temperature: 'Hot',
          last_contacted: 'Not Contacted',
          journey_entered_at: capturedAt,
          next_step: 'First call',
          next_step_at: firstCallDueIso,
          next_step_type: 'Call',
          next_task: 'First call',
          next_follow_up: firstCallDueIso.slice(0, 10),
          fit_score: 85,
          intent_score: 85,
          date_captured: capturedAt,
          created_at: capturedAt,
          updated_at: nowIso
        };

        const { data: saved, error: insertErr } = await supabase
          .rpc('ingest_leados_lead', { lead_payload: insertPayload })
          .single();
        if (insertErr) {
          if (insertErr.code === '21000' || String(insertErr.message || '').includes('Multiple LeadOS records match')) {
            repTodayCounts[assignedRep] = Math.max(0, (repTodayCounts[assignedRep] || 0) - 1);
            const review = await recordDuplicateLeadReview(supabase, {
              source: 'google_sheet',
              row: insertPayload,
              errorMessage: insertErr.message
            });
            results.push({
              rowId,
              status: 'DuplicateReview',
              action: 'queued_for_admin_review',
              reviewId: review.reviewId,
              matchedLeadIds: review.matchedLeadIds
            });
            successCount++;
            continue;
          }
          throw insertErr;
        }

        if (!saved.inserted) {
          repTodayCounts[assignedRep] = Math.max(0, (repTodayCounts[assignedRep] || 0) - 1);
          results.push({
            rowId,
            status: 'Synced',
            leadId: saved.lead_id,
            action: 'merged_duplicate',
            assignedTo: saved.assigned_to
          });
          successCount++;
          continue;
        }

        // 6. Write Timeline Audit Entries (with lead_activities fallback if lead_timeline isn't migrated)
        try {
          const timelineEvents = [
            {
              id: `evt-sync-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              lead_id: newLeadId,
              event_type: 'synced_from_sheet',
              performed_by: 'System',
              performed_by_name: 'Google Sheet Sync',
              details: {
                source: 'Meta Ads Google Sheet',
                metaLeadId,
                campaign: campaignName,
                adSet: adSetName,
                ad: adName,
                form: formName
              },
              created_at: nowIso
            },
            {
              id: `evt-assign-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              lead_id: newLeadId,
              event_type: 'assigned',
              performed_by: 'System',
              performed_by_name: 'Auto-Assign Engine',
              details: {
                assignedTo: assignedRep,
                method: 'Round-Robin Capacity Allocation',
                todayCount: repTodayCounts[assignedRep]
              },
              created_at: nowIso
            }
          ];
          const { error: timelineErr } = await supabase.from('lead_timeline').insert(timelineEvents);
          if (timelineErr) {
            await supabase.from('lead_activities').insert(
              timelineEvents.map((ev) => ({
                id: ev.id,
                lead_id: ev.lead_id,
                activity_type: ev.event_type,
                description: `${ev.performed_by_name}: ${ev.event_type}`,
                metadata: { ...ev.details, performedByName: ev.performed_by_name },
                created_at: ev.created_at
              }))
            );
          }
        } catch (timelineEx) {
          console.warn(`[Sync API] Timeline insert failed for ${newLeadId}:`, timelineEx?.message);
        }

        results.push({
          rowId,
          status: 'Synced',
          leadId: newLeadId,
          action: 'created_and_assigned',
          assignedTo: assignedRep
        });
        successCount++;
      } catch (rowErr) {
        const safeRowError = redactSyncErrorMessage(rowErr?.message) || 'Failed to process lead row';
        console.error(`[Sync API Error on Row ${rowId}]:`, safeRowError);
        results.push({
          rowId,
          status: 'Error',
          error: safeRowError
        });
        errorCount++;
      }
    }

    // 7. Write to Integration Sync Logs
    try {
      const { error: syncLogErr } = await supabase.from('integration_sync_logs').insert({
        id: `synclog-${Date.now()}`,
        source: 'Google Sheet',
        leads_count: rawLeads.length,
        success_count: successCount,
        error_count: errorCount,
        errors: results.filter((r) => r.status === 'Error'),
        created_at: new Date().toISOString()
      });
      if (syncLogErr) {
        console.warn('[Sync API] Integration sync log skipped:', syncLogErr.message);
      }
    } catch (syncLogEx) {
      console.warn('[Sync API] Integration sync log failed:', syncLogEx?.message);
    }

    return res.status(200).json({
      success: true,
      processed: rawLeads.length,
      successCount,
      errorCount,
      results
    });
  } catch (globalErr) {
    const safeError = redactSyncErrorMessage(globalErr?.message) || 'Internal Server Error';
    console.error('[Sync API Global Exception]:', safeError);
    return res.status(500).json({ error: safeError });
  }
}
