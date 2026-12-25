import type { Env } from './types';

export type RateLimitRoute = 'chat' | 'flashcard' | 'feedback' | 'preferences' | 'ingest';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

const WINDOW_SEC = 60;
const RETENTION_SEC = 3600;

const ROUTE_LIMITS: Record<RateLimitRoute, number> = {
  chat: 10,
  flashcard: 6,
  feedback: 30,
  preferences: 30,
  ingest: 2,
};

async function hashIdentity(identity: string, utcDate: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${utcDate}:${identity}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function checkRateLimit(
  env: Env,
  request: Request,
  route: RateLimitRoute,
  options?: { clientId?: string | null; nowSec?: number },
): Promise<RateLimitResult> {
  if (env.ENABLE_RATE_LIMIT === 'false') {
    return { allowed: true, retryAfterSec: 0 };
  }

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(nowSec / WINDOW_SEC) * WINDOW_SEC;
  const utcDate = new Date(nowSec * 1000).toISOString().slice(0, 10);
  const rawIdentity =
    options?.clientId?.trim() ||
    request.headers.get('CF-Connecting-IP')?.trim() ||
    'unknown';
  const identityHash = await hashIdentity(rawIdentity, utcDate);
  const bucketKey = `${route}:${identityHash}`;
  const limit = ROUTE_LIMITS[route];

  const row = await env.DB.prepare(`
    INSERT INTO rate_limit_buckets (bucket_key, window_start, count)
    VALUES (?, ?, 1)
    ON CONFLICT(bucket_key) DO UPDATE SET
      count = CASE
        WHEN rate_limit_buckets.window_start < excluded.window_start THEN 1
        ELSE rate_limit_buckets.count + 1
      END,
      window_start = CASE
        WHEN rate_limit_buckets.window_start < excluded.window_start THEN excluded.window_start
        ELSE rate_limit_buckets.window_start
      END
    RETURNING window_start, count
  `)
    .bind(bucketKey, windowStart)
    .first<{ window_start: number; count: number }>();

  const count = row?.count ?? 1;
  const activeWindowStart = row?.window_start ?? windowStart;

  if (count > limit) {
    const retryAfterSec = Math.max(1, activeWindowStart + WINDOW_SEC - nowSec);
    return { allowed: false, retryAfterSec };
  }

  return { allowed: true, retryAfterSec: 0 };
}

export async function pruneExpiredRateLimits(
  env: Env,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<void> {
  await env.DB.prepare('DELETE FROM rate_limit_buckets WHERE window_start < ?')
    .bind(nowSec - RETENTION_SEC)
    .run();
}
