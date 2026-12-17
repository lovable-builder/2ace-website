// Every 5 minutes (pg_cron): stock and prices out to Base.com, new Allegro orders in. See _shared/base.ts.
// Safe to call by anyone: it only syncs, the import is duplicate-safe, and calls within a minute of the last run are skipped.
import { admin } from '../_shared/auth.ts';
import { withMonitoring } from '../_shared/monitor.ts';
import { baseClient, runSync, type Rpc } from '../_shared/base.ts';

const rpc: Rpc = async (fn, args) => {
  const { data, error } = await admin.rpc(fn, args ?? {});
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
};

Deno.serve(withMonitoring('base-sync', async () => {
  const { data: s } = await admin.from('base_settings').select('last_run_at').eq('id', true).maybeSingle();
  if (s?.last_run_at && Date.now() - Date.parse(s.last_run_at) < 60_000) {
    return new Response(JSON.stringify({ ok: true, skipped: 'ran less than a minute ago' }), { headers: { 'Content-Type': 'application/json' } });
  }
  const token = Deno.env.get('BASE_API_TOKEN') ?? '';
  const out = await runSync({ call: token ? baseClient(token) : null, rpc, nowSec: Math.floor(Date.now() / 1000) });
  return new Response(JSON.stringify({ ok: true, ...out }), { headers: { 'Content-Type': 'application/json' } });
}));
