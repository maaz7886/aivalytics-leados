# AIValytics LeadOS — Full Project & Sales Funnel Audit README

**Audit Date:** December 22, 2026  
**Reference Specification:** `Lead Journey — AI-Native PM Sales Funnel` (5-Page PDF Workflow Spec)  
**Scope:** Full-stack audit of frontend (`src/`), serverless APIs (`api/`), Google Apps Script (`google-apps-script/`), Supabase SQL migrations (`supabase/`), security, linting, builds, live Supabase schema/auth probes, and component cleanup.

---

## 1. Executive Summary

### What Was Fixed in This Audit
1. **Admin Accounts & Auth Roster Support (Code & Migrations Ready):**
   - Added `naeemnaikwadi32@gmail.com` alongside `maazapatel123@gmail.com` in [`supabase/migrations/20261222_add_admin_naeem.sql`](supabase/migrations/20261222_add_admin_naeem.sql).
   - Updated [`api/meta-sync.js`](api/meta-sync.js) (`ADMIN_EMAILS` + dynamic `leados_access_roster` role lookup) so both Maaz and Naeem can trigger Meta Lead Ads sync.
   - Added `adminUsers` and `resolveAdminProfile()` in [`src/context/AppContext.tsx`](src/context/AppContext.tsx) and updated [`src/pages/Users.tsx`](src/pages/Users.tsx) so Naeem sees his own Admin identity (`Naeem Naikwadi`, `naeemnaikwadi32@gmail.com`) rather than defaulting to Maaz's name/email. Reconciled `adminUser.email` from `maazpatel123@gmail.com` to `maazapatel123@gmail.com` to match [`202612130001_lead_access_roster.sql`](supabase/migrations/202612130001_lead_access_roster.sql) and `api/meta-sync.js`.
   - Added a zero-secret CLI provisioning helper [`scripts/provision-admins.mjs`](scripts/provision-admins.mjs) for updating live Supabase `auth.users` credentials when run with `SUPABASE_SERVICE_ROLE_KEY`.

2. **Removed API Secret Leak & Fixed `.env` Parsing:**
   - Removed the hardcoded fallback sync key (`aiv_sync_sec_9941a87b`) exposed in [`src/pages/Integrations.tsx`](src/pages/Integrations.tsx) (both the Apps Script snippet and required-headers box now use explicit placeholder instructions).
   - Fixed `.env` syntax (`VITE_SUPABASE_URL=...` and `VITE_SUPABASE_ANON_KEY=...` instead of colon `:` separators which prevented Vite/Node `.env` loading).

3. **Fixed All 29 `oxlint` Errors, Data Corruption Bugs & TypeScript Issues:**
   - Fixed conditional React Hook calls before early `<Navigate />` guards in [`src/pages/LeadInbox.tsx`](src/pages/LeadInbox.tsx) and [`src/pages/AllLeads.tsx`](src/pages/AllLeads.tsx).
   - Removed duplicate object keys (`no-dupe-keys`) in [`src/context/AppContext.tsx`](src/context/AppContext.tsx) (`lead-priya-002`) and [`src/components/MetaLeadSimulatorModal.tsx`](src/components/MetaLeadSimulatorModal.tsx) that previously wiped AI fit/intent breakdowns, opening scripts, and `preferredContactTime`.
   - Fixed React Hook initialization order (`setQualAnswers` referenced before `useState`) and impure render `Date.now()` in [`src/components/LeadPanel.tsx`](src/components/LeadPanel.tsx).

4. **Eliminated Overlapping Components & Enforced PDF Lead Journey Rules:**
   - **Single Workflow Engine (`LeadJourneySection`):** Stripped duplicate/competing call-logging forms, unvalidated "Mark done" next-action deleters (which cleared `nextFollowUp` without replacement), legacy "Interest / Contact Status" toggles, and the contradicting **"AI-PM 4-Attempt Funnel (₹49,999)"** cards from [`src/components/LeadPanel.tsx`](src/components/LeadPanel.tsx), [`src/components/CallingMode.tsx`](src/components/CallingMode.tsx), and [`src/components/LeadDetailModal.tsx`](src/components/LeadDetailModal.tsx). AI Builder cards now render conditionally only for AI Builder track leads.
   - **Stage 3 (`Pitched`) & Stage 4 Discount Rules:** Added explicit `'Pitched'` ("Heard offer — 24h callback") selection in [`LeadJourneySection.tsx`](src/components/LeadJourneySection.tsx); restricted new discount offers strictly to **Stage 4** (one discount per lead tied to a real deadline); fixed [`getJourneyStageNumber`](src/utils/leadJourney.ts) so `Follow-Up 3` before Day 7 stays in Stage 4 rather than skipping prematurely to Stage 5; eliminated duplicate concurrent `recordJourneyEvent` + `insertLeadToSupabase` writes per call submit.
   - **Stopped Premature `'Connected'` Call Fabrication & Double Counting:** Removed fake `'Connected'` `logCall()` triggers on `tel:` clicks in [`SalespersonWorkspace.tsx`](src/pages/SalespersonWorkspace.tsx), [`Dashboard.tsx`](src/pages/Dashboard.tsx), [`Pipeline.tsx`](src/pages/Pipeline.tsx), and [`ProgramCrmKanban.tsx`](src/components/ProgramCrmKanban.tsx). Removed duplicate `logCall` right after `recordActivity` in `SalespersonWorkspace.tsx`.
   - **Aligned Control Room, Kanban, Grid & Analytics:**
     - Updated [`Dashboard.tsx`](src/pages/Dashboard.tsx) Exception Center to exclude exited/Nurture leads, flag untouched active leads after `1 hour` (PDF Speed-to-Lead limit), and align `stuckLeads` with `isStuck(l)` (`> 10 days` or missing next step/date).
     - Updated [`DataTable.tsx`](src/components/ui/DataTable.tsx) inline stage selector with `Contacting`, `Pitched`, `Follow-Up 1..3`, `Qualified`, `Unqualified`, `Nurture`, `Converted` and fixed `AllLeads.tsx` `overdue` view to exclude `Nurture` / `Not Interested` / `exitedAt`.
     - Defaulted [`SalespersonWorkspace.tsx`](src/pages/SalespersonWorkspace.tsx) Kanban board to `groupBy="journey"` (the 8 PDF Lead Journey statuses) and fixed `LeadPanel` full-page link from broken 404 `/lead/:id` to `/leads?lead=${lead.id}`.
     - Removed fake `|| 1` chart counts from Lost Reasons pie chart in [`Analytics.tsx`](src/pages/Analytics.tsx).

5. **Fixed Supabase Persistence & Timeline Field Mismatches:**
   - Fixed [`AppContext.tsx`](src/context/AppContext.tsx) callers of `insertTimelineEventToDb` (`assignLead`, `bulkAssignLeads`, `autoDistributeRoundRobin`, `logTimelineEvent`) from broken snake_case keys to the expected camelCase contract.
   - Normalized snake_case/camelCase event rows inside `fetchTimelineForLead()` and added `PGRST204` (`stripJourneyColumns`) retry parity to `insertBulkLeadsToSupabase()` in [`src/lib/supabase.ts`](src/lib/supabase.ts).
   - Updated `recordActivity` & `incrementCadenceTouch` (`maxCalls: 6`, `maxWhatsapp: 3`) in `AppContext.tsx` to update `firstCallAt`, `timeToFirstCallSeconds`, `journeyContactAttempts`, `journeyWhatsappCount`, `nextStep`, and `nextStepAt`.

---

## 2. What Is Working Properly (Verified)

| Area | Status | Evidence / Behavior Verified |
| :--- | :--- | :--- |
| **Lint & TypeScript** | Working | `npx oxlint --quiet` passes (`0 errors`); `npx tsc -b` passes (`exit 0`). |
| **Production Build** | Working | `npx vite build` succeeds (`dist/` bundle generated cleanly, zero leaked sync secrets). |
| **Protected Auth Routes** | Working | Verified via headless browser smoke test against `vite preview`: `/dashboard`, `/leads`, `/today`, `/analytics`, `/integrations` all redirect unauthenticated users to `/auth/signin?redirect=...`. |
| **Supabase Auth UI & RPC Gate** | Working | `/auth/signin` renders cleanly with `0` uncaught page errors; submitting invalid credentials hits live Supabase GoTrue and renders `"Incorrect email or password..."`; `current_leados_access` RPC blocks anonymous callers (`401 permission denied`). |
| **Lead Journey 10-Day Engine** | Working | Verified via TypeScript unit run on `src/utils/leadJourney.ts`: 8 statuses, 5 stages (`Follow-Up 3` Day 5 = Stage 4; Day 8 = Stage 5; `Pitched` = Stage 3), 10-day exit rules, missing next step detection, Nurture excluded from stuck alerts. |
| **Live Supabase `leads` & Funnel RPC** | Working (Partial Schema) | Probed `https://rremewvutfmfkawuuckl.supabase.co`: all 24 `20261214_lead_journey.sql` columns exist on `public.leads`, `calls` & `tasks` exist, and `get_lead_journey_metrics()` executes and returns live stats across `956` leads. |
| **Serverless API Handlers** | Syntax & Auth Checked | `node --check` passed on `api/meta-sync.js`, `api/meta-webhook.js`, `api/integrations/sheet-leads.js`; unauthenticated `POST /api/meta-sync` and cron calls return `401`; missing env on `POST /api/integrations/sheet-leads` returns `503` without leaking errors. |

---

## 3. What Remains / Action Required Before Full Production

> [!IMPORTANT]
> The items below could not be completed automatically from this local workspace because **Supabase Admin (`SUPABASE_SERVICE_ROLE_KEY`), Vercel production environment secrets, and Meta Graph tokens are not stored in the repository.**

### A. Create & Update Live Admin Credentials in Supabase Auth (Blocker)
Because `SUPABASE_SERVICE_ROLE_KEY` is intentionally absent locally, `naeemnaikwadi32@gmail.com` could not be created and `maazapatel`'s password could not be reset from this environment. Also note an email spelling mismatch existed in the repo (`maazapatel123@gmail.com` in SQL/API vs `maazpatel123@gmail.com` in older client seed/scratch scripts).

**To complete Admin account setup safely:**
1. Run [`supabase/migrations/20261222_add_admin_naeem.sql`](supabase/migrations/20261222_add_admin_naeem.sql) in the **Supabase SQL Editor** so `naeemnaikwadi32@gmail.com` and `maazapatel123@gmail.com` are both registered as `'admin'` in `public.leados_access_roster`.
2. Provision/update passwords either in **Supabase Dashboard -> Authentication -> Users** or locally with your service-role key:
   ```powershell
   $env:SUPABASE_SERVICE_ROLE_KEY="<your-service-role-key>"
   node scripts/provision-admins.mjs --email naeemnaikwadi32@gmail.com --password "naeem@123" --name "Naeem Naikwadi"
   node scripts/provision-admins.mjs --email maazapatel123@gmail.com --password "maaz@123" --name "Maaz Patel"
   ```
   *(If Maaz logs in with `maazpatel123@gmail.com` instead of `maazapatel123@gmail.com`, add or update that exact email in `leados_access_roster` and update `Auth` accordingly. Verified during probe that `maazpatel123@gmail.com` + `Maaz@7886` currently returns `Invalid login credentials` on live Supabase Auth.)*

### B. Apply Pending Supabase Migrations & Enforce RLS
Direct live queries against `https://rremewvutfmfkawuuckl.supabase.co` revealed the following database gaps:
1. **Anonymous Table Access Still Open:** `leads`, `programs`, `calls`, and `tasks` currently allow anonymous reads with only `VITE_SUPABASE_ANON_KEY`. Once all confirmed Admin and Salesperson accounts exist in both `auth.users` and `leados_access_roster`, apply [`supabase/manual/enforce_lead_access.sql`](supabase/manual/enforce_lead_access.sql) and verify no `USING (true)` `anon` policies remain!
2. **Missing Tables on Live DB (`404 PGRST205`):**
   - `public.lead_timeline` and `public.integration_sync_logs` (from [`20261113_admin_and_sheet_sync.sql`](supabase/migrations/20261113_admin_and_sheet_sync.sql)) do not exist on live DB yet.
   - Step 2C tables (`custom_fields`, `contact_field_values`, `submissions`, `answers`, `mapping_templates`, `import_batches`, `question_bank`, `scoring_rules` from [`20261117_step2c_universal_import.sql`](supabase/migrations/20261117_step2c_universal_import.sql)) do not exist on live DB yet, and UI state for those (`Settings.tsx`, `ImportCenter.tsx`) + `Users.tsx` / `SalesTeam.tsx` persists to browser `localStorage` only.
   - Meta state/ingestion (`20261212_meta_lead_ads.sql`, `202612130002_shared_lead_ingestion.sql`): verify applied in Supabase if using automated Meta sync/webhook.

### C. Rotate Leaked Integration Secret & Configure Vercel Env Vars
1. **Rotate `LEADOS_SYNC_API_KEY` immediately** in Vercel Project Settings and Google Apps Script `ScriptProperties` (the legacy token `aiv_sync_sec_9941a87b` was previously exposed in client JS / git history before removal in this audit).
2. Confirm Vercel production environment variables are populated for serverless APIs:
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   - `LEADOS_SYNC_API_KEY` (`api/integrations/sheet-leads.js`)
   - `META_ACCESS_TOKEN`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `CRON_SECRET` (`api/meta-sync.js`, `api/meta-webhook.js`)

---

## 4. Technical & Product Feedback

1. **Unify Program Pricing Across Database & UI:**
   - The PDF workflow specifies **~₹35,000** for AI-Native PM, seeded sample `Abhishek` uses `₹34,999`, live Supabase `public.programs` currently stores `ai-pm` at **`15000.00`** (with `ai-gtm` `44999`, `ai-fellowship` `299999`, and no `workshop-3day` row), and legacy dashboard/program pages still calculate revenue using `49999`. Reconcile `public.programs` rows and centralize revenue calculations to read dynamic `program.price` rather than hardcoded constants.
2. **Move AI Evaluation Calls Server-Side:**
   - [`src/lib/aiEngine.ts`](src/lib/aiEngine.ts) supports client-side `GROQ_API_KEY` stored in `localStorage` or `VITE_GROQ_API_KEY`. Any `VITE_*` secret is bundled publicly into browser JS. Wire lead evaluation to the existing Supabase Edge Function (`supabase/functions/evaluate-lead/index.ts`) so API keys remain strictly server-side.
3. **Retire Unused Legacy Pages/Components & Enable Route Code-Splitting:**
   - Unused legacy files remain in the repository without active imports/routes: `src/components/LeadSidePanel.tsx`, `src/pages/LeadProfile.tsx`, `src/pages/Pipeline.tsx` (`/pipeline` redirects in `App.tsx`). Secondary pages (`AiGtmProgram.tsx`, `AiFellowshipProgram.tsx`) still rely on `ProgramCrmKanban.tsx`.
   - Vite currently outputs a single `~1.97 MB` client JS chunk (`>500 kB` warning). Convert page imports in `src/App.tsx` to `React.lazy()` + `Suspense` for faster initial page load.
4. **Live Meta & Sheet End-to-End Smoke Run After Env Setup:**
   - Local unit checks verified HTTP method/auth gating on `api/meta-sync.js`, `api/meta-webhook.js`, and `api/integrations/sheet-leads.js`, but full `200 OK` ingestion into `public.leads` via live webhooks/Meta Graph API could not be tested locally without `SUPABASE_SERVICE_ROLE_KEY`, `META_ACCESS_TOKEN`, and `LEADOS_SYNC_API_KEY`. Re-verify after configuring Vercel env vars.
