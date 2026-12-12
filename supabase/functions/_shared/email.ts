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

// ---- the one 2ACE email look: used by every email we send (platform, team alerts and booked calls) ----
const FONT = "Arial,'Noto Sans','Microsoft YaHei','PingFang SC',Tahoma,sans-serif";
export const BRAND = { ink: '#0B0C0E', paper: '#F5F4F1', amber: '#E39A2B', amberDark: '#A8701A', muted: '#666666', line: '#E6E4DF' };
const COMPANY = '2ACE sp. z o.o., ul. Ostrobramska 101A lok. 301, 04-041 Warszawa. NIP 1133212948. Tel. +48 608 180 946. 2ace.pl';

// A call-to-action button and a label/value row, so they look the same everywhere.
export const emailButton = (href: string, label: string) =>
  `<p style="margin:20px 0"><a href="${esc(href)}" style="background:${BRAND.amber};color:${BRAND.ink};text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:3px;display:inline-block">${esc(label)}</a></p>`;
export const emailRow = (k: string, v: string) =>
  `<tr><td style="padding:6px 14px 6px 0;color:${BRAND.muted};vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0"><b>${v}</b></td></tr>`;

// The frame: black header with the white logo and an amber rule, a white card, a quiet footer. Table based, so mail apps draw it the same.
export function brandFrame(title: string, body: string, o: { footer?: string; rtl?: boolean; lang?: string } = {}) {
  const dir = o.rtl ? 'rtl' : 'ltr', al = o.rtl ? 'right' : 'left';
  return `<div dir="${dir}" lang="${o.lang ?? 'en'}" style="background:${BRAND.paper};padding:24px 12px;font-family:${FONT};text-align:${al}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;border-collapse:collapse">
<tr><td style="background:${BRAND.ink};padding:20px 28px;border-radius:6px 6px 0 0"><img src="https://2ace.pl/assets/logo-mail-white.png" alt="2ACE" width="107" height="26" style="display:block;height:26px;width:107px;border:0"></td></tr>
<tr><td style="height:3px;line-height:3px;font-size:0;background:${BRAND.amber}">&nbsp;</td></tr>
<tr><td style="background:#ffffff;padding:28px;color:${BRAND.ink};font-size:15px;line-height:1.55;border:1px solid ${BRAND.line};border-top:0;text-align:${al}">
<h1 style="font-size:22px;line-height:1.25;margin:0 0 16px;color:${BRAND.ink}">${esc(title)}</h1>${body}
</td></tr>
<tr><td style="padding:16px 6px 0;font-size:12px;line-height:1.5;color:${BRAND.muted};text-align:${al}">${o.footer ? esc(o.footer) + '<br>' : ''}${COMPANY}</td></tr>
</table></div>`;
}

// The standard email for the platform. Pass a footer line only when it should say something other than the default.
export function layout(title: string, body: string) {
  return brandFrame(title, body, { footer: 'Questions? Reply to this email.' });
}
