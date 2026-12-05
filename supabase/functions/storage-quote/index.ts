import { createClient } from 'npm:@supabase/supabase-js@2';
import { withMonitoring } from '../_shared/monitor.ts';
import { corsHeaders, json } from '../_shared/cors.ts';
import { calculateStorage, type BoxLine, type StorageSettings } from '../_shared/storagePricing.ts';

Deno.serve(withMonitoring('storage-quote', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return json(req, { error: 'method' }, 405);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json(req, { error: 'bad json' }, 400); }
  if (String(b.website ?? '').trim()) return json(req, { ok: true, rangeLow: 150, rangeHigh: 150 });
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: s, error } = await db.from('storage_settings').select('*').eq('id', true).single();
  if (error || !s) return json(req, { error: 'settings unavailable' }, 503);
  const settings: StorageSettings = {
    rent: Number(s.rent), fixed: Number(s.other_fixed), sellableShare: Number(s.sellable_share),
    targetOccupancy: Number(s.target_occupancy), margin: Number(s.margin),
    floorMultiplier: Number(s.floor_multiplier), minimumMonthly: Number(s.minimum_monthly),
    minimumVolume: Number(s.minimum_volume),
  };
  const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 20).map((x: any) => {
    const storageType = x.storageType === 'shelf' ? 'shelf' : x.storageType === 'eu-pallet' ? 'eu-pallet' : 'cartons-on-pallet';
    return {
      storageType,
      length: Math.min(240, Math.max(1, Number(x.length) || 1)),
      width: Math.min(240, Math.max(1, Number(x.width) || 1)),
      height: Math.min(240, Math.max(1, Number(x.height) || 1)),
      palletHeight: Math.min(240, Math.max(15, Number(x.palletHeight) || 100)),
      quantity: Math.min(100000, Math.max(0, Number(x.quantity) || 0)),
      stackable: x.stackable !== false,
      maxLayers: Math.min(storageType === 'shelf' ? 4 : 2, Math.max(1, Number(x.maxLayers) || 2)),
    };
  }) as BoxLine[];
  if (!lines.length) return json(req, { error: 'invalid lines' }, 400);
  const existing = Math.min(112.5, Math.max(0, Number(b.existingBillableM3) || 0));
  const r = calculateStorage(lines, settings, existing);
  return json(req, {
    palletPlaces: r.palletPlaces,
    shelfBays: r.shelfBays,
    footprint: r.footprint,
    envelopeVolume: r.envelopeVolume,
    chargeableVolume: r.chargeableVolume,
    rangeLow: r.availability === 'check' ? null : r.rangeLow,
    rangeHigh: r.availability === 'check' ? null : r.rangeHigh,
    availability: r.availability,
  });
}));
