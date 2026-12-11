// Drafts a Polish shop listing from a few facts the seller typed. The seller reviews and edits; the same rules are checked again by the database on submit.
import { corsHeaders, json } from '../_shared/cors.ts';
import { withMonitoring, captureException } from '../_shared/monitor.ts';
import { admin, caller } from '../_shared/auth.ts';
import { accessToken, credentials } from '../_shared/googleAuth.ts';
import { parse, problems, PROMPT, type Listing } from '../_shared/listingRules.ts';

const DAILY_LIMIT = Number(Deno.env.get('LISTING_AI_DAILY_LIMIT') ?? 30);
// The first model your Google project can use wins. LISTING_AI_MODEL (a secret) puts one first.
const MODELS = [Deno.env.get('LISTING_AI_MODEL'), 'gemini-3-flash', 'gemini-3-flash-preview', 'gemini-3-pro', 'gemini-3-pro-preview', 'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'].filter((m): m is string => !!m);
let working: string | null = null;
let last = '';
const LOCATION = Deno.env.get('LISTING_AI_LOCATION') ?? 'global';
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

async function askModel(model: string, sa: { project_id: string }, token: string, user: string): Promise<{ status: number; text: string; why: string; finish: string }> {
  const host = LOCATION === 'global' ? 'aiplatform.googleapis.com' : `${LOCATION}-aiplatform.googleapis.com`;
  const url = `https://${host}/v1/projects/${encodeURIComponent(sa.project_id)}/locations/${LOCATION}/publishers/google/models/${model}:generateContent`;
  const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: PROMPT }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature: 0.4, maxOutputTokens: 8192, responseMimeType: 'application/json' } }) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, finish: String(j?.candidates?.[0]?.finishReason ?? j?.promptFeedback?.blockReason ?? ''), why: String(j?.error?.message ?? '').slice(0, 120), text: String(j?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '') };
}

// Tries the models in order; only "not found" moves on to the next one. Remembers the one that worked.
async function ask(sa: { project_id: string }, token: string, user: string): Promise<string> {
  const tried: string[] = [];
  for (const m of working ? [working] : MODELS) {
    const r = await askModel(m, sa, token, user);
    if (r.status === 200) { working = m; last = `${m}, finish=${r.finish || '?'}, ${r.text.length} chars`; return r.text; }
    if (r.status !== 404) throw new Error(`Google AI error ${r.status} (${m}): ${r.why}`);
    tried.push(m);
  }
  working = null;
  throw new Error('No Gemini text model found in this Google project. Tried: ' + tried.join(', '));
}

Deno.serve(withMonitoring('listing-ai', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return json(req, { error: 'method' }, 405);
  const me = await caller(req);
  if (!me || !me.orgId) return json(req, { error: 'unauthorized' }, 401);
  let b: { product_id?: string; facts?: string };
  try { b = await req.json(); } catch { return json(req, { error: 'bad json' }, 400); }
  const facts = String(b.facts ?? '').trim().slice(0, 2000);
  if (facts.length < 15) return json(req, { error: 'Describe the product in a few sentences first (material, size, use, what is in the box).' }, 400);
  if (!isUuid(b.product_id)) return json(req, { error: 'Invalid product' }, 400);
  const { data: org } = await admin.from('organizations').select('status').eq('id', me.orgId).maybeSingle();
  if (org?.status !== 'active') return json(req, { error: 'Your plan is not active yet' }, 403);
  const { data: p } = await admin.from('products').select('sku,name,length_cm,width_cm,height_cm,weight_g').eq('id', b.product_id).eq('org_id', me.orgId).maybeSingle();
  if (!p) return json(req, { error: 'Product not found' }, 404);
  const sa = credentials();
  if (!sa) return json(req, { error: 'The AI helper is not set up yet. Write the listing yourself, or ask 2ACE.' }, 503);

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count } = await admin.from('listing_ai_usage').select('id', { count: 'exact', head: true }).eq('org_id', me.orgId).gte('created_at', since);
  if ((count ?? 0) >= DAILY_LIMIT) return json(req, { error: `Daily limit of ${DAILY_LIMIT} AI drafts reached. Try again tomorrow.` }, 429);
  await admin.from('listing_ai_usage').insert({ org_id: me.orgId, product_id: b.product_id });

  const dims = p.length_cm && p.width_cm && p.height_cm ? `Wymiary opakowania: ${p.length_cm} x ${p.width_cm} x ${p.height_cm} cm. ` : '';
  const base = `Nazwa produktu: ${p.name}. ${dims}${p.weight_g ? `Waga: ${p.weight_g} g. ` : ''}\nFakty od sprzedawcy:\n${facts}`;
  try {
    const token = await accessToken(sa);
    let draft: Listing | null = parse(await ask(sa, token, base));
    let issues = draft ? problems(draft) : ['the answer was not valid JSON'];
    if (issues.length) {            // one correction round, telling the model exactly what to fix
      const again = parse(await ask(sa, token, `${base}\n\nPoprzednia wersja miała błędy: ${issues.join('; ')}. Popraw je i odpowiedz tylko JSON.`));
      if (again) { draft = again; issues = problems(again); }
    }
    if (!draft) return json(req, { error: 'The AI did not return a usable draft (' + last + '). Try again with a few more details.' }, 502);   // TEMP detail
    return json(req, { draft, problems: issues });
  } catch (e) {
    await captureException(e, { fn: 'listing-ai' });
    return json(req, { error: 'The AI helper failed (' + String((e as Error).message ?? e).slice(0, 220) + '). Try again in a minute, or write the listing yourself.' }, 502);   // TEMP: shows Google's reason while we set it up
  }
}));
