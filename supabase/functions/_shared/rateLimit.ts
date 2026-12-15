// Best-effort per-instance rate limit for public functions: at most `max` calls per minute per client address.
// It lives in the function instance's memory, so it slows a bot down but is not a guarantee across instances.
export function makeLimiter(max: number, windowMs = 60000) {
  const hits = new Map<string, { n: number; t: number }>();
  return function limited(req: Request, now = Date.now()): boolean {
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.t > windowMs) hits.delete(k);
    const h = hits.get(ip);
    if (!h || now - h.t > windowMs) { hits.set(ip, { n: 1, t: now }); return false; }
    return ++h.n > max;
  };
}
