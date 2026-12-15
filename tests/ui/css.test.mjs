// Shared stylesheets: every page that links /assets/css/*.css points at a file that exists, and the pages that used to
// carry the same style block inline no longer do.
import { ROOT } from '../lib/root.mjs';
import fs from 'node:fs';
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : ' -> ' + x)); };
const pages = [...fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')), ...fs.readdirSync(ROOT + '/news').map((f) => 'news/' + f)];
for (const p of pages) {
  const html = fs.readFileSync(`${ROOT}/${p}`, 'utf8');
  for (const m of html.matchAll(/href="\/assets\/css\/([a-z-]+\.css)"/g)) ok(`${p}: ${m[1]} exists`, fs.existsSync(`${ROOT}/assets/css/${m[1]}`));
}
const uses = (css) => pages.filter((p) => fs.readFileSync(`${ROOT}/${p}`, 'utf8').includes(`href="/assets/css/${css}.css"`));
ok('three landing pages share landing.css', uses('landing').length === 3 && uses('landing').every((p) => !/<style/.test(fs.readFileSync(`${ROOT}/${p}`, 'utf8'))), uses('landing').join());
ok('terms and privacy share legal.css', uses('legal').length === 2);
ok('news index and articles share news.css', uses('news').length === 5, uses('news').join());
const htaccess = fs.readFileSync(`${ROOT}/.htaccess`, 'utf8');
ok('admin and scan share the warehouse animation stylesheet', ['admin','scan'].every((p) => fs.readFileSync(`${ROOT}/${p}.html`, 'utf8').includes('/assets/css/warehouse-animation.css')) && fs.existsSync(ROOT + '/assets/css/warehouse-animation.css'));
ok('stylesheets revalidate like pages and scripts', /FilesMatch "\\\.\(html\|js\|css\)\$"/.test(htaccess));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
