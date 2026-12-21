const SAFE_TOKEN = /^[A-Za-z0-9_.-]{1,40}$/;

const safeToken = (value: unknown): string | null => (typeof value === 'string' && SAFE_TOKEN.test(value) ? value : null);

/** Names and codes only. The message of an error can hold connection strings, so it is never logged. */
export function describeError(error: unknown): string {
    if (!error || typeof error !== 'object') return 'error=unknown';
    const record = error as { name?: unknown; code?: unknown; cause?: unknown };
    const cause = record.cause && typeof record.cause === 'object' ? (record.cause as { code?: unknown }) : null;
    const parts = [
        ['name', safeToken(record.name)],
        ['code', safeToken(record.code)],
        ['cause', safeToken(cause?.code)],
    ];
    return parts.filter(([, value]) => value).map(([key, value]) => `${key}=${value}`).join(' ') || 'error=unknown';
}
