// The Supabase client is served from our own site (pinned, hash-checked), not from a floating CDN tag.
import { ROOT } from '../lib/root.mjs';
import fs from 'node:fs'; import crypto from 'node:crypto';
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : ' -> ' + x)); };
const VERSION = '2.120.0';
// sha512 of dist/umd/supabase.js from the npm tarball @supabase/supabase-js@2.120.0
const SHA512 = 'sha512-vFPiQdFzxIgDoRv3/uMrjR+egjIPZJyvVXPCWswIEABZlf1xvCjTAWzFBrsf0nctn0bPt1GCDG0g7+JacmNlGg==';
const file = `${ROOT}/assets/vendor/supabase-js.${VERSION}.min.js`;
ok('vendored supabase-js file exists', fs.existsSync(file));
const sum = 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
ok('vendored supabase-js matches its recorded sha512', sum === SHA512, sum);
for (const p of ['admin', 'account', 'login', 'scan']) {
  const html = fs.readFileSync(`${ROOT}/${p}.html`, 'utf8');
  ok(`${p}.html loads the vendored supabase-js`, html.includes(`assets/vendor/supabase-js.${VERSION}.min.js`));
  ok(`${p}.html has no CDN script for supabase`, !/<script[^>]+src="https?:\/\/[^"]*supabase-js/.test(html));
}
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
