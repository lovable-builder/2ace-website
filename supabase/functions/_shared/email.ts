// Sends mail through Resend. Without RESEND_API_KEY it logs and skips, so nothing breaks before setup.
const FROM = Deno.env.get('EMAIL_FROM') ?? '2ACE <onboarding@resend.dev>';

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

// Plain-text twin of the HTML. Mail with both parts, and a text part that matches, is filtered far less often than HTML only.
export function toText(html: string): string {
  return html
    .replace(/<(br|\/p|\/h1|\/tr|\/div)\s*\/?>/gi, '\n').replace(/<\/td>/gi, ' ')
    .replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export type Attachment = { filename: string; content: string };   // content is base64
export async function sendEmail(o: { to: string | string[]; subject: string; html: string; replyTo?: string; attachments?: Attachment[] }) {
  const key = Deno.env.get('RESEND_API_KEY');
  if (!key) { console.log('email skipped (no RESEND_API_KEY):', o.subject); return false; }
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: o.to, subject: o.subject, html: o.html, text: toText(o.html), reply_to: o.replyTo, ...(o.attachments?.length ? { attachments: o.attachments } : {}) }),
    });
    if (!r.ok) { console.error('resend error', r.status, await r.text()); return false; }
    return true;
  } catch (e) { console.error('resend failed', e); return false; }
}

// Simple branded wrapper so every email looks the same.
export function layout(title: string, body: string) {
  return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0B0C0E">
  <div style="margin-bottom:20px"><img src="https://2ace.pl/assets/logo-black.png" alt="2ACE" width="107" height="26" style="display:block;height:26px;width:107px;border:0"></div>
  <h1 style="font-size:22px;margin:0 0 14px">${esc(title)}</h1>${body}
  <p style="margin-top:28px;font-size:12px;color:#666">2ACE sp. z o.o., ul. Ostrobramska 101A lok. 301, 04-041 Warszawa. NIP 1133212948. Tel. +48 608 180 946. Questions? Reply to this email.</p></div>`;
}
