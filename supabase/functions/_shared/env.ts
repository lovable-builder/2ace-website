// Deployment settings that several functions need, read once. One place for the defaults.
const env = (k: string) => (typeof Deno !== 'undefined' ? Deno.env.get(k) : undefined);

/** Public base URL of the website, used in links inside emails and auth redirects. */
export const SITE = env('SITE_URL') ?? 'https://2ace.pl';
/** The team mailbox that receives leads, alerts and replies. */
export const TEAM_INBOX = env('LEAD_NOTIFY_TO') ?? 'hello@2ace.pl';
