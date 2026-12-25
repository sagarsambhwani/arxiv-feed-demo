import type { Env } from './types';

interface HfDailyPaperItem {
  paper?: {
    id?: string;
    upvotes?: number;
  };
}

export async function syncMomentumSignals(env: Env): Promise<{ updated: number }> {
  if (env.ENABLE_MOMENTUM_SYNC === 'false') return { updated: 0 };

  const res = await fetch('https://huggingface.co/api/daily_papers', {
    headers: { 'User-Agent': 'arxiv-feed-worker/1.0' },
  });
  if (!res.ok) {
    console.log(JSON.stringify({ event: 'momentum_hf_error', status: res.status }));
    return { updated: 0 };
  }

  const items = (await res.json()) as HfDailyPaperItem[];
  if (!Array.isArray(items) || items.length === 0) return { updated: 0 };

  const upvotesById = new Map<string, number>();
  let maxUpvotes = 1;
  for (const entry of items) {
    const id = entry.paper?.id?.trim().replace(/v\d+$/i, '');
    const upvotes = typeof entry.paper?.upvotes === 'number' ? Math.max(0, entry.paper.upvotes) : 0;
    if (!id) continue;
    upvotesById.set(id, Math.max(upvotesById.get(id) ?? 0, upvotes));
    if (upvotes > maxUpvotes) maxUpvotes = upvotes;
  }

  const dbIdsRes = await env.DB.prepare('SELECT id FROM papers ORDER BY published_at DESC LIMIT 200').all<{ id: string }>();
  const dbIds = new Set((dbIdsRes.results ?? []).map((r) => r.id));

  const nowIso = new Date().toISOString();
  const stmt = env.DB.prepare(`
    INSERT INTO paper_signals (paper_id, momentum_score, hf_upvotes, citation_count, source, updated_at)
    VALUES (?, ?, ?, 0, 'hf_daily', ?)
    ON CONFLICT(paper_id) DO UPDATE SET
      momentum_score = excluded.momentum_score,
      hf_upvotes = excluded.hf_upvotes,
      source = excluded.source,
      updated_at = excluded.updated_at
  `);

  const batch = [];
  for (const [id, upvotes] of upvotesById.entries()) {
    if (!dbIds.has(id)) continue;
    const score = Math.round((Math.log1p(upvotes) / Math.log1p(maxUpvotes)) * 1000) / 1000;
    batch.push(stmt.bind(id, score, upvotes, nowIso));
    if (batch.length >= 40) break;
  }

  if (batch.length > 0) await env.DB.batch(batch);
  console.log(JSON.stringify({ event: 'momentum_sync', matched: batch.length }));
  return { updated: batch.length };
}

export async function checkMissingHtmlAvailability(
  env: Env,
  maxChecks: number = 10,
): Promise<{ checked: number; available: number }> {
  const rowsRes = await env.DB.prepare(
    'SELECT id FROM papers WHERE has_html IS NULL ORDER BY published_at DESC LIMIT ?',
  )
    .bind(maxChecks)
    .all<{ id: string }>();
  const rows = rowsRes.results ?? [];
  if (rows.length === 0) return { checked: 0, available: 0 };

  const nowIso = new Date().toISOString();
  const updates = [];
  let available = 0;

  for (const r of rows) {
    let hasHtml = 0;
    try {
      const head = await fetch(`https://arxiv.org/html/${r.id}`, {
        method: 'HEAD',
        redirect: 'follow',
        headers: { 'User-Agent': 'arxiv-feed-worker/1.0' },
      });
      if (head.ok) {
        hasHtml = 1;
        available += 1;
      }
    } catch {
      // Leave null on transient network error so next cron retries
      continue;
    }
    updates.push(
      env.DB.prepare('UPDATE papers SET has_html = ?, html_checked_at = ? WHERE id = ?').bind(
        hasHtml,
        nowIso,
        r.id,
      ),
    );
  }

  if (updates.length > 0) await env.DB.batch(updates);
  return { checked: updates.length, available };
}
