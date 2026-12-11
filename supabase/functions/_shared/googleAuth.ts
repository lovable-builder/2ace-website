// Sign in to Google Cloud with a service account (JWT bearer, RS256) using only the Web Crypto API. The key lives in the function secret
// GOOGLE_SERVICE_ACCOUNT_JSON and is never logged or returned.
const b64u = (b: ArrayBuffer | string) => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : new Uint8Array(b);
  let s = ''; for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export type ServiceAccount = { client_email: string; private_key: string; project_id: string };

export function credentials(raw = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_JSON') ?? ''): ServiceAccount | null {
  try { const j = JSON.parse(raw); return j.client_email && j.private_key && j.project_id ? j : null; } catch { return null; }
}

let cached: { token: string; until: number } | null = null;
export async function accessToken(sa: ServiceAccount, now = Date.now()): Promise<string> {
  if (cached && cached.until > now) return cached.token;
  const iat = Math.floor(now / 1000);
  const unsigned = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 }));
  const pem = sa.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64u(sig) }) });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error('Google sign-in failed: ' + (j.error_description || j.error || r.status));
  cached = { token: j.access_token, until: now + (Math.max(300, (j.expires_in ?? 3600) - 300)) * 1000 };
  return cached.token;
}
