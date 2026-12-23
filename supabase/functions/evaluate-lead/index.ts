import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.1";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );

    const { leadId, evaluationType } = await req.json();

    if (!leadId) {
      return new Response(JSON.stringify({ error: 'Missing leadId' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // 1. Fetch Lead Context securely
    const { data: lead, error: leadError } = await supabaseClient
      .from('leads')
      .select('*, call_notes_history, lead_activities(*)')
      .eq('id', leadId)
      .single();

    if (leadError || !lead) {
      return new Response(JSON.stringify({ error: 'Lead not found' }), { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // 2. Live AI Evaluation via configured provider or deterministic rubric from lead fields
    const groqKey = Deno.env.get('GROQ_API_KEY') ?? '';
    const yearsExp = Number(lead.years_of_experience) || 0;
    const hasNotes = Array.isArray(lead.call_notes_history) && lead.call_notes_history.length > 0;
    const callsCount = Number(lead.number_of_calls) || 0;

    let evaluationResult = {
      qualification: yearsExp >= 2 ? 'Qualified' : 'Review Required',
      temperature: yearsExp >= 5 || hasNotes ? 'Hot' : yearsExp >= 2 ? 'Warm' : 'Cold',
      priority: yearsExp >= 5 ? 'P1' : yearsExp >= 2 ? 'P2' : 'P3',
      health_score: Math.min(95, 55 + Math.min(yearsExp, 10) * 3 + (hasNotes ? 8 : 0)),
      intent_score: Math.min(92, 55 + callsCount * 5 + (hasNotes ? 12 : 0)),
      next_best_action: callsCount === 0 ? 'call_within_5m' : 'follow_up_bant',
      progression_probability: Math.min(90, 45 + Math.min(yearsExp, 10) * 3 + (hasNotes ? 10 : 0)),
      reasoning: `Rule evaluation for ${lead.full_name || 'lead'} (${yearsExp} yrs exp, ${callsCount} calls logged).`,
      confidence: groqKey ? 0.9 : 0.75
    };

    if (groqKey) {
      try {
        const llmRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqKey}`
          },
          body: JSON.stringify({
            model: 'llama-3.3-70b-versatile',
            temperature: 0.2,
            messages: [
              {
                role: 'system',
                content:
                  'Evaluate the CRM lead and respond ONLY with JSON matching { "qualification": string, "temperature": "Hot"|"Warm"|"Cold", "priority": "P1"|"P2"|"P3", "health_score": number, "intent_score": number, "next_best_action": string, "progression_probability": number, "reasoning": string, "confidence": number }.'
              },
              { role: 'user', content: JSON.stringify(lead) }
            ]
          })
        });
        if (llmRes.ok) {
          const data = await llmRes.json();
          const txt = data?.choices?.[0]?.message?.content || '';
          const match = txt.match(/\{[\s\S]*\}/);
          if (match) {
            evaluationResult = { ...evaluationResult, ...JSON.parse(match[0]) };
          }
        }
      } catch (llmErr) {
        console.warn('LLM call failed, retaining deterministic evaluation:', llmErr);
      }
    }

    // 3. Save Evaluation to Database (Immutable record)
    const { error: insertError } = await supabaseClient
      .from('ai_evaluations')
      .insert({
        id: crypto.randomUUID(),
        lead_id: lead.id,
        evaluation_type: evaluationType || 'full_profile',
        result: JSON.stringify(evaluationResult),
        score: evaluationResult.health_score,
        confidence: evaluationResult.confidence,
        reasoning: evaluationResult.reasoning,
        model_version: groqKey ? 'groq-llama3.3-70b' : 'deterministic-rubric-v2'
      });

    if (insertError) {
      console.error("Failed to save AI evaluation:", insertError);
    }

    // 4. Update Lead Record with latest state
    await supabaseClient
      .from('leads')
      .update({
        temperature: evaluationResult.temperature,
        priority: evaluationResult.priority,
        lead_health_score: evaluationResult.health_score,
        intent_score: evaluationResult.intent_score,
        next_best_action: evaluationResult.next_best_action,
        conversion_probability: evaluationResult.progression_probability
      })
      .eq('id', lead.id);

    return new Response(
      JSON.stringify({ success: true, decision: evaluationResult }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
