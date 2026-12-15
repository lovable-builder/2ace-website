// Small input checks shared by the functions.
export const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

// The bearer token of a request (empty when there is none).
export const bearer = (req: Request) => (req.headers.get('authorization') ?? '').replace(/^Bearer /i, '');
