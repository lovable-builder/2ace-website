import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { ROOT } from '../lib/root.mjs';

const html = await readFile(ROOT + '/login.html', 'utf8');
const inlineScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(inlineScript, 'login page has its inline behavior script');

async function openLogin(next, session) {
  const elements = new Map();
  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, {
      addEventListener() {},
      querySelectorAll: () => [],
      classList: { add() {}, remove() {} },
      textContent: '',
      className: '',
      value: '',
    });
    return elements.get(id);
  };
  const location = { hash: '', search: '?next=' + encodeURIComponent(next), href: 'https://2ace.pl/login' };
  const sb = { auth: {
    onAuthStateChange() {},
    getSession: async () => ({ data: { session } }),
    signInWithPassword: async () => ({ error: null }),
    resetPasswordForEmail: async () => ({ error: null }),
    updateUser: async () => ({ error: null }),
  } };
  runInNewContext(inlineScript, {
    URLSearchParams,
    document: { getElementById },
    location,
    window: { ACE_CONFIG: { supabaseUrl: '', supabaseAnonKey: '' }, supabase: { createClient: () => sb } },
    setTimeout,
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { location, elements };
}

const session = { access_token: 'test-token' };
const adminLogin = await openLogin('/admin', session);
assert.equal(adminLogin.location.href, 'https://2ace.pl/login');
assert.match(adminLogin.elements.get('msg').textContent, /enter your staff credentials/i);
console.log('PASS an existing customer session keeps the Admin login form available');

const customerLogin = await openLogin('/app/dashboard', session);
assert.equal(customerLogin.location.href, '/app/dashboard');
console.log('PASS an existing customer session still redirects to its requested dashboard');
